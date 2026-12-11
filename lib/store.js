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
import { LAUNCH_PARAMS, RENDER_PARAMS } from './schema.js';

const PLUGIN_ID = 'dsh-tela-minimaxh3-ctrl';
const SETTINGS_FILE = 'settings.json';

/**
 * The `launch` / `render` defaults are derived from the parameter catalogue so
 * the two can never drift: a default the engine would reject (a stale `int4`
 * for DiT, a boolean where the flag wants the literal `on`/`off`) is exactly
 * the class of bug that only shows up on a real start attempt.
 */
function defaultsFrom(params) {
  const out = {};
  for (const spec of params) out[spec.key] = spec.def ?? '';
  return out;
}

/**
 * Reconcile a persisted section against the parameter catalogue.
 *
 * `mergeSettings` merges one level deep, so a value written by an older build
 * survives every upgrade: a stored `quantDit: "int4"` (a value the engine has
 * since renamed to `w4a4`) or a `spark: true` left over from when this was a
 * checkbox would be forwarded verbatim and only surface as a failed start.
 * Unknown keys are dropped and off-catalogue values fall back to the default.
 */
export function reconcile(section, params) {
  const out = {};
  const known = new Map(params.map((p) => [p.key, p]));
  for (const [key, value] of Object.entries(section ?? {})) {
    const spec = known.get(key);
    if (!spec) continue;                       // dropped: key no longer exists
    if (spec.kind === 'select') {
      // Legacy booleans (true/false) map onto the on/off flags they replaced.
      const v = value === true ? 'on' : value === false ? 'off' : value;
      const str = v === undefined || v === null ? '' : String(v);
      // `free` selects are populated at runtime (checkpoint) or accept values
      // outside the preset list (size); clamping them to the catalogue would
      // silently overwrite a perfectly valid user choice.
      const free = spec.free === true || (spec.options ?? []).length === 0;
      out[key] = str === '' || free || (spec.options ?? []).includes(str) ? str : (spec.def ?? '');
    } else if (spec.kind === 'number') {
      const n = Number(value);
      out[key] = Number.isFinite(n) ? n : (spec.def ?? 0);
    } else if (spec.kind === 'list') {
      out[key] = Array.isArray(value) ? value.map(String) : [];
    } else {
      out[key] = value === undefined || value === null ? (spec.def ?? '') : value;
    }
  }
  for (const spec of params) if (!(spec.key in out)) out[spec.key] = spec.def ?? '';
  return out;
}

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
  launch: defaultsFrom(LAUNCH_PARAMS),
  /** Per-request parameters (sent in the JSON body of /v1/videos). */
  render: defaultsFrom(RENDER_PARAMS),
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
    // Older builds wrote values the engine no longer accepts; reconcile before
    // anything can hand them to `tela serve`.
    this.settings.launch = reconcile(this.settings.launch, LAUNCH_PARAMS);
    this.settings.render = reconcile(this.settings.render, RENDER_PARAMS);
    if (raw === undefined) await this._flush();
    return this.settings;
  }

  get() { return this.settings; }

  /** Shallow-merge by section and persist. Returns the new settings. */
  async patch(next) {
    await this.init();
    const merged = mergeSettings(this.settings, next);
    // A patch can carry a stale value just as easily as a loaded file can.
    merged.launch = reconcile(merged.launch, LAUNCH_PARAMS);
    merged.render = reconcile(merged.render, RENDER_PARAMS);
    this.settings = merged;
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
