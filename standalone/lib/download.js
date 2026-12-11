/**
 * Downloads: the engine archive and the weight files.
 *
 * Everything is resumable. A 20 GB checkpoint on a flaky link must be able to
 * continue rather than restart, so the downloader:
 *   - writes to `<target>.part` and appends via HTTP `Range`
 *   - verifies the final size against `Content-Length`/`Content-Range`
 *   - renames to the final name only when the byte count matches
 *
 * Zip extraction uses the `tar.exe` (bsdtar) that ships with Windows 10/11 —
 * no npm dependency, and it handles the 13+ GB archives fine.
 *
 * Hugging Face is reachable directly on some networks and not others, so each
 * file tries `huggingface.co` first and `hf-mirror.com` second.
 */
import { createWriteStream } from 'node:fs';
import { mkdir, rename, stat, unlink } from 'node:fs/promises';
import { dirname, join, basename } from 'node:path';
import { run } from './probe.js';
import { WEIGHT_ITEMS } from './schema.js';
import { isFile } from './store.js';

const HF_HOSTS = ['https://huggingface.co', 'https://hf-mirror.com'];
const GH_RELEASE_API = 'https://api.github.com/repos/sfumato-ai/tela/releases/latest';

/* ------------------------------------------------------------------- jobs */

/**
 * In-memory registry of long-running transfers so the panel can poll one
 * endpoint for every progress bar. Entries are dropped 10 min after they end.
 */
export class Transfers {
  constructor() { this.map = new Map(); }

  create(id, label, totalBytes) {
    const job = {
      id, label, totalBytes: totalBytes || 0, receivedBytes: 0,
      status: 'running', startedAt: Date.now(), updatedAt: Date.now(),
      error: undefined, note: undefined, speedBps: 0,
    };
    this.map.set(id, job);
    this._prune();
    return job;
  }

  update(id, patch) {
    const job = this.map.get(id);
    if (!job) return;
    Object.assign(job, patch, { updatedAt: Date.now() });
    const elapsed = (job.updatedAt - job.startedAt) / 1000;
    if (elapsed > 0.5) job.speedBps = Math.round((job.receivedBytes - (job._lastBytes ?? 0)) / Math.max(0.5, elapsed) * 1) || job.speedBps;
  }

  get(id) { return this.map.get(id); }
  list() { this._prune(); return [...this.map.values()]; }
  remove(id) { this.map.delete(id); }

  _prune() {
    const cutoff = Date.now() - 10 * 60_000;
    for (const [id, job] of this.map) {
      if (job.status !== 'running' && job.updatedAt < cutoff) this.map.delete(id);
    }
  }
}

/* ---------------------------------------------------------------- download */

/**
 * Fetch `url` into `target`, resuming a `.part` file when one exists.
 * @param {string} url
 * @param {string} target absolute final path
 * @param {(received:number,total:number)=>void} [onProgress]
 * @param {{signal?:AbortSignal}} [opts]
 */
export async function downloadFile(url, target, onProgress, opts = {}) {
  await mkdir(dirname(target), { recursive: true });
  const part = `${target}.part`;
  let startAt = 0;
  try { startAt = (await stat(part)).size; } catch { startAt = 0; }

  const headers = {};
  if (startAt > 0) headers.Range = `bytes=${startAt}-`;

  const res = await fetch(url, { headers, signal: opts.signal, redirect: 'follow' });
  if (!res.ok && res.status !== 206) {
    throw new Error(`HTTP ${res.status} ${res.statusText} · ${url}`);
  }
  // A server that ignores Range answers 200 with the whole body: restart.
  let append = res.status === 206;
  if (!append && startAt > 0) {
    startAt = 0;
    try { await unlink(part); } catch { /* ignore */ }
  }

  const lenHeader = res.headers.get('content-length');
  const rangeHeader = res.headers.get('content-range');
  let total = 0;
  if (rangeHeader) {
    const m = /\/(\d+)$/.exec(rangeHeader);
    if (m) total = Number(m[1]);
  } else if (lenHeader) {
    total = Number(lenHeader) + (append ? startAt : 0);
  }

  const out = createWriteStream(part, { flags: append ? 'a' : 'w' });
  let received = append ? startAt : 0;
  onProgress?.(received, total);

  if (!res.body) throw new Error('响应没有 body');
  const reader = res.body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      received += value.byteLength;
      if (!out.write(Buffer.from(value))) {
        await new Promise((resolve) => out.once('drain', resolve));
      }
      onProgress?.(received, total);
    }
  } finally {
    await new Promise((resolve) => out.end(resolve));
  }

  if (total > 0 && received < total) {
    throw new Error(`传输不完整：${received}/${total} 字节（已保留 .part，可重试续传）`);
  }
  await rename(part, target);
  return { target, bytes: received, total };
}

/* ------------------------------------------------------------------ engine */

/** Ask GitHub for the newest release and its Windows archives. */
export async function latestEngineRelease() {
  const res = await fetch(GH_RELEASE_API, {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'dsh-tela-minimaxh3-ctrl' },
  });
  if (!res.ok) throw new Error(`GitHub API HTTP ${res.status}（可能被限流或网络被墙）`);
  const json = await res.json();
  const assets = (json.assets ?? [])
    .filter((a) => /windows-x86_64-(cu134|cu128)\.zip$/i.test(a.name))
    .map((a) => ({
      name: a.name,
      url: a.browser_download_url,
      size: a.size,
      variant: /cu134/i.test(a.name) ? 'cu134' : 'cu128',
    }));
  return { tag: json.tag_name, publishedAt: json.published_at, assets };
}

/**
 * Download + unpack the engine into `destDir` (a pack root: destDir/bin/tela.exe).
 * @param {{variant?:'cu134'|'cu128', destDir:string, transfers:Transfers, id?:string}} o
 */
export async function installEngine({ variant = 'cu134', destDir, transfers, id = 'engine' }) {
  const rel = await latestEngineRelease();
  const asset = rel.assets.find((a) => a.variant === variant) ?? rel.assets[0];
  if (!asset) throw new Error(`release ${rel.tag} 里没有 Windows 包`);

  const job = transfers.create(id, `引擎 ${asset.name}`, asset.size);
  const zipPath = join(dirname(destDir) || destDir, asset.name);
  try {
    await downloadFile(asset.url, zipPath, (received, total) => {
      transfers.update(id, { receivedBytes: received, totalBytes: total || asset.size });
    });
    transfers.update(id, { note: '解压中…' });
    await mkdir(destDir, { recursive: true });
    const untar = await run('tar.exe', ['-xf', zipPath, '-C', destDir], { timeoutMs: 30 * 60_000 });
    if (untar.code !== 0) throw new Error(`解压失败：${untar.stderr.slice(-800) || untar.stdout.slice(-800)}`);
    await flattenSingleRoot(destDir);
    const exe = join(destDir, 'bin', 'tela.exe');
    if (!(await isFile(exe))) throw new Error(`解压完成但 ${exe} 不存在，可能是压缩包结构变了`);
    transfers.update(id, { status: 'done', note: `${rel.tag} · ${asset.name}` });
    return { ok: true, tag: rel.tag, exe, destDir };
  } catch (error) {
    transfers.update(id, { status: 'failed', error: String(error?.message ?? error) });
    throw error;
  } finally {
    try { await unlink(zipPath); } catch { /* keep nothing */ }
  }
}

/**
 * A GitHub archive usually unpacks to `tela/` inside the target. If the target
 * ends up with exactly one directory and no bin/, lift its contents one level.
 */
async function flattenSingleRoot(dir) {
  const { readdir } = await import('node:fs/promises');
  let entries;
  try { entries = await readdir(dir, { withFileTypes: true }); } catch { return; }
  const dirs = entries.filter((e) => e.isDirectory());
  const files = entries.filter((e) => e.isFile());
  if (dirs.length !== 1 || files.length > 0) return;
  if (dirs[0].name === 'bin') return;
  const inner = join(dir, dirs[0].name);
  for (const entry of await readdir(inner)) {
    const from = join(inner, entry);
    const to = join(dir, entry);
    try { await rename(from, to); } catch { /* leave it */ }
  }
  try {
    const { rmdir } = await import('node:fs/promises');
    await rmdir(inner);
  } catch { /* ignore */ }
}

/* ----------------------------------------------------------------- weights */

export function weightById(id) { return WEIGHT_ITEMS.find((w) => w.id === id); }

/**
 * Download one weight file into `<modelsDir>/<dir>/<name>`.
 * @param {{id:string, modelsDir:string, transfers:Transfers}} o
 */
export async function downloadWeight({ id, modelsDir, transfers }) {
  const item = weightById(id);
  if (!item) throw new Error(`未知权重 id: ${id}`);
  const name = item.path.split('/').pop();
  const target = join(modelsDir, item.dir, name);
  if (await isFile(target)) {
    return { ok: true, skipped: true, target, reason: '已存在' };
  }
  const job = transfers.create(`w:${id}`, item.label, item.sizeGb * 1e9);
  const errors = [];
  for (const host of HF_HOSTS) {
    const url = `${host}/${item.repo}/resolve/main/${item.path}`;
    try {
      transfers.update(`w:${id}`, { note: host.includes('mirror') ? '走镜像 hf-mirror.com' : '直连 huggingface.co' });
      await downloadFile(url, target, (received, total) => {
        transfers.update(`w:${id}`, { receivedBytes: received, totalBytes: total || item.sizeGb * 1e9 });
      });
      transfers.update(`w:${id}`, { status: 'done', note: basename(target) });
      return { ok: true, target, bytes: job.receivedBytes };
    } catch (error) {
      errors.push(`${host}: ${error?.message ?? error}`);
      // A stale .part from the other host is fine to keep (same bytes), but a
      // failure very early (e.g. 401 on a gated repo) should move on fast.
    }
  }
  transfers.update(`w:${id}`, { status: 'failed', error: errors.join(' | ') });
  throw new Error(`下载失败：${errors.join(' | ')}`);
}

/** Which manifest entries are missing under a models root. */
export async function missingWeights(modelsDir, presentNames) {
  const out = [];
  for (const item of WEIGHT_ITEMS) {
    const name = item.path.split('/').pop();
    if (presentNames?.has(name)) continue;
    if (await isFile(join(modelsDir, item.dir, name))) continue;
    out.push(item);
  }
  return out;
}

export async function freeSpace(dir) {
  try {
    const s = await stat(dir);
    return s.blocks !== undefined ? s.blocks * 512 : undefined;
  } catch {
    return undefined;
  }
}
