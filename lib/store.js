/**
 * Data directory + settings persistence.
 *
 * Settings live in `<dataDir>/settings.json` and are written atomically: a
 * crash mid-write must never leave a half-parsed config that breaks the panel
 * on next start. The engine pack itself is never written here — only paths to
 * it — so a user can move or delete the pack without corrupting the plugin.
 */
import { mkdir, readFile, writeFile, rename, stat, readdir } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { homedir } from 'node:os';

const PLUGIN_ID = 'dsh-tela-minimaxh3-ctrl';
const SETTINGS_FILE = 'settings.json';

export const DEFAULT_SETTINGS = {
  /** Pack root: the directory that contains bin\tela.exe. */
  engineDir: '',
  /** Weight root handed to the engine as TELA_MODELS. */
  modelsDir: '',
  /** ComfyUI model root, planted into COMFYUI_MODELS so existing packs are reused. */
  comfyuiModelsDir: '',
  /** Where rendered files land. Empty = <dataDir>/outputs. */
  outputDir: '',
  /** Launch-time parameters (frozen once `tela serve` is up). */
  launch: {
    port: 8765,
    checkpoint: '',
    quantDit: 'int4',
    quantVaeVideoDec: 'int8',
    quantText: 'auto',
    loras: [],
    vramBudget: 'auto',
    gpuLimit: 'auto',
    spark: false,
    stepCache: true,
    refCache: true,
    cudaGraph: true,
    crf: 16,
    pixFmt: 'yuv420p',
    apiKey: '',
  },
  /** Per-request parameters (sent in the JSON body of /v1/videos). */
  render: {
    mode: 'video',
    size: '768x448',
    frames: 73,
    seed: 0,
    steps: 0,
    cfg: 0,
    audio: 'generate',
    crf: 16,
    pixFmt: 'yuv420p',
    promptNeg: '',
  },
  lastPrompt: '',
  /** Result of the last successful environment probe, so the panel paints fast. */
  lastEnv: undefined,
};

/**
 * Resolve the data directory. DSH hands plugins a per-plugin data folder; when
 * the host does not (headless tool use), fall back to the documented location.
 */
export function resolveDataDir(configured) {
  const custom = String(configured ?? '').trim();
  if (custom !== '' && isAbsolute(custom)) return resolve(custom);
  const home = process.env.DSH_HOME
    || join(process.env.USERPROFILE ?? homedir(), '.dsh');
  return join(home, 'data', PLUGIN_ID);
}

export class Store {
  constructor(dataDir) {
    this.root = dataDir;
    this.file = join(dataDir, SETTINGS_FILE);
    this.settings = structuredClone(DEFAULT_SETTINGS);
    this.ready = undefined;
  }

  init() {
    if (this.ready === undefined) this.ready = this._load();
    return this.ready;
  }

  async _load() {
    await mkdir(this.root, { recursive: true }).catch(() => {});
    let raw;
    try {
      raw = JSON.parse(await readFile(this.file, 'utf8'));
    } catch {
      raw = undefined;
    }
    this.settings = mergeSettings(DEFAULT_SETTINGS, raw);
    if (raw === undefined) await this._flush();
    return this.settings;
  }

  get() { return this.settings; }

  /** Shallow-merge by section and persist. Returns the new settings. */
  async patch(next) {
    await this.init();
    this.settings = mergeSettings(this.settings, next);
    await this._flush();
    return this.settings;
  }

  async _flush() {
    const payload = JSON.stringify(this.settings, null, 2);
    const tmp = `${this.file}.tmp`;
    await mkdir(dirname(this.file), { recursive: true }).catch(() => {});
    await writeFile(tmp, payload, 'utf8');
    await rename(tmp, this.file);
  }

  /* ----------------------------------------------------------- directories */

  outputDir() {
    const configured = String(this.settings.outputDir ?? '').trim();
    if (configured !== '' && isAbsolute(configured)) return resolve(configured);
    return join(this.root, 'outputs');
  }

  uploadsDir() { return join(this.root, 'uploads'); }

  /* --------------------------------------------------------------- history */

  get jobsFile() { return join(this.root, 'jobs.json'); }

  async recordJob(job) {
    const jobs = await this._readJobs();
    jobs.unshift(job);
    await this._writeJobs(jobs.slice(0, 200));
    return job;
  }

  async updateJob(id, patch) {
    const jobs = await this._readJobs();
    const index = jobs.findIndex((j) => j.id === id);
    if (index >= 0) {
      jobs[index] = { ...jobs[index], ...patch };
      await this._writeJobs(jobs);
      return jobs[index];
    }
    return undefined;
  }

  async listJobs(limit = 50) {
    const jobs = await this._readJobs();
    return jobs.slice(0, Math.max(1, limit));
  }

  async _readJobs() {
    try { return JSON.parse(await readFile(this.jobsFile, 'utf8')); } catch { return []; }
  }

  async _writeJobs(jobs) {
    const tmp = `${this.jobsFile}.tmp`;
    try {
      await writeFile(tmp, JSON.stringify(jobs, null, 2), 'utf8');
      await rename(tmp, this.jobsFile);
    } catch { /* history is best-effort */ }
  }
}

/** Merge one level deep for `launch` / `render`, replace everything else. */
export function mergeSettings(base, patch) {
  const out = { ...base };
  if (patch === undefined || patch === null || typeof patch !== 'object') return out;
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    if ((key === 'launch' || key === 'render') && value && typeof value === 'object' && !Array.isArray(value)) {
      out[key] = { ...(base[key] ?? {}), ...value };
    } else {
      out[key] = value;
    }
  }
  return out;
}

/* -------------------------------------------------------------- utilities */

export async function isFile(path) {
  try { return (await stat(path)).isFile(); } catch { return false; }
}

export async function isDir(path) {
  try { return (await stat(path)).isDirectory(); } catch { return false; }
}

export async function listDir(path) {
  try { return await readdir(path, { withFileTypes: true }); } catch { return []; }
}

/**
 * Places a `tela` install plausibly lives. The official installer drops it
 * beside the pack archive; our own download target is the first guess.
 */
export async function guessEngineCandidates() {
  const out = [];
  const roots = [
    'D:\\ComfyUI\\tela',
    'D:\\tela',
    'C:\\tela',
    join(process.env.LOCALAPPDATA ?? '', 'tela'),
    join(process.env.USERPROFILE ?? '', 'tela'),
  ].filter((p) => p !== '');
  for (const root of roots) {
    if (await isFile(join(root, 'bin', 'tela.exe'))) out.push({ dir: root, exe: join(root, 'bin', 'tela.exe'), source: 'known' });
  }
  // One level under D:\ComfyUI as well —整合包 users often unpack there.
  for (const entry of await listDir('D:\\ComfyUI')) {
    if (!entry.isDirectory()) continue;
    const dir = join('D:\\ComfyUI', entry.name);
    if (await isFile(join(dir, 'bin', 'tela.exe'))) out.push({ dir, exe: join(dir, 'bin', 'tela.exe'), source: 'scan' });
  }
  return out;
}

/** Model roots worth offering, including the ComfyUI packs on this machine. */
export async function guessModelRoots() {
  const out = [];
  const push = async (dir, source) => {
    if (await isDir(join(dir, 'diffusion_models'))) out.push({ dir, source });
    else if (await isDir(join(dir, 'models', 'diffusion_models'))) out.push({ dir: join(dir, 'models'), source });
  };
  for (const base of ['D:\\ComfyUI', 'D:\\models', 'C:\\ComfyUI']) {
    await push(base, 'scan');
    for (const entry of await listDir(base)) {
      if (!entry.isDirectory()) continue;
      await push(join(base, entry.name), 'scan');
      await push(join(base, entry.name, 'ComfyUI'), 'scan');
    }
  }
  return out;
}
