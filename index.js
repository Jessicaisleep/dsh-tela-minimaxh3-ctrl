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
import { Store, resolveDataDir } from './lib/store.js';
import { Server } from './lib/server.js';
import { Transfers } from './lib/download.js';
import { mountTelaRoutes } from './lib/routes.js';
import { mountTelaTools } from './lib/tools.js';
import { Runtime } from './lib/runtime.js';

export const name = 'dsh-tela-minimaxh3-ctrl';
export const inject = ['tools'];

const PLUGIN_ID = 'dsh-tela-minimaxh3-ctrl';

/* ------------------------------------------------------------------- apply */

export function apply(ctx) {
  const configured = ctx.get('settings')?.get?.(PLUGIN_ID)?.dataDir;
  const dataDir = resolveDataDir(configured);
  const store = new Store(dataDir);
  const transfers = new Transfers();
  const server = new Server(store);
  const rt = new Runtime({ store, transfers, server });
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
