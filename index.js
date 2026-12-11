/**
 * dsh-tela-minimaxh3-ctrl — Host half.
 *
 * Wraps the `tela` engine (sfumato-ai/tela, a C++/CUDA MiniMax-H3 runtime) in
 * two things DSH needs: a panel that can start/stop the engine and render with
 * it, and agent tools that can do the same thing without the browser.
 *
 * The engine is a plain HTTP server, so this plugin owns:
 *   - the process (`lib/server.js`),
 *   - the parameter catalogue shared by panel and tools (`lib/schema.js`),
 *   - environment probing (`lib/probe.js`),
 *   - download of the engine archive and the 40+ GB of weights (`lib/download.js`).
 *
 * Zero third-party dependencies: node: builtins only.
 */
import { join } from 'node:path';
import { Store, resolveDataDir } from './lib/store.js';
import { Server } from './lib/server.js';
import { Transfers } from './lib/download.js';
import { mountTelaRoutes } from './lib/routes.js';
import { mountTelaTools } from './lib/tools.js';
import { launchArgs, videoBody, imageBody } from './lib/schema.js';
import { mkdir, writeFile } from 'node:fs/promises';

export const name = 'dsh-tela-minimaxh3-ctrl';
export const inject = ['tools'];

const PLUGIN_ID = 'dsh-tela-minimaxh3-ctrl';

/** Shared runtime handed to routes and tools. */
class Runtime {
  constructor(store) {
    this.store = store;
    this.transfers = new Transfers();
    this.server = new Server(store);
    this.lastDoctor = undefined;
    /** Serial queue for heavy background work (downloads, installs). */
    this._chain = Promise.resolve();
    this._depth = 0;
  }

  /** Append a task to the serial chain; never rejects. */
  enqueue(task) {
    this._depth += 1;
    this._chain = this._chain
      .then(() => task())
      .catch(() => undefined)
      .finally(() => { this._depth -= 1; });
    return this._chain;
  }

  queueDepth() { return this._depth; }

  /** The exact argv `start()` runs — shown in the panel and `/tela/command`. */
  previewCommand() {
    const cfg = this.store.get();
    const engineDir = String(cfg.engineDir ?? '').trim();
    const exe = engineDir ? join(engineDir, 'bin', 'tela.exe') : 'tela.exe';
    const args = ['serve', ...launchArgs(cfg.launch ?? {})];
    return {
      exe,
      args,
      line: `"${exe}" ${args.map((a) => (/[\s"]/.test(a) ? `"${a}"` : a)).join(' ')}`,
      cwd: engineDir || undefined,
      env: {
        TELA_ROOT: engineDir || undefined,
        TELA_MODELS: cfg.modelsDir || undefined,
        COMFYUI_MODELS: cfg.comfyuiModelsDir || undefined,
        TELA_CACHE: engineDir ? join(engineDir, 'cache') : undefined,
        TELA_OUTPUT_DIR: this.store.outputDir(),
      },
    };
  }

  /**
   * Run one generation through the engine and keep the job record current.
   * Video is asynchronous on the engine side (POST → job id → poll), so the
   * progress numbers here are the poll results, not a local estimate.
   */
  async runRender(job) {
    const cfg = this.store.get();
    await this.store.updateJob(job.id, { status: 'running', startedAt: Date.now() });
    try {
      const body = job.mode === 'image'
        ? imageBody(job.render, job.prompt, job.refs[0])
        : videoBody(job.render, job.prompt, job.refs);

      if (job.mode === 'image') {
        const res = await this.server.request('/v1/images/generations', { method: 'POST', body, timeoutMs: 30 * 60_000 });
        if (!res.ok) throw new Error(res.error ?? '出图请求失败');
        const item = res.body?.data?.[0];
        const saved = await this._persistImage(job, item);
        return this.store.updateJob(job.id, { status: 'done', finishedAt: Date.now(), outputs: saved });
      }

      const submit = await this.server.request('/v1/videos', { method: 'POST', body, timeoutMs: 60_000 });
      if (!submit.ok) throw new Error(submit.error ?? '提交失败');
      const videoId = submit.body?.id ?? submit.body?.task_id;
      if (!videoId) throw new Error('引擎没有返回任务 id');

      // Poll. The engine reports 0-100; the timeout scales with frames because
      // a 500-frame 1080p windowed render can legitimately take an hour.
      const budgetMs = Math.max(20 * 60_000, Number(job.render?.frames ?? 73) * 60_000);
      const deadline = Date.now() + budgetMs;
      let lastProgress = 0;
      while (Date.now() < deadline) {
        await sleep(2000);
        const res = await this.server.request(`/v1/videos/${videoId}`, { timeoutMs: 30_000 });
        if (!res.ok) {
          if (res.status === 404) throw new Error('任务在引擎侧消失了（可能被重启清理）');
          continue;
        }
        const payload = res.body ?? {};
        const status = String(payload.status ?? '');
        const progress = Number(payload.progress ?? 0);
        if (progress !== lastProgress) {
          lastProgress = progress;
          await this.store.updateJob(job.id, { progress });
        }
        if (status === 'failed' || status === 'error') {
          throw new Error(payload.error?.message ?? payload.error ?? '引擎报任务失败');
        }
        if (status === 'succeeded' || status === 'completed' || status === 'done') {
          const saved = await this._persistVideo(job, videoId);
          return this.store.updateJob(job.id, { status: 'done', finishedAt: Date.now(), progress: 100, outputs: saved });
        }
      }
      throw new Error(`超过 ${Math.round(budgetMs / 60000)} 分钟仍未完成，已放弃轮询（引擎可能仍在跑）`);
    } catch (error) {
      return this.store.updateJob(job.id, {
        status: 'failed',
        finishedAt: Date.now(),
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /** Download the finished MP4 into the output directory under a readable name. */
  async _persistVideo(job, videoId) {
    const dir = this.store.outputDir();
    await mkdir(dir, { recursive: true });
    const name = `${stamp()}-${slug(job.prompt)}-${job.id}.mp4`;
    const target = join(dir, name);
    const res = await this.server.request(`/v1/videos/${videoId}/content`, { raw: true, timeoutMs: 30 * 60_000 });
    if (!res.ok || !res.bytes) {
      // Some builds expose the file via a URL instead of a content endpoint.
      const meta = await this.server.request(`/v1/videos/${videoId}`, { timeoutMs: 20_000 });
      const url = meta.body?.output?.url ?? meta.body?.url;
      if (!url) throw new Error('任务完成但取不到视频内容');
      return [{ path: url, name: 'remote', kind: 'video', remote: true }];
    }
    await writeFile(target, res.bytes);
    return [{ path: target, name, kind: 'video', bytes: res.bytes.length }];
  }

  /** Write a b64 image result to disk so the panel can show it like a video. */
  async _persistImage(job, item) {
    if (!item) throw new Error('返回里没有图像数据');
    const dir = this.store.outputDir();
    await mkdir(dir, { recursive: true });
    const name = `${stamp()}-${slug(job.prompt)}-${job.id}.png`;
    const target = join(dir, name);
    if (typeof item.b64_json === 'string' && item.b64_json !== '') {
      await writeFile(target, Buffer.from(item.b64_json, 'base64'));
      return [{ path: target, name, kind: 'image' }];
    }
    if (typeof item.url === 'string' && item.url !== '') {
      return [{ path: item.url, name: 'remote', kind: 'image', remote: true }];
    }
    throw new Error('返回里既没有 b64_json 也没有 url');
  }
}

function sleep(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }

function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function slug(text, max = 24) {
  const cleaned = String(text ?? '').replace(/[\\/:*?"<>|\s]+/g, '_').replace(/^_+|_+$/g, '');
  return (cleaned || 'render').slice(0, max);
}

/* ------------------------------------------------------------------- apply */

export function apply(ctx) {
  const configured = ctx.get('settings')?.get?.(PLUGIN_ID)?.dataDir;
  const dataDir = resolveDataDir(configured);
  const store = new Store(dataDir);
  const rt = new Runtime(store);
  rt.ready = store.init();

  // Stop the engine when the plugin unloads: an orphaned `tela serve` keeps
  // 12-20 GB of weights resident and the next start would fight it for VRAM.
  ctx.effect(() => () => { rt.server.stop().catch(() => undefined); }, `${PLUGIN_ID}: engine cleanup`);

  ctx.inject(['tools'], (toolsCtx) => mountTelaTools(toolsCtx, rt));

  // Routes ride a webServer sub-fiber: loader entries settle concurrently, so a
  // one-shot ctx.get('webServer') at apply time would silently skip the mount
  // on hosts where the web server activates later. A headless host never
  // activates this fiber and keeps the tools alone.
  ctx.inject(['webServer'], (webCtx) => {
    webCtx.effect(() => {
      const dispose = mountTelaRoutes(webCtx, rt);
      return () => { try { dispose?.(); } catch { /* ignore */ } };
    }, `${PLUGIN_ID}: routes`);
  });
}
