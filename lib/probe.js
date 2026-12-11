/**
 * Environment probing.
 *
 * Two layers:
 *   1. `tela doctor --json` — the engine's own view (GPU compute capability,
 *      VRAM plan, which weight files it actually resolves, ffmpeg presence).
 *   2. Local checks the engine cannot make for us — VC++ runtime, the Python
 *      used by the weight downloader, and whether our own paths are writable.
 *
 * Everything here is read-only: no downloads, no process starts.
 */
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { access, constants, stat, mkdir } from 'node:fs/promises';
import { WEIGHT_ITEMS, REQUIRED_ROLES } from './schema.js';
import { isDir, isFile, listDir } from './store.js';

const DOCTOR_TIMEOUT_MS = 60_000;

/**
 * Run `tela doctor --json` against a pack root and normalise the result.
 * @param {string} engineDir pack root (contains bin/tela.exe)
 * @param {{modelsDir?:string, comfyuiModelsDir?:string, cacheDir?:string}} paths
 */
export async function runDoctor(engineDir, paths = {}) {
  const exe = join(engineDir, 'bin', 'tela.exe');
  if (!(await isFile(exe))) {
    return { ok: false, error: `找不到引擎：${exe}`, hint: '先在「运行环境」里指定 tela 安装根目录，或点「下载引擎」。' };
  }
  const env = { ...process.env };
  if (paths.modelsDir) env.TELA_MODELS = paths.modelsDir;
  if (paths.comfyuiModelsDir) env.COMFYUI_MODELS = paths.comfyuiModelsDir;
  if (paths.cacheDir) env.TELA_CACHE = paths.cacheDir;
  env.TELA_ROOT = engineDir;
  env.PATH = `${join(engineDir, 'bin', 'ffmpeg')};${join(engineDir, 'bin')};${env.PATH ?? ''}`;

  const started = Date.now();
  const res = await run(exe, ['doctor', '--json'], { env, timeoutMs: DOCTOR_TIMEOUT_MS });
  const elapsedMs = Date.now() - started;
  if (res.code !== 0) {
    return {
      ok: false,
      error: `tela doctor 退出码 ${res.code}`,
      stderr: tail(res.stderr, 4000),
      stdout: tail(res.stdout, 2000),
      elapsedMs,
    };
  }
  // The engine prints the JSON on stdout; be forgiving about a leading banner.
  const json = extractJson(res.stdout);
  if (!json) {
    return { ok: false, error: 'tela doctor 没有输出可解析的 JSON', stdout: tail(res.stdout, 4000), elapsedMs };
  }
  return { ok: true, report: json, elapsedMs, exe };
}

/** Pull the outermost JSON object out of a possibly-noisy stdout buffer. */
export function extractJson(text) {
  const raw = String(text ?? '');
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) return undefined;
  try {
    return JSON.parse(raw.slice(start, end + 1));
  } catch {
    return undefined;
  }
}

/**
 * Everything the 运行环境 panel shows, merged into one shape.
 * Never throws: a failed layer degrades to `ok:false` with a hint.
 */
export async function probeEnvironment(settings) {
  const engineDir = String(settings.engineDir ?? '').trim();
  const modelsDir = String(settings.modelsDir ?? '').trim();
  const comfyuiModelsDir = String(settings.comfyuiModelsDir ?? '').trim();

  const checks = [];

  /* engine binary ------------------------------------------------------- */
  const exePath = engineDir ? join(engineDir, 'bin', 'tela.exe') : '';
  const enginePresent = exePath !== '' && (await isFile(exePath));
  checks.push({
    id: 'engine', title: 'tela 引擎', required: true,
    ok: enginePresent,
    detail: enginePresent ? exePath : (engineDir ? `未找到 ${exePath}` : '尚未指定安装目录'),
    hint: enginePresent ? undefined : '点「下载引擎」自动安装，或手动指定包含 bin\\tela.exe 的目录。',
  });

  let doctor;
  if (enginePresent) {
    doctor = await runDoctor(engineDir, { modelsDir, comfyuiModelsDir, cacheDir: join(engineDir, 'cache') });
    checks.push({
      id: 'doctor', title: '引擎自检（tela doctor）', required: true,
      ok: doctor.ok === true,
      detail: doctor.ok ? `ABI v${doctor.report?.abi_version} · CUDA ${doctor.report?.build?.cuda_toolkit}` : (doctor.error ?? '失败'),
      hint: doctor.ok ? undefined : (doctor.hint ?? '展开下面的原始输出看具体报错。'),
      raw: doctor,
    });
  }

  /* GPU ---------------------------------------------------------------- */
  const gpu = doctor?.ok ? doctor.report.gpu : undefined;
  checks.push({
    id: 'gpu', title: 'GPU 与驱动', required: true,
    ok: Boolean(gpu?.ok && gpu?.support === 'supported'),
    detail: gpu
      ? `${gpu.name} · sm_${gpu.cc} · 驱动 ${(gpu.driver_version / 1000).toFixed(1)} · 空闲 ${(gpu.vram_free_mb / 1024).toFixed(1)}/${(gpu.vram_total_mb / 1024).toFixed(1)} GB`
      : '未取得（需要引擎自检通过）',
    hint: gpu && gpu.support !== 'supported'
      ? `本机计算能力 sm_${gpu.cc} 不受支持；tela 只跑 sm_86 / 89 / 120 / 121。`
      : (gpu ? undefined : '先让引擎自检通过。'),
  });

  /* ffmpeg ------------------------------------------------------------- */
  const media = doctor?.ok ? doctor.report.media : undefined;
  checks.push({
    id: 'ffmpeg', title: 'ffmpeg / ffprobe', required: true,
    ok: Boolean(media?.ffmpeg && media?.ffprobe),
    detail: media?.ffmpeg ? String(media.version ?? 'ok').slice(0, 120) : '未找到',
    hint: media?.ffmpeg ? (media.codec_gazer ? undefined : 'codec_gazer 未编译：--ref-tokens codec 不可用，其余功能不受影响。') : '引擎包里自带 bin\\ffmpeg\\，检查该目录是否完整。',
  });

  /* ffmpeg bundled in the pack (independent of docter) ------------------ */
  const bundledFfmpeg = engineDir ? join(engineDir, 'bin', 'ffmpeg', 'ffmpeg.exe') : '';
  checks.push({
    id: 'ffmpeg-bundled', title: '随包 ffmpeg', required: false,
    ok: bundledFfmpeg !== '' && (await isFile(bundledFfmpeg)),
    detail: bundledFfmpeg !== '' && (await isFile(bundledFfmpeg)) ? bundledFfmpeg : '未找到（若系统 ffmpeg 可用则无妨）',
  });

  /* VC++ runtime ------------------------------------------------------- */
  checks.push(await checkVcRuntime());

  /* Python (weight downloader) ----------------------------------------- */
  checks.push(await checkPython());

  /* writability -------------------------------------------------------- */
  const outDir = settings.outputDir || join(settings.dataDir ?? '', 'outputs');
  const outWritable = await canWrite(outDir);
  checks.push({
    id: 'output', title: '输出目录可写', required: true,
    ok: outWritable,
    detail: outDir || '未设置',
    hint: outWritable ? undefined : '换一个有写权限的目录，或清空让插件用默认位置。',
  });

  /* weights ------------------------------------------------------------ */
  const weights = await scanWeights({ modelsDir, comfyuiModelsDir, doctor });
  // `group` entries are alternatives: one DiT checkpoint is enough to run, so a
  // group is missing only when every member is missing — otherwise a machine
  // with a working INT8 pack would be nagged for two more 11 GB downloads.
  const required = weights.filter((w) => w.required);
  const missingRequired = required.filter((w) => (w.group ? !w.groupSatisfied : !w.present));
  const missingLabels = [...new Set(missingRequired.map((w) => (w.group === 'dit' ? '主权重（任一 DiT）' : w.label)))];
  checks.push({
    id: 'weights', title: '必要权重', required: true,
    ok: missingRequired.length === 0,
    detail: missingRequired.length === 0
      ? `${required.length}/${required.length} 就位`
      : `缺 ${missingLabels.join('、')}`,
    hint: missingRequired.length ? '到「权重与模块」区勾选缺的项下载；已有整合包的可以直接指到它的 models 目录复用。' : undefined,
  });

  const okAll = checks.filter((c) => c.required).every((c) => c.ok);
  return {
    ok: okAll,
    checks,
    weights,
    doctor: doctor?.ok ? doctor.report : undefined,
    doctorRaw: doctor,
    probedAt: Date.now(),
  };
}

/* ------------------------------------------------------------------ checks */

async function checkVcRuntime() {
  // vcruntime140.dll / msvcp140.dll ship with the VC++ 2015-2022 redist;
  // tela.dll links against them and fails to load with a bare "DLL not found".
  const sys = process.env.SystemRoot ?? 'C:\\Windows';
  const candidates = [
    join(sys, 'System32', 'vcruntime140.dll'),
    join(sys, 'System32', 'vcruntime140_1.dll'),
    join(sys, 'System32', 'msvcp140.dll'),
  ];
  const found = [];
  for (const c of candidates) if (await isFile(c)) found.push(c);
  const ok = found.length >= 2;
  return {
    id: 'vcrt', title: 'VC++ 运行库', required: true, ok,
    detail: ok ? `已装（${found.length}/3 个 DLL）` : `只找到 ${found.length}/3 个 DLL`,
    hint: ok ? undefined : 'tela.dll 依赖 vcruntime140/msvcp140；装 Microsoft Visual C++ 2015-2022 x64 运行库后重试。',
  };
}

async function checkPython() {
  const res = await run('python', ['-c', 'import sys;print(sys.version.split()[0])'], { timeoutMs: 15_000 });
  const ok = res.code === 0;
  const version = ok ? String(res.stdout).trim().split(/\r?\n/).pop() : '';
  return {
    id: 'python', title: 'Python（权重下载器）', required: false, ok,
    detail: ok ? `${version} · ${res.command ?? 'python'}` : '未在 PATH 中找到 python',
    hint: ok ? undefined : '插件会优先用 huggingface-cli；没有它就走内置 HTTP 断点续传，所以这项不影响能用，只是内置下载更慢。',
  };
}

async function canWrite(dir) {
  if (!dir) return false;
  try {
    // The directory is usually created lazily on the first render, so probing a
    // not-yet-existing path used to report a false "not writable". Create it
    // first (idempotent) and then test — that is the state the writer will see.
    await mkdir(dir, { recursive: true });
    await access(dir, constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

/* ----------------------------------------------------------------- weights */

/** Case-insensitive regex built from a manifest `match` pattern. */
function matcher(pattern) {
  if (!pattern) return () => false;
  let re;
  try { re = new RegExp(pattern, 'i'); } catch { re = new RegExp(pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'); }
  return (name) => re.test(String(name ?? ''));
}

/**
 * Match the declared manifest against what the engine actually resolves.
 *
 * Filename equality is useless here: the upstream manifest names HuggingFace
 * files, while a ComfyUI pack ships renamed copies (`…_pruned_int8_convrot`),
 * so a byte-for-byte comparison reports everything missing on a machine where
 * the engine is perfectly happy. We therefore trust `doctor --json` first and
 * match by capability/format keywords (`match` on each manifest entry), and
 * only fall back to a filename scan of both roots when doctor is unavailable.
 *
 * Entries sharing a `group` are alternatives (any one satisfies the group):
 * three DiT checkpoints of 11-21 GB each are not three separate requirements.
 */
export async function scanWeights({ modelsDir, comfyuiModelsDir, doctor }) {
  const reported = [];
  if (doctor?.ok) {
    const m = doctor.report.models ?? {};
    for (const list of [m.checkpoints, m.text_encoders, m.vaes, m.loras]) {
      for (const item of list ?? []) {
        reported.push(typeof item === 'string'
          ? { name: item }
          : { name: item.name, format: item.format, capabilities: item.capabilities, bytes: item.bytes, source: item.source });
      }
    }
  }
  const roots = [modelsDir, comfyuiModelsDir].filter(Boolean);

  const out = [];
  for (const item of WEIGHT_ITEMS) {
    const base = item.path.split('/').pop();
    const hit = matcher(item.match);
    let present = reported.some((r) => hit(r.name));
    let foundAt;
    let sizeBytes;
    let foundName;

    // Learn the size/path from whichever layer matched.
    const byDoctor = reported.find((r) => hit(r.name));
    if (byDoctor) {
      foundName = byDoctor.name;
      sizeBytes = byDoctor.bytes;
    }
    for (const root of roots) {
      const full = join(root, item.dir, foundName ?? base);
      if (await isFile(full)) { foundAt = full; try { sizeBytes = sizeBytes ?? (await stat(full)).size; } catch { /* ignore */ } break; }
    }
    if (!present) {
      // Doctor unavailable (or silent about this file): scan both roots by name.
      for (const root of roots) {
        for (const dir of [item.dir, item.role === 'lora' ? 'loras' : item.dir]) {
          const full = join(root, dir, base);
          if (await isFile(full)) {
            present = true;
            foundAt = full;
            foundName = base;
            try { sizeBytes = (await stat(full)).size; } catch { /* ignore */ }
            break;
          }
        }
        if (present) break;
      }
    }
    out.push({
      ...item,
      present,
      foundAt,
      foundName,
      sizeBytes,
      required: REQUIRED_ROLES.has(item.role),
    });
  }

  // Collapse alternative groups: a group counts as satisfied when any member is.
  const groupOk = new Map();
  for (const w of out) if (w.group) groupOk.set(w.group, (groupOk.get(w.group) ?? false) || w.present);
  for (const w of out) if (w.group) w.groupSatisfied = groupOk.get(w.group) === true;

  return out;
}

/** Suggest a models root: the configured one, else whatever has diffusion_models. */
export async function detectModelsRoot(settings) {
  const configured = String(settings.modelsDir ?? '').trim();
  if (configured && (await isDir(configured))) return { dir: configured, source: 'configured' };
  for (const entry of await listDir('D:\\ComfyUI')) {
    if (!entry.isDirectory()) continue;
    for (const rel of [['ComfyUI', 'models'], ['models']]) {
      const dir = join('D:\\ComfyUI', entry.name, ...rel);
      if (await isDir(join(dir, 'diffusion_models'))) return { dir, source: 'detected' };
    }
  }
  return { dir: '', source: 'none' };
}

/* ------------------------------------------------------------------- utils */

/** Run a child process, never throwing. */
export function run(command, args, { env, timeoutMs = 60_000, cwd } = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(command, args, {
        env: env ?? process.env,
        cwd,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (error) {
      resolve({ code: -1, stdout: '', stderr: String(error?.message ?? error), command });
      return;
    }
    let stdout = '';
    let stderr = '';
    let killed = false;
    const timer = setTimeout(() => {
      killed = true;
      try { child.kill(); } catch { /* ignore */ }
    }, Math.max(1000, timeoutMs));
    child.stdout?.on('data', (d) => { stdout += d.toString(); if (stdout.length > 4_000_000) stdout = stdout.slice(-2_000_000); });
    child.stderr?.on('data', (d) => { stderr += d.toString(); if (stderr.length > 4_000_000) stderr = stderr.slice(-2_000_000); });
    child.on('error', (error) => {
      clearTimeout(timer);
      resolve({ code: -1, stdout, stderr: stderr + String(error?.message ?? error), command });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code: killed ? -2 : (code ?? -1), stdout, stderr, command, killed });
    });
  });
}

function tail(text, n) {
  const s = String(text ?? '');
  return s.length <= n ? s : s.slice(-n);
}
