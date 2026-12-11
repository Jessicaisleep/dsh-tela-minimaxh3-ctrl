/**
 * HTTP surface of the panel: `/tela/api/*`.
 *
 * Every route is same-origin guarded because several of them start processes
 * and write 20 GB files. Responses are plain JSON (or a byte stream for media)
 * so the panel and `curl` see the same contract.
 */
import { createReadStream } from 'node:fs';
import { mkdir, writeFile, stat, unlink } from 'node:fs/promises';
import { basename, extname, join, isAbsolute, resolve, sep } from 'node:path';
import { probeEnvironment, scanWeights, runDoctor, extractJson } from './probe.js';
import { installEngine, downloadWeight, latestEngineRelease, weightById } from './download.js';
import { LAUNCH_PARAMS, RENDER_PARAMS, LAUNCH_GROUPS, WEIGHT_ITEMS, ENGINE_VARIANTS, videoBody, imageBody } from './schema.js';
import { guessEngineCandidates, guessModelRoots } from './store.js';

const API = '/tela/api';

/* ----------------------------------------------------------------- helpers */

function send(response, status, body) {
  const payload = JSON.stringify(body);
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(payload),
  });
  response.end(payload);
}

function sameOrigin(request) {
  const origin = request.headers.origin;
  if (origin === undefined) return true;
  const host = request.headers.host;
  if (host === undefined) return false;
  return origin === `http://${host}` || origin === `https://${host}`;
}

async function readJson(request, limit = 2 * 1024 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > limit) throw new Error('请求体过大');
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  if (text === '') return {};
  return JSON.parse(text);
}

const msg = (error) => (error instanceof Error ? error.message : String(error));

/* ------------------------------------------------------------------- mount */

export function mountTelaRoutes(ctx, rt) {
  const webServer = ctx.get('webServer');
  if (webServer === undefined) return undefined;

  const disposers = [];
  const route = (path, handler) => {
    disposers.push(webServer.register({
      kind: 'exact',
      path: `${API}${path}`,
      handler: (request, response) => {
        Promise.resolve()
          .then(() => handler(request, response))
          .catch((error) => {
            if (!response.headersSent) send(response, 500, { ok: false, error: msg(error) });
            else try { response.end(); } catch { /* ignore */ }
          });
      },
    }));
  };

  /* ------------------------------------------------------------- metadata */

  // Everything the panel needs for a first paint, in one round trip.
  route('/meta', async (request, response) => {
    if (request.method !== 'GET') return send(response, 405, { error: 'method not allowed' });
    const cfg = rt.store.get();
    send(response, 200, {
      ok: true,
      launch: { params: LAUNCH_PARAMS, groups: LAUNCH_GROUPS },
      render: { params: RENDER_PARAMS },
      weights: { items: WEIGHT_ITEMS },
      engines: { variants: ENGINE_VARIANTS },
      settings: redact(cfg),
      server: rt.server.status(),
      outputsDir: rt.store.outputDir(),
      dataDir: rt.store.root,
    });
  });

  route('/state', async (request, response) => {
    if (request.method !== 'GET') return send(response, 405, { error: 'method not allowed' });
    send(response, 200, {
      ok: true,
      settings: redact(rt.store.get()),
      server: rt.server.status(),
      jobs: await rt.store.listJobs(30),
      transfers: rt.transfers.list(),
      outputsDir: rt.store.outputDir(),
      // The panel shows this line permanently: "what exactly will be launched"
      // is the only way to settle a flag hypothesis without a debugger.
      command: rt.previewCommand(),
    });
  });

  /* ------------------------------------------------------------- settings */

  route('/settings', async (request, response) => {
    if (request.method !== 'POST') return send(response, 405, { error: 'method not allowed' });
    if (!sameOrigin(request)) return send(response, 403, { error: 'forbidden' });
    const body = await readJson(request);
    const patch = body?.patch ?? body;
    if (typeof patch !== 'object' || patch === null) return send(response, 400, { error: 'patch 必须是对象' });
    // Guard: a changed launch parameter invalidates a running server. The panel
    // warns too, but the API must not silently keep serving stale weights.
    const touchesLaunch = patch.launch !== undefined && rt.server.status().running;
    const saved = await rt.store.patch(patch);
    send(response, 200, {
      ok: true,
      settings: redact(saved),
      restartRequired: touchesLaunch,
      note: touchesLaunch ? '启动参数已改，需要重启服务后生效。' : undefined,
    });
  });

  route('/paths/detect', async (request, response) => {
    if (request.method !== 'GET') return send(response, 405, { error: 'method not allowed' });
    const engines = await guessEngineCandidates();
    const roots = await guessModelRoots();
    send(response, 200, { ok: true, engines, modelsRoots: roots });
  });

  /* ---------------------------------------------------------- environment */

  route('/env', async (request, response) => {
    if (request.method !== 'GET') return send(response, 405, { error: 'method not allowed' });
    const settings = { ...rt.store.get(), dataDir: rt.store.root };
    const report = await probeEnvironment(settings);
    // A successful probe is worth remembering: the checkpoint dropdown is built
    // from it, so the panel does not need a second doctor call.
    if (report.doctor) rt.lastDoctor = report.doctor;
    send(response, 200, { ok: true, ...report });
  });

  // The checkpoint / lora / text-encoder dropdowns come from the engine's own
  // resolution of the model roots (it knows about the ComfyUI fallback).
  route('/models', async (request, response) => {
    if (request.method !== 'GET') return send(response, 405, { error: 'method not allowed' });
    const cfg = rt.store.get();
    const doctor = await runDoctor(String(cfg.engineDir ?? ''), {
      modelsDir: cfg.modelsDir, comfyuiModelsDir: cfg.comfyuiModelsDir, cacheDir: join(String(cfg.engineDir ?? ''), 'cache'),
    });
    if (!doctor.ok) return send(response, 200, { ok: false, error: doctor.error, hint: doctor.hint });
    const m = doctor.report.models ?? {};
    const checkpoints = (m.checkpoints ?? []).map((c) => (typeof c === 'string'
      ? { name: c, family: undefined, format: undefined, source: undefined, capabilities: undefined }
      : c));
    send(response, 200, {
      ok: true,
      checkpoints,
      textEncoders: m.text_encoders ?? [],
      vaes: m.vaes ?? [],
      loras: m.loras ?? [],
      missing: m.missing_components ?? [],
      roots: m.roots ?? [],
      gpu: doctor.report.gpu,
      plan: doctor.report.plan,
    });
  });

  route('/weights', async (request, response) => {
    if (request.method !== 'GET') return send(response, 405, { error: 'method not allowed' });
    const cfg = rt.store.get();
    const url = new URL(request.url ?? '/', 'http://localhost');
    const refresh = url.searchParams.get('refresh') === '1';
    let doctor;
    if (refresh) {
      doctor = await runDoctor(String(cfg.engineDir ?? ''), {
        modelsDir: cfg.modelsDir, comfyuiModelsDir: cfg.comfyuiModelsDir, cacheDir: join(String(cfg.engineDir ?? ''), 'cache'),
      });
    }
    const weights = await scanWeights({ modelsDir: cfg.modelsDir, comfyuiModelsDir: cfg.comfyuiModelsDir, doctor });
    send(response, 200, { ok: true, weights, modelsDir: cfg.modelsDir, comfyuiModelsDir: cfg.comfyuiModelsDir });
  });

  route('/weights/download', async (request, response) => {
    if (request.method !== 'POST') return send(response, 405, { error: 'method not allowed' });
    if (!sameOrigin(request)) return send(response, 403, { error: 'forbidden' });
    const body = await readJson(request);
    const ids = Array.isArray(body?.ids) ? body.ids.map(String) : (body?.id ? [String(body.id)] : []);
    if (ids.length === 0) return send(response, 400, { error: 'ids 不能为空' });
    const cfg = rt.store.get();
    const modelsDir = String(body?.modelsDir ?? cfg.modelsDir ?? '').trim();
    if (!modelsDir || !isAbsolute(modelsDir)) return send(response, 400, { error: '需要先指定权重根目录（绝对路径）' });

    // Queue serially: parallel 20 GB streams just thrash the link.
    rt.enqueue(async () => {
      for (const id of ids) {
        try { await downloadWeight({ id, modelsDir, transfers: rt.transfers }); }
        catch (error) { rt.transfers.update(`w:${id}`, { status: 'failed', error: msg(error) }); }
      }
    });
    send(response, 202, { ok: true, queued: ids, modelsDir });
  });

  route('/transfers', async (request, response) => {
    if (request.method !== 'GET') return send(response, 405, { error: 'method not allowed' });
    send(response, 200, { ok: true, transfers: rt.transfers.list(), queueDepth: rt.queueDepth() });
  });

  /* --------------------------------------------------------------- engine */

  route('/engine/release', async (request, response) => {
    if (request.method !== 'GET') return send(response, 405, { error: 'method not allowed' });
    try {
      const rel = await latestEngineRelease();
      send(response, 200, { ok: true, ...rel });
    } catch (error) {
      send(response, 200, { ok: false, error: msg(error), hint: 'GitHub API 不通时可用「手动指定目录」直接指向已有的 tela 安装。' });
    }
  });

  route('/engine/install', async (request, response) => {
    if (request.method !== 'POST') return send(response, 405, { error: 'method not allowed' });
    if (!sameOrigin(request)) return send(response, 403, { error: 'forbidden' });
    const body = await readJson(request);
    const destDir = String(body?.destDir ?? '').trim();
    if (!destDir || !isAbsolute(destDir)) return send(response, 400, { error: 'destDir 必须是绝对路径' });
    const variant = body?.variant === 'cu128' ? 'cu128' : 'cu134';
    const id = 'engine';
    rt.transfers.create(id, `引擎 tela ${variant}`, 0);
    rt.enqueue(async () => {
      try {
        const result = await installEngine({ variant, destDir, transfers: rt.transfers, id });
        await rt.store.patch({ engineDir: result.destDir });
      } catch { /* status already recorded on the transfer */ }
    });
    send(response, 202, { ok: true, destDir, variant });
  });

  /* ---------------------------------------------------------------- serve */

  route('/tela/start', async (request, response) => {
    if (request.method !== 'POST') return send(response, 405, { error: 'method not allowed' });
    if (!sameOrigin(request)) return send(response, 403, { error: 'forbidden' });
    const result = await rt.server.start();
    send(response, result.ok ? 200 : 500, result);
  });

  route('/tela/stop', async (request, response) => {
    if (request.method !== 'POST') return send(response, 405, { error: 'method not allowed' });
    if (!sameOrigin(request)) return send(response, 403, { error: 'forbidden' });
    const result = await rt.server.stop();
    send(response, 200, result);
  });

  route('/tela/status', async (request, response) => {
    if (request.method !== 'GET') return send(response, 405, { error: 'method not allowed' });
    const status = rt.server.status();
    let health;
    if (status.running) {
      const res = await rt.server.health();
      health = res.ok ? res.body : { ok: false, error: res.error };
    }
    send(response, 200, { ok: true, status, health });
  });

  route('/tela/free', async (request, response) => {
    if (request.method !== 'POST') return send(response, 405, { error: 'method not allowed' });
    if (!sameOrigin(request)) return send(response, 403, { error: 'forbidden' });
    const res = await rt.server.freeVram();
    send(response, res.ok ? 200 : 500, res);
  });

  route('/tela/command', async (request, response) => {
    if (request.method !== 'GET') return send(response, 405, { error: 'method not allowed' });
    // The exact argv the panel would launch — shown so a user can reproduce it
    // in a terminal, and so a support report is unambiguous.
    send(response, 200, { ok: true, ...rt.previewCommand() });
  });

  /* ------------------------------------------------------------ generation */

  route('/generate', async (request, response) => {
    if (request.method !== 'POST') return send(response, 405, { error: 'method not allowed' });
    if (!sameOrigin(request)) return send(response, 403, { error: 'forbidden' });
    if (!rt.server.status().running) return send(response, 409, { ok: false, error: 'tela serve 未运行，先点启动。' });

    const body = await readJson(request);
    const prompt = String(body?.prompt ?? '').trim();
    if (prompt === '') return send(response, 400, { error: '提示词不能为空' });

    const cfg = rt.store.get();
    const render = { ...cfg.render, ...(body?.render ?? {}) };
    // Absolute paths typed by the user plus anything uploaded earlier.
    const refs = (Array.isArray(body?.refs) ? body.refs : [])
      .map((r) => String(r).trim())
      .filter((r) => r !== '');

    const id = `j${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    const job = {
      id, prompt,
      mode: render.mode === 'image' ? 'image' : 'video',
      render, refs,
      status: 'queued',
      createdAt: Date.now(),
      progress: 0,
    };
    await rt.store.recordJob(job);
    await rt.store.patch({ lastPrompt: prompt, render });

    rt.runRender(job).catch(() => { /* job carries its own error */ });
    send(response, 202, { ok: true, job });
  });

  route('/jobs', async (request, response) => {
    if (request.method !== 'GET') return send(response, 405, { error: 'method not allowed' });
    // store.listJobs is async: without the await the Promise serialised to {}.
    send(response, 200, { ok: true, jobs: await rt.store.listJobs(50) });
  });

  /* --------------------------------------------------------------- uploads */

  // Drag-and-drop input media. The engine takes server-side paths, so an
  // uploaded reference is written to disk and its path handed back — the same
  // shape as a user typing an absolute path.
  route('/upload', async (request, response) => {
    if (request.method !== 'POST') return send(response, 405, { error: 'method not allowed' });
    if (!sameOrigin(request)) return send(response, 403, { error: 'forbidden' });
    const url = new URL(request.url ?? '/', 'http://localhost');
    const raw = url.searchParams.get('name') ?? 'upload.bin';
    const name = basename(raw).replace(/[^\w.\- ]+/g, '_');
    const dir = join(rt.store.root, 'uploads');
    await mkdir(dir, { recursive: true });
    const chunks = [];
    let size = 0;
    for await (const chunk of request) {
      size += chunk.length;
      if (size > 2 * 1024 * 1024 * 1024) return send(response, 413, { error: '文件超过 2 GB' });
      chunks.push(chunk);
    }
    const target = join(dir, `${Date.now().toString(36)}-${name}`);
    await writeFile(target, Buffer.concat(chunks));
    send(response, 200, { ok: true, path: target, name, bytes: size });
  });

  /* ----------------------------------------------------------------- media */

  route('/media', async (request, response) => {
    if (request.method !== 'GET') return send(response, 405, { error: 'method not allowed' });
    const url = new URL(request.url ?? '/', 'http://localhost');
    const raw = url.searchParams.get('path') ?? '';
    if (raw === '') return send(response, 400, { error: '缺少 path' });
    const target = resolve(raw);
    const root = resolve(rt.store.outputDir());
    // Only files under the output directory may be read: `path` comes from the
    // browser, and an arbitrary-file read would be a gift to any XSS.
    if (!(target === root || target.startsWith(root + sep))) {
      return send(response, 403, { error: '只允许读取输出目录内的文件' });
    }
    let info;
    try { info = await stat(target); } catch { return send(response, 404, { error: '文件不存在' }); }
    if (!info.isFile()) return send(response, 404, { error: '不是文件' });

    const ext = extname(target).toLowerCase();
    const type = ext === '.mp4' ? 'video/mp4'
      : ext === '.png' ? 'image/png'
        : ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg'
          : ext === '.webp' ? 'image/webp'
            : ext === '.wav' ? 'audio/wav'
              : 'application/octet-stream';

    // Range support: without it an HTML5 <video> cannot seek.
    const range = request.headers.range;
    if (range) {
      const m = /bytes=(\d*)-(\d*)/.exec(String(range));
      if (m) {
        const start = m[1] === '' ? Math.max(0, info.size - Number(m[2])) : Number(m[1]);
        const end = m[2] === '' || m[1] === '' ? info.size - 1 : Math.min(Number(m[2]), info.size - 1);
        if (start >= info.size || start > end) {
          response.writeHead(416, { 'content-range': `bytes */${info.size}` });
          response.end();
          return;
        }
        response.writeHead(206, {
          'content-type': type,
          'content-length': end - start + 1,
          'content-range': `bytes ${start}-${end}/${info.size}`,
          'accept-ranges': 'bytes',
          'cache-control': 'no-store',
        });
        createReadStream(target, { start, end }).pipe(response);
        return;
      }
    }
    response.writeHead(200, {
      'content-type': type,
      'content-length': info.size,
      'accept-ranges': 'bytes',
      'cache-control': 'no-store',
    });
    createReadStream(target).pipe(response);
  });

  route('/outputs', async (request, response) => {
    if (request.method !== 'GET') return send(response, 405, { error: 'method not allowed' });
    const dir = rt.store.outputDir();
    const { readdir } = await import('node:fs/promises');
    let entries = [];
    try { entries = await readdir(dir, { withFileTypes: true }); } catch { /* empty */ }
    const files = [];
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const full = join(dir, entry.name);
      let info;
      try { info = await stat(full); } catch { continue; }
      files.push({ name: entry.name, path: full, bytes: info.size, modified: info.mtimeMs });
    }
    files.sort((a, b) => b.modified - a.modified);
    send(response, 200, { ok: true, dir, files: files.slice(0, 200) });
  });

  route('/outputs/delete', async (request, response) => {
    if (request.method !== 'POST') return send(response, 405, { error: 'method not allowed' });
    if (!sameOrigin(request)) return send(response, 403, { error: 'forbidden' });
    const body = await readJson(request);
    const raw = String(body?.path ?? '');
    const target = resolve(raw);
    const root = resolve(rt.store.outputDir());
    if (!target.startsWith(root + sep)) return send(response, 403, { error: '只能删除输出目录内的文件' });
    try { await unlink(target); } catch (error) { return send(response, 404, { error: msg(error) }); }
    send(response, 200, { ok: true });
  });

  /* ------------------------------------------------------------------ misc */

  route('/open-output-dir', async (request, response) => {
    if (request.method !== 'POST') return send(response, 405, { error: 'method not allowed' });
    if (!sameOrigin(request)) return send(response, 403, { error: 'forbidden' });
    const dir = rt.store.outputDir();
    await mkdir(dir, { recursive: true }).catch(() => {});
    const { spawn } = await import('node:child_process');
    try {
      spawn('explorer.exe', [dir], { detached: true, stdio: 'ignore', windowsHide: false }).unref();
    } catch (error) {
      return send(response, 500, { error: msg(error) });
    }
    send(response, 200, { ok: true, dir });
  });

  return () => {
    for (const dispose of disposers) {
      try { dispose(); } catch { /* ignore */ }
    }
  };
}

/** Never hand the API key back to the browser in the clear. */
function redact(cfg) {
  const launch = { ...(cfg.launch ?? {}) };
  if (launch.apiKey) launch.apiKey = '••••••';
  return { ...cfg, launch };
}

export { API as TELA_API };
