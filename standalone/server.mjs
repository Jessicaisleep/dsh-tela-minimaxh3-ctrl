/**
 * Standalone server for the browser-only workbench.
 *
 * `index.js` mounts the panel's HTTP surface onto the DSH web server, which
 * means the workbench normally requires DSH to be running. This script mounts
 * *the same* route table onto a plain `node:http` server, so the page in this
 * folder is a full-featured front end with no DSH, no React and no build step.
 *
 * This folder is self-contained: `lib/` next to this file carries every module
 * the route table needs (catalogue, probing, downloads, engine process, job
 * store). Copying this one folder to another machine is enough — nothing here
 * reads from the plugin directory above it.
 *
 * Nothing about the API is re-implemented here. A shim object plays the role of
 * the host's `webServer` (one method: `register({kind, path, handler})`), the
 * real `mountTelaRoutes` fills it, and the HTTP server dispatches by exact path.
 * Parameter catalogues, environment probing, downloads, the engine process and
 * the job store are all the same modules the plugin uses — one source of truth.
 *
 *   node server.mjs                    # http://127.0.0.1:8770/
 *   node server.mjs --port 8771
 *   node server.mjs --data-dir D:\tela-data --no-open
 */
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

import { Store, resolveDataDir } from './lib/store.js';
import { Server } from './lib/server.js';
import { Transfers } from './lib/download.js';
import { Runtime } from './lib/runtime.js';
import { mountTelaRoutes } from './lib/routes.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const PLUGIN_ID = 'dsh-tela-minimaxh3-ctrl';
const DEFAULT_PORT = 8770;
/** Settings and rendered files land here unless --data-dir says otherwise. */
const DEFAULT_DATA_DIR = join(HERE, 'data');

/* ----------------------------------------------------------------- options */

function parseArgs(argv) {
  const out = { port: DEFAULT_PORT, dataDir: undefined, open: true, host: '127.0.0.1' };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => {
      const v = argv[i + 1];
      if (v === undefined || v.startsWith('--')) throw new Error(`${arg} 缺少取值`);
      i += 1;
      return v;
    };
    if (arg === '--port' || arg === '-p') out.port = Number(next());
    else if (arg === '--data-dir') out.dataDir = next();
    else if (arg === '--host') out.host = next();
    else if (arg === '--no-open') out.open = false;
    else if (arg === '--help' || arg === '-h') out.help = true;
    else throw new Error(`未知参数 ${arg}`);
  }
  if (!Number.isInteger(out.port) || out.port < 1 || out.port > 65535) {
    throw new Error(`--port 必须是 1-65535 的整数，收到 ${out.port}`);
  }
  return out;
}

const HELP = `TELA 工作台（独立版）

  node server.mjs [选项]

  --port, -p <n>     监听端口，默认 ${DEFAULT_PORT}（只绑回环地址）
  --host <addr>      监听地址，默认 127.0.0.1；改成 0.0.0.0 会暴露到局域网
  --data-dir <dir>   设置与历史存放目录；默认是本文件夹下的 data\\
  --no-open          启动后不自动打开浏览器
  -h, --help         显示这段说明

页面本身是同一文件夹里的 index.html，由本服务提供，因此 API 与页面同源，
不需要 CORS，也不放宽任何一条同源校验。整个文件夹可以单独复制到别的电脑用。`;

/* --------------------------------------------------------------- static */

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

/** Only the handful of files this folder ships — never a path from the URL. */
const STATIC_FILES = new Map([
  ['/', 'index.html'],
  ['/index.html', 'index.html'],
  ['/app.js', 'app.js'],
  ['/app.css', 'app.css'],
  ['/icon.svg', 'icon.svg'],
]);

async function serveStatic(response, name) {
  const target = join(HERE, name);
  let bytes;
  try {
    bytes = await readFile(target);
  } catch {
    response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    response.end('找不到页面文件');
    return;
  }
  response.writeHead(200, {
    'content-type': MIME[extname(target).toLowerCase()] ?? 'application/octet-stream',
    'content-length': bytes.length,
    'cache-control': 'no-cache',
  });
  response.end(bytes);
}

/* ------------------------------------------------------------------ main */

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    process.stdout.write(`${HELP}\n`);
    return;
  }

  // Defaults to `data/` inside this folder: a standalone copy must not depend on
  // DSH being installed, and `resolveDataDir` would otherwise fall back to
  // `%USERPROFILE%\.dsh\…` and silently share settings with a plugin that may
  // not exist on this machine.
  const dataDir = opts.dataDir === undefined
    ? DEFAULT_DATA_DIR
    : resolveDataDir(opts.dataDir);
  const store = new Store(dataDir);
  await store.init();

  const rt = new Runtime({ store, transfers: new Transfers(), server: new Server(store) });
  rt.ready = Promise.resolve(store.get());

  // The host contract `mountTelaRoutes` needs: exactly one method. Everything
  // else it reads from `rt`, which is the plugin's real runtime.
  const table = new Map();
  const webServerShim = {
    register({ kind, path, handler }) {
      if (kind !== 'exact') throw new Error(`独立服务器只支持 exact 路由，收到 ${kind}`);
      table.set(path, handler);
      return () => table.delete(path);
    },
  };
  const disposeRoutes = mountTelaRoutes({ get: (key) => (key === 'webServer' ? webServerShim : undefined) }, rt);
  if (typeof disposeRoutes !== 'function') throw new Error('路由未挂载：mountTelaRoutes 返回了空值');
  if (table.size === 0) throw new Error('路由表为空：mountTelaRoutes 没有注册任何路径');

  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', `http://${request.headers.host ?? '127.0.0.1'}`);
    const handler = table.get(url.pathname);
    if (handler !== undefined) {
      Promise.resolve()
        .then(() => handler(request, response))
        .catch((error) => {
          if (!response.headersSent) {
            response.writeHead(500, { 'content-type': 'application/json; charset=utf-8' });
            response.end(JSON.stringify({ ok: false, error: String(error?.message ?? error) }));
          } else {
            try { response.end(); } catch { /* ignore */ }
          }
        });
      return;
    }
    const name = STATIC_FILES.get(url.pathname);
    if (name !== undefined) {
      serveStatic(response, name).catch(() => {
        try { response.end(); } catch { /* ignore */ }
      });
      return;
    }
    response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    response.end('404');
  });

  server.on('error', (error) => {
    if (error?.code === 'EADDRINUSE') {
      process.stderr.write(`端口 ${opts.port} 已被占用：换一个 --port，或关掉占用它的进程。\n`);
    } else {
      process.stderr.write(`服务启动失败：${error?.message ?? error}\n`);
    }
    process.exitCode = 1;
  });

  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
    server.listen(opts.port, opts.host);
  }).catch(() => undefined);

  if (server.listening) {
    const shown = opts.host === '0.0.0.0' ? '127.0.0.1' : opts.host;
    const page = `http://${shown}:${opts.port}/`;
    process.stdout.write([
      `TELA 工作台（独立版）`,
      `  地址    ${page}`,
      `  数据    ${dataDir}`,
      `  引擎    ${String(store.get().engineDir ?? '') || '（尚未指定）'}`,
      `  Ctrl+C 退出`,
      '',
    ].join('\n'));
    if (opts.open) {
      // `start` is the shell verb; spawn without a shell so no console flashes.
      spawn('cmd', ['/c', 'start', '', page], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    }
  }

  const shutdown = async () => {
    process.stdout.write('\n正在停止 tela 引擎…\n');
    try { disposeRoutes?.(); } catch { /* ignore */ }
    try { await rt.server.stop(); } catch { /* ignore */ }
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 4000).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((error) => {
  process.stderr.write(`${error?.message ?? error}\n`);
  process.exitCode = 1;
});

export { PLUGIN_ID };
