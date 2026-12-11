/**
 * `tela serve` process lifecycle + the HTTP client the panel and the tools use.
 *
 * The engine is a long-lived child process: starting it loads weights into VRAM
 * (~1.4 s for INT4, ~2 s for INT8 plus CUDA graph capture). We therefore keep a
 * single instance per plugin and expose:
 *   start()  — spawn, wait until /health answers, keep the last ~400 log lines
 *   stop()   — graceful kill of the whole tree
 *   status() — running?, pid, uptime, health snapshot
 *   request()— authenticated fetch against the configured base URL
 *
 * Nothing here writes config; the caller owns that.
 */
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { createWriteStream } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { launchArgs } from './schema.js';
import { isFile } from './store.js';

const HEALTH_TIMEOUT_MS = 180_000;   // first start loads 12-20 GB of weights
const LOG_LIMIT = 400;

export class Server {
  constructor(store) {
    this.store = store;
    this.child = undefined;
    this.logs = [];
    this.startedAt = 0;
    this.lastError = '';
    this.logPath = '';
    this.readyPromise = undefined;
  }

  /* --------------------------------------------------------------- status */

  status() {
    const cfg = this.store.get();
    const running = Boolean(this.child && this.child.exitCode === null && !this.child.killed);
    return {
      running,
      pid: running ? this.child.pid : undefined,
      startedAt: this.startedAt || undefined,
      uptimeMs: running && this.startedAt ? Date.now() - this.startedAt : 0,
      baseUrl: this.baseUrl(),
      lastError: this.lastError || undefined,
      logPath: this.logPath || undefined,
      logs: this.logs.slice(-LOG_LIMIT),
      port: Number(cfg.launch?.port) || 8765,
    };
  }

  baseUrl() {
    const cfg = this.store.get();
    const port = Number(cfg.launch?.port) || 8765;
    return `http://127.0.0.1:${port}`;
  }

  apiKey() {
    return String(this.store.get().launch?.apiKey ?? '').trim();
  }

  /* ---------------------------------------------------------------- start */

  async start() {
    if (this.child && this.child.exitCode === null) {
      return { ok: true, already: true, ...this.status() };
    }
    const cfg = this.store.get();
    const engineDir = String(cfg.engineDir ?? '').trim();
    if (!engineDir) return { ok: false, error: '尚未指定 tela 引擎目录' };
    const exe = join(engineDir, 'bin', 'tela.exe');
    if (!(await isFile(exe))) return { ok: false, error: `找不到 ${exe}` };

    const args = ['serve', ...launchArgs(cfg.launch ?? {})];
    const env = { ...process.env };
    env.TELA_ROOT = engineDir;
    if (cfg.modelsDir) env.TELA_MODELS = cfg.modelsDir;
    if (cfg.comfyuiModelsDir) env.COMFYUI_MODELS = cfg.comfyuiModelsDir;
    env.TELA_CACHE = join(engineDir, 'cache');
    env.TELA_OUTPUT_DIR = this.store.outputDir();
    env.PATH = `${join(engineDir, 'bin', 'ffmpeg')};${join(engineDir, 'bin')};${env.PATH ?? ''}`;
    env.PYTHONIOENCODING = 'utf-8';

    this.logs = [];
    this.lastError = '';
    this.pushLog(`$ tela ${args.join(' ')}`);
    this.logPath = join(this.store.root, 'serve.log');
    await mkdir(this.store.root, { recursive: true }).catch(() => {});
    const file = createWriteStream(this.logPath, { flags: 'a' });

    const child = spawn(exe, args, {
      cwd: engineDir,
      env,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    this.child = child;
    this.startedAt = Date.now();

    const onData = (buf, stream) => {
      const text = buf.toString();
      file.write(text);
      for (const line of text.split(/\r?\n/)) {
        if (line.trim() !== '') this.pushLog(`${stream}| ${line}`);
      }
    };
    child.stdout?.on('data', (d) => onData(d, 'out'));
    child.stderr?.on('data', (d) => onData(d, 'err'));

    child.on('error', (error) => {
      this.lastError = String(error?.message ?? error);
      this.pushLog(`err| spawn failed: ${this.lastError}`);
    });
    child.on('exit', (code, signal) => {
      this.pushLog(`err| exit code=${code} signal=${signal ?? '-'}`);
      if (code !== 0 && code !== null) this.lastError = this.lastError || `tela serve 退出码 ${code}`;
      this.startedAt = 0;
      try { file.end(); } catch { /* ignore */ }
    });

    this.readyPromise = this.waitForHealth(HEALTH_TIMEOUT_MS);
    const ready = await this.readyPromise;
    if (!ready.ok) {
      this.lastError = ready.error ?? '启动超时';
      return { ok: false, error: this.lastError, logs: this.logs.slice(-60), hint: ready.hint };
    }
    return { ok: true, ...this.status() };
  }

  /** Poll /health until the engine answers or the budget runs out. */
  async waitForHealth(budgetMs) {
    const deadline = Date.now() + budgetMs;
    let lastErr = '';
    while (Date.now() < deadline) {
      if (!this.child || this.child.exitCode !== null) {
        return {
          ok: false,
          error: this.lastError || `tela serve 提前退出（code ${this.child?.exitCode}）`,
          hint: '看下面的日志：常见原因是端口被占用、checkpoint 文件名不存在，或 LoRA 与量化格式不匹配。',
        };
      }
      try {
        const res = await this.health();
        if (res.ok) return { ok: true, health: res.body };
        lastErr = res.error ?? 'health 未就绪';
      } catch (error) {
        lastErr = String(error?.message ?? error);
      }
      await sleep(1500);
    }
    return { ok: false, error: `等待 ${Math.round(budgetMs / 1000)} s 仍未就绪（${lastErr}）`, hint: '权重加载可能过慢，或显存不足导致反复回退。看日志确认。' };
  }

  /* ----------------------------------------------------------------- stop */

  async stop() {
    const child = this.child;
    if (!child || child.exitCode !== null) {
      this.child = undefined;
      return { ok: true, already: true };
    }
    // tela serve spawns nothing else, but a killed parent can orphan ffmpeg
    // on Windows; taskkill /T takes the tree.
    await new Promise((resolve) => {
      try {
        spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
          .on('close', resolve)
          .on('error', resolve);
      } catch {
        try { child.kill(); } catch { /* ignore */ }
        resolve(undefined);
      }
    });
    this.child = undefined;
    this.startedAt = 0;
    this.pushLog('out| --- stopped by user ---');
    return { ok: true };
  }

  pushLog(line) {
    this.logs.push(line);
    if (this.logs.length > LOG_LIMIT * 2) this.logs = this.logs.slice(-LOG_LIMIT);
  }

  /* -------------------------------------------------------------- request */

  /**
   * Authenticated request against the engine. Returns {ok, status, body} and
   * never throws — the panel renders the error instead of a 500.
   */
  async request(path, { method = 'GET', body, raw = false, timeoutMs = 900_000 } = {}) {
    const url = path.startsWith('http') ? path : this.baseUrl() + path;
    const headers = { 'Content-Type': 'application/json' };
    const key = this.apiKey();
    if (key) headers.Authorization = `Bearer ${key}`;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal,
      });
      if (raw) {
        const buf = Buffer.from(await res.arrayBuffer());
        return { ok: res.ok, status: res.status, bytes: buf, contentType: res.headers.get('content-type') };
      }
      const text = await res.text();
      let parsed;
      try { parsed = text === '' ? undefined : JSON.parse(text); } catch { parsed = undefined; }
      if (!res.ok) {
        return {
          ok: false,
          status: res.status,
          error: parsed?.error?.message ?? parsed?.error ?? (text || res.statusText),
          body: parsed,
          text,
        };
      }
      return { ok: true, status: res.status, body: parsed, text };
    } catch (error) {
      return { ok: false, status: 0, error: controller.signal.aborted ? `请求超时（${Math.round(timeoutMs / 1000)} s）` : String(error?.message ?? error) };
    } finally {
      clearTimeout(timer);
    }
  }

  health() { return this.request('/health', { timeoutMs: 8000 }); }
  models() { return this.request('/v1/models', { timeoutMs: 20_000 }); }
  freeVram() { return this.request('/free', { method: 'POST', timeoutMs: 60_000 }); }
}

export function sleep(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }
