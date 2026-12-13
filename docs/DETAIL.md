# TELA Workbench · Engineering Notes

A DSH plugin that wraps [`sfumato-ai/tela`](https://github.com/sfumato-ai/tela) — the C++/CUDA inference engine for MiniMax-H3 — into a panel you can click, tune and diagnose, and exposes the same actions as 14 `tela_*` model tools.

This document explains **why the plugin is cut this way**, **where each part lives**, and **the pitfalls that were hit**. To just use it, read [README.en.md](../README.en.md).

---

## 1. The real problem

tela is a **single binary with no workflow layer**: one `tela serve` process, every parameter on the command line, every action over HTTP. It has no node graph like ComfyUI and no GUI. For someone who "just wants one video", the three missing pieces are exactly what this plugin supplies:

| Missing | Consequence in practice | Where the plugin fixes it |
|---|---|---|
| No way to tell which parameters are frozen at start and which are per-request | You restart the process to change resolution, or you change quantisation and expect it to apply immediately | **The start button splits the parameters in two** (§3) |
| No way to know whether this machine can run it (compute capability / driver / VC++ / ffmpeg / weights) | Startup dies with a bare `DLL not found`, or weights OOM halfway through loading | ① Environment & deps (§4) |
| A 20 GB weight is a hand-typed huggingface command | One dropped connection restarts from zero | Weight card + resume + mirror fallback (§5) |

In one line: **tela is the engine, this plugin is the dashboard.** It does not replace the engine or change its behaviour; it puts the inputs the engine already requires where they belong.

---

## 2. The two halves

```
index.js        212 lines  Host half: process, routes, tools
client.js      1299 lines  Client half: the panel (React, no third-party deps)
lib/
  schema.js     317    parameter and weight catalogue — the single source of truth
  store.js      237    settings persistence (settings.json / jobs.json)
  server.js     236    tela serve lifecycle + authenticated HTTP client
  probe.js      318    environment check: 9 checks + doctor --json parsing
  routes.js     467    /tela/api/* — 23 routes
  tools.js      386    the 14 tela_* tools
  download.js   264    resumable downloads for the engine pack and weights
```

### 2.1 Why the catalogue is the single source of truth

`LAUNCH_PARAMS` / `RENDER_PARAMS` in `lib/schema.js` have three consumers:

- the panel's controls (`Field` in `client.js`, fed by `GET /tela/api/meta`)
- the model tools (`tela_params` returns them verbatim, `tela_set_params` accepts them by key)
- argv assembly at start (`launchArgs()`) and body assembly per request (`videoBody()` / `imageBody()`)

If the panel and the tools each kept a copy, **the same flag would end up spelled two ways**, and only a real machine would reveal it. So the catalogue exists once, and `tests/smoke.mjs` asserts that every launch spec has a `flag`, every render spec has a `field`, keys are unique, and descriptions are longer than 20 characters.

### 2.2 The mount-order trap in the host half

`apply()` does not call `ctx.get('webServer')`; it uses `ctx.inject(['webServer'], ...)`:

```js
ctx.inject(['webServer'], (webCtx) => {
  webCtx.effect(() => {
    const dispose = mountTelaRoutes(webCtx, rt);
    return () => { try { dispose?.(); } catch { /* ignore */ } };
  }, `${PLUGIN_ID}: routes`);
});
```

The reason: loader entries come up **concurrently**, so at `apply` time `webServer` may not be active yet. A one-shot `ctx.get()` silently returns `undefined`, the routes are never mounted — and nothing reports an error. A headless host never activates that fiber, which leaves exactly the tools available: that is the intended behaviour.

The client half has the same shape: slot registration goes through `ctx.slots.inject('main', () => ctx.slots.register(...))` rather than a bare `register()`, because `main` and `sidebar.panellist` are declared later by whoever owns the layout. A bare `register()` is silently dropped (the comment at `client.js:1275-1287` records this).

### 2.3 Unloading the plugin must kill the process

```js
ctx.effect(() => () => { rt.server.stop().catch(() => undefined); }, `${PLUGIN_ID}: engine cleanup`);
```

Without it, `tela serve` keeps 12–20 GB of weights resident in VRAM; the next start competes with it, and the error does not look like "the previous instance never exited". `stop()` uses `taskkill /pid <pid> /T /F`: `tela serve` spawns nothing itself, but on Windows a killed parent can orphan `ffmpeg`, and `/T` takes the whole tree.

---

## 3. The core design: the start button splits the parameters

This is **the one design you have to understand**, and it is the entire reason for the panel's layout.

### 3.1 What actually separates the two kinds

| | Before start (`LAUNCH_PARAMS`, 15) | After start (`RENDER_PARAMS`, 10) |
|---|---|---|
| Where it goes | argv of `tela serve` | JSON body of `POST /v1/videos` / `/v1/images/*` |
| When it is fixed | the moment the process starts | every request |
| What a change costs | **a restart** (the panel greys the controls out and says so) | takes effect on the next render, no weight reload |
| Typical entries | `--port` `--checkpoint` `--quant dit=` `--vram-budget` `--cuda-graph` `--spark` | `size` `frames` `seed` `steps` `cfg` `audio` `prompt_neg` |
| Why | decides how weights are quantised, what stays resident, how the CUDA graph is captured | decides what this one render produces |

The user's own words were "one part can only be adjusted before start and is frozen afterwards, the other part is adjustable after start (like a ComfyUI node)". So the UI is **not two tabs — it is one vertical line split by a button**. The split itself is the explanation.

### 3.2 The six-block layout (user-specified, locked by a test)

`Panel` renders these in order when `tab === 'render'` (`client.js:1110-1179`):

| # | Component | Content |
|---|---|---|
| ① | `StepEnvironment` | check table + engine dir/install + weight root + reuse-ComfyUI-models + **required-only** weight table (`requiredOnly`) + transfer progress |
| ② | `LaunchSection` | pre-start parameters, grouped by `LAUNCH_GROUPS = ['网络','权重','资源','性能','输出']` |
| ③ | `StartBar` | **the divider**: status badge, `baseUrl · pid`, uptime, port input, start/stop |
| ④ | `RenderSection` | post-start parameters |
| ⑤ | prompt card | 4-row textarea |
| ⑥ | references card | add-files button + path textarea + generate button + output dir |

The order is asserted by `tests/layout.mjs` — **changing the layout fails the test**:

```
OK order: StepEnvironment > LaunchSection > StartBar > RenderSection > prompt > refs
tree nodes: 40
```

That test stubs React (`createElement`/`useState`/`useEffect`/`useCallback`/`useMemo`/`useRef`/`Fragment`) plus a fake `window.__ModuleLoader__` to capture the factory, runs the real `client.js` through `new Function('window', src)`, then walks the element tree produced by the `main` slot's render. **No browser, no DSH.**

### 3.3 Every control carries a description

The requirement was "write the descriptions properly". In implementation, `Field` unconditionally renders `spec.desc` underneath the control (`client.js:335`), and `smoke.mjs` asserts `desc.length > 20` — a description too short to say anything is a test failure.

Why this deserves a test: these are engine flags, and **a wrong value does not mean "no effect", it means "refuses to load"**. For example:

- LoRA `:fold` only works on INT8/BF16 base weights; INT4 pre-quantised weights require `:branch`, otherwise startup errors out immediately;
- for stills `frames` must be 1, otherwise the image weights error;
- with `cfg > 1.0` you cannot enable windowing or pair `--dwd-adapter`, or tela refuses to run.

A bare label is a trap, so the description is not decoration — it is an anti-mistake device.

### 3.4 Locked, not silently ignored

```js
// Launch flags are frozen while serving; the panel greys them out rather
// than letting the user type into a control that cannot take effect.
function runningAndLocked(_spec, running) { return Boolean(running); }
```

While the server runs, every control in block ② is `disabled` and the heading gains "running, parameters locked". The API enforces it too: `POST /tela/api/settings` returns `restartRequired: true` plus `note: '启动参数已改，需要重启服务后生效。'` when `patch.launch` is present and the server is up — it never quietly keeps the old weights running.

### 3.5 You must be able to see what was actually launched

`GET /tela/api/tela/command` returns the full argv from `previewCommand()`, and the panel shows it permanently. The rationale is in the `client.js` comment: verifying a flag hypothesis should not require a debugger. You can paste that line into a terminal to reproduce, and a bug report does not have to guess.

---

## 4. ① Environment & deps: the 9 checks

`probeEnvironment()` in `probe.js` returns `{ok, checks, weights, doctor, probedAt}`; every check has the fixed shape `{id, title, ok, detail, hint, required}` — `hint` is only set on failure and is rendered as a yellow line, so the wording never has to be vague.

| id | required | What it checks | What to do on failure |
|---|---|---|---|
| `engine` | ✓ | is `<engineDir>\bin\tela.exe` there | download the engine, or point at the right directory |
| `doctor` | ✓ | run `tela doctor --json`, read ABI/CUDA | expand the raw output and read the error |
| `gpu` | ✓ | `doctor.report.gpu`: name, `sm_` capability, driver, free/total VRAM | **only sm_86 / 89 / 120 / 121**; other cards are told outright that they are unsupported |
| `ffmpeg` | ✓ | `doctor.report.media.ffmpeg` and `ffprobe` | the pack ships `bin\ffmpeg\`; check that directory is intact |
| `ffmpeg-bundled` | ✗ | the pack's own `bin\ffmpeg\ffmpeg.exe` | irrelevant if a system ffmpeg works |
| `vcrt` | ✓ | `vcruntime140.dll` / `vcruntime140_1.dll` / `msvcp140.dll` in `System32`, **≥2 counts as present** | install the VC++ 2015-2022 x64 runtime |
| `python` | ✗ | `python -c "import sys;print(sys.version.split()[0])"` | only affects downloader speed, not usability |
| `output` | ✓ | `access(W_OK)` on the output directory | pick a writable directory or fall back to the default |
| `weights` | ✓ | required weights after filtering by `REQUIRED_ROLES = {base, dit}` | tick the missing ones and download |

### 4.1 Why `doctor --json` is the primary source, not our own disk scan

The engine **itself** knows how it resolves model roots (including the `COMFYUI_MODELS` fallback root). `doctor.report.models` carries `checkpoints` / `text_encoders` / `vaes` / `loras` / `missing_components` / `roots`, plus a VRAM `plan`. Scanning directories gets you filenames; it does not get you "which family this safetensors belongs to, what quantisation it uses, whether it can serve as a checkpoint". That is why **the checkpoint dropdown's options come from doctor at runtime and are not hard-coded** (`options: []` for `checkpoint` in `schema.js` is deliberate, not an oversight; `client.js` fills it from `GET /tela/api/models`).

The environment `runDoctor` sets up (`probe.js`):

```js
env.TELA_MODELS      = modelsDir
env.COMFYUI_MODELS   = comfyuiModelsDir
env.TELA_CACHE       = cacheDir
env.TELA_ROOT        = engineDir
env.PATH             = `<engineDir>\bin\ffmpeg;<engineDir>\bin;` + existing PATH
```

Timeout is `DOCTOR_TIMEOUT_MS = 60_000`. `extractJson()` pulls the outermost JSON out of a stdout that may carry a banner, rather than assuming clean output.

### 4.2 Three directories, filled separately

Block ① offers three inputs, and **not** for looks:

| Field | Env var | Purpose |
|---|---|---|
| Engine dir `engineDir` | `TELA_ROOT` | pack root containing `bin\tela.exe` |
| Weight root `modelsDir` | `TELA_MODELS` | download target; subdirectories `diffusion_models/text_encoders/vae/loras` |
| Reuse ComfyUI models `comfyuiModelsDir` | `COMFYUI_MODELS` | **a second lookup root**: the same weight files already sitting in ComfyUI need not be downloaded again |

The third is a pragmatic decision: a user's machine usually already runs a ComfyUI pack, and files like `minimax_h3_video_vae_int8_convrot.safetensors` are byte-identical. Point at it and they show up as present, saving 20+ GB of transfer.

`store.js` also provides `guessEngineCandidates()` / `guessModelRoots()` behind `GET /paths/detect`: it scans one level under `D:\ComfyUI` for `bin\tela.exe`, and recognises both the `diffusion_models` and `models\diffusion_models` layouts (ComfyUI packs commonly have both).

---

## 5. Downloading the engine and the weights

### 5.1 The three edges of resumable download

`downloadFile()` (`download.js:75`) writes `<target>.part` and sends `Range: bytes=N-` based on its size next time. Three edges that must be handled:

1. **Server ignores Range and answers 200 with the full body** → `append = res.status === 206`; anything but 206 means `unlink(.part)` and start over. Never splice new bytes onto old ones.
2. **Total length has more than one source** → prefer the `/N` from `content-range`, fall back to `content-length` (adding back `startAt`).
3. **Incomplete files must not be renamed** → `received < total` throws and **keeps `.part`**; only an exact byte match reaches `rename()`. This is the core rule: better a resumable half-file than a plausible-looking corrupt one.

### 5.2 The 12-entry weight manifest, required-ness by role

Each `WEIGHT_ITEMS` entry carries `id / repo / path / dir / sizeGb / role / label / note`, with `role` from `WEIGHT_ROLES`:

| role | Meaning | Required |
|---|---|---|
| `base` | base components (VAE / text encoder) | ✓ nothing runs without them |
| `dit` | main checkpoint | ✓ at least one |
| `image` | still-image VAE | ✗ |
| `lora` | speed / quality LoRA | ✗ as needed |
| `optional` | optional extras | ✗ |
| `oracle` | high-precision reference version (21 GB INT8) | ✗ only with VRAM to spare |

**Pitfall (fixed)**: the `dit-*` entries live under `diffusion_models/`, so deciding required-ness by "does the directory equal `vae`/`text_encoders`/`diffusion_models`" would mark LoRAs as required too. The correct rule filters by `REQUIRED_ROLES`, and `tests/smoke.mjs` asserts this separately with the reason written down.

**One manifest, two audiences (fixed)**: `WeightTable` takes a `requiredOnly` switch — step ① passes `requiredOnly: true` (only `base` + `dit`, the minimum that boots) while the Weights tab passes nothing (all 12, for people installing LoRAs or the oracle). Both views used to render the full manifest, putting the same table on screen twice; step ① now also prints "the rest lives in the Weights tab" underneath. `tests/layout.mjs` asserts that step ①'s table has `requiredOnly === true`, that optional extras never leak into it, and that step ① renders `weightsMoreHint`.

### 5.3 Mirror fallback

`HF_HOSTS = ['https://huggingface.co', 'https://hf-mirror.com']`, tried in order, throwing only when all fail. The `.part` file resumes across hosts (same bytes). Progress all lands in `Transfers` (an in-memory Map); the panel polls the single `GET /transfers` endpoint, and entries are dropped 10 minutes after finishing.

**Serial, not parallel**: `rt.enqueue()` is a single promise chain. Running several 20 GB streams at once just shreds the link — `routes.js:199` says exactly that in a comment.

---

## 6. Engine process and generation

### 6.1 Starting

```js
const args = ['serve', ...launchArgs(cfg.launch ?? {})];
```

The "empty means omit" branch in `launchArgs()` is the important part: `push()` skips `''` / `undefined` / `null`, and `pushBool()` only accepts `'on'` / `'off'`. So "unspecified" and "explicitly empty string" are identical in argv — the easiest thing to break in the UI without noticing, which is why `smoke.mjs` asserts the exact argv.

After start, `waitForHealth(180_000)` polls `/health` every 1.5 s. The **3-minute budget** exists because a first start has to read 12–20 GB of weights into VRAM (INT4 ~1.4 s, INT8 longer, plus CUDA graph capture). An early exit carries the concrete code and hint (port taken / checkpoint filename missing / LoRA incompatible with the quantisation).

Logs: stdout+stderr both go to `serve.log`, with the last 400 lines kept in memory for the panel.

### 6.2 Generation: video is async, image is sync

That is engine behaviour, not a choice:

| | Video | Image |
|---|---|---|
| Submit | `POST /v1/videos` → returns `id`/`task_id` | `POST /v1/images/generations` |
| Wait | poll `GET /v1/videos/<id>` every 2 s, read `progress` | returns `b64_json` synchronously |
| Save | `GET /v1/videos/<id>/content`, write the bytes to MP4 | base64-decode to PNG |
| Timeout | `max(20 min, frames × 1 min)` | 30 min |

The polling budget scales linearly with frame count (`index.js:103`): a 500-frame 1080p windowed render genuinely can take an hour, so a flat 20 minutes would misfire.

The saved filename is `<timestamp>-<prompt slug>-<jobid>.mp4`, with the slug replacing `\/:*?"<>|` and whitespace with `_` before truncating to 24 characters — Windows filenames cannot contain those characters, so using the prompt verbatim would fail to write.

**Fallback path**: some builds lack `/content`, so the code falls back to `output.url` in `GET /v1/videos/<id>` and returns `{remote: true}`. Images behave the same way (`b64_json` or `url`).

### 6.3 Job records

`jobs.json` keeps the last 200 entries; `GET /jobs` returns 50; `tela_jobs` accepts 1–200. Writes are `.tmp` + `rename` for atomicity, and **a failed history write does not throw** (`store.js:163`: history is best-effort) — losing history must not turn a successful render into an error.

---

## 7. HTTP surface: 23 routes

Prefix `/tela/api` (`const API = '/tela/api'` in `routes.js`).

| Group | Routes | Method |
|---|---|---|
| Metadata | `/meta` `/state` | GET |
| Settings | `/settings` | POST |
| Path detection | `/paths/detect` | GET |
| Environment | `/env` `/models` `/weights` | GET |
| Downloads | `/weights/download` `/engine/release` `/engine/install` `/transfers` | mixed |
| Process | `/tela/start` `/tela/stop` `/tela/free` `/tela/command` | mixed |
| Process status | `/tela/status` | GET |
| Generation | `/generate` `/jobs` | POST / GET |
| Material | `/upload` `/media` | POST / GET |
| Output | `/outputs` `/outputs/delete` `/open-output-dir` | mixed |

### 7.1 Three security constraints

1. **Same-origin check**: every mutating route goes through `sameOrigin(request)`. No `Origin` header (curl, a local script) is allowed through; if present it must match `Host`. These routes start processes and write 20 GB files — "it's local anyway" is not a reason to skip this.
2. **`/media` only reads the output directory**: `path` comes from the browser, and after `resolve()` it must sit inside `outputDir` (`target === root || target.startsWith(root + sep)`), otherwise 403. Otherwise arbitrary file read is a gift to any XSS.
3. **`/outputs/delete` only deletes inside the output directory**: same prefix test, and `startsWith(root + sep)` rather than `startsWith(root)` — the latter would let `D:\out-evil` pass a check for `D:\out`.

`/media` also implements **Range**; without it an HTML5 `<video>` cannot seek. 416 responses carry `content-range: bytes */<size>` per spec.

### 7.2 The API key never goes back to the browser

`redact()` (`routes.js:461`) replaces `launch.apiKey` with `••••••` before returning. The panel does not need the real value (it only checks whether something is set), while the server reads the raw value through `server.apiKey()` to add `Authorization: Bearer`.

---

## 8. The 14 model tools

All named `tela_*` and aligned with the panel's vocabulary (env / start / generate / status / weights) so the two can be referenced together in conversation.

| Tool | Purpose | Key arguments |
|---|---|---|
| `tela_env` | the 9 checks, returning `{id,title,ok,detail,hint}` | — |
| `tela_models` | what the engine actually resolves + VRAM plan | — |
| `tela_start` | start `tela serve` | a subset of the 15 launch parameters |
| `tela_stop` | stop the server, release VRAM | — |
| `tela_status` | running?, pid, uptime, health, log tail | `logLines` |
| `tela_free_vram` | `POST /free` to unload resident VRAM | — |
| `tela_generate` | video/image (video waits, saves, returns the path) | `prompt` (required), `refs`, `render`, `wait` |
| `tela_jobs` | recent jobs | `limit` |
| `tela_install_engine` | download and unpack the release zip | `destDir` (required), `variant` |
| `tela_engine_release` | latest version and assets | — |
| `tela_download_weights` | download weights (resume + mirror) | `ids` (required), `modelsDir` |
| `tela_transfers` | live download progress | — |
| `tela_params` | list parameter definitions (launch / render / all) | `section` |
| `tela_set_params` | change settings | `launch` / `render` / the three directories |

### 8.1 Tools and panel share state

Both operate the **same** `Store` instance (held by `Runtime`), so a launch parameter changed by a tool is visible in the panel after a refresh, and vice versa. `tela_set_params` returns `restartRequired: running && patch.launch !== undefined` — the "does this need a restart" decision lives on the server, so the model does not have to guess.

`tela_start` accepts parameter overrides: it patches `{launch: {...}}` into the store first, then starts, so "try a different checkpoint once" does not need two calls.

---

## 9. Pitfalls hit along the way

### 9.1 `quantDit`'s default was not in its own options

`quantDit` had `def: 'int4'` while `options` was `['', 'bf16', 'int8', 'w4a4', 'w4a8', 'nvfp4', 'nvfp4a8']` — **no `int4`**. `Field` has a guard that renders `（清单里没有）` for a value missing from the options, so the dropdown grew a phantom entry. `'int4'` is now in the options.

The guard itself stays (a deleted checkpoint should still be visible as its old value), but the catalogue must be self-consistent — `smoke.mjs` now asserts that the default of any select lives in its options.

### 9.2 Descriptions that were too short

`RENDER_PARAMS.pixFmt` originally said only "empty = server default. single override." (12 characters), which fails "write the descriptions properly". It now explains the `yuv420p` / `yuv444p` compatibility difference plus "empty = inherit the pre-start value". The >20-character test threshold exists for exactly this kind of regression.

### 9.3 Judging Chinese file content through pwsh `Get-Content` misleads

Chinese often renders as `??` in the terminal, which makes it look like the `edit` tool failing to match is an encoding problem. Reads and writes were fine all along — **use the `read` tool to get accurate text** before editing, and never trust `Get-Content` mojibake as evidence.

### 9.4 Do not run `tela serve --help` while you need the GPU

`--help` really does load models and takes the card. Confirm nothing else is waiting for VRAM before checking help.

### 9.5 Engine docs lag behind the code

The upstream README claims a Spark row cap of `197,632`, but `native/src/kernels/attn/phases.h` has `k_spark_max_tiles = 65535` → the real cap is 4,194,240 rows (commit `577074c` raised it; the README did not follow). The panel's `spark` description states the **code** fact, not the README.

### 9.6 DSH 0.3.0 changed the tool `output` contract, and all 14 tools disappear silently

On 0.2.x a tool's `output` was a bare JSON Schema:

```js
const OUTPUT = { type: 'object', properties: { ok: { type: 'boolean' } } };
```

Since 0.3.0 it must be `{ schema, render, presentationMeta? }`. A bare schema throws inside
`tools.register()`: `tool "tela_env" must declare output { schema, render, presentationMeta? }` — and
`mountTelaTools`'s `reg()` is `try { ... } catch (error) { console.warn(...) }`. **The throw is swallowed by
our own catch: one warn line in the console and every `tela_*` tool is gone** while the panel still renders.
The symptom is maximally misleading: `node tests/smoke.mjs` stays green (it imports modules, it never
registers tools) and the only visible effect is "the model suddenly cannot use the tela tools".

The fix:

```js
const OUTPUT_SCHEMA = { type: 'object', properties: { ok: {...}, error: {...} }, additionalProperties: true };
function renderResult(_args, value) {
  return [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }];
}
const OUTPUT = { schema: OUTPUT_SCHEMA, render: renderResult };
```

**The lesson matters more than the fix**: the trap was not that the API changed, it was that registration
failed inside a swallowed catch while the suite stayed green. `smoke.mjs` now mounts the real tool set against
a fake `ctx`, collects every def passed to `register()`, and asserts `output.schema` is an object,
`output.render` is a function, and the count is 14. The assertion was verified to go red on the old shape
before being kept.

---

## 10. Tests

Three layers, none needing DSH, the engine, or a GPU:

```bash
node tests/smoke.mjs     # 38 checks: catalogue / argv / body / settings merge / standalone imports / identity / tool output contract
node tests/layout.mjs    # six-block order + element tree
npm run test:all         # both
```

`smoke.mjs` covers the layer where "wrong does not report an error":

- every spec has `key`/`label`/`desc` (>20 chars), keys are unique, launch specs carry a `flag`, render specs carry a `field`, select defaults are inside their options;
- `launchArgs` / `videoBody` / `imageBody` produce **exact** argv and JSON, including the "empty means omit" branch;
- `mergeSettings`: top-level replace plus a one-level deep merge for `launch`/`render` (a partial patch must not wipe sibling fields in the same group);
- the 7 lib modules import standalone (catching an accidental import of something only DSH provides);
- `index.js`'s identity declaration; `client.js` requiring only `react` and registering through `__ModuleLoader__`.

`layout.mjs` covers the layer where "the order is wrong but it still looks fine" — the requirement was explicitly "separate the two parts with the start button", so the order is a requirement, not taste, and therefore gets locked.

---

## 11. What this deliberately does not do

- **It does not change engine behaviour.** No patching `tela.exe`, no quantisation decisions on its behalf, no rewriting the HTTP contract.
- **No two-stage latent upscaling.** tela has no such capability (only pixel-space `--upscaler relayvsr|seedvr2`), and the panel will not pretend otherwise.
- **No Qwen-Image.** The engine registry only knows `h3` / `seedvr2` / `relayvsr`.
- **No parallel downloads.** See 5.3.
- **The API key never goes back to the front end.** See 7.2.
- **No "maybe / probably" in the UI.** If something cannot be measured, it says so, and `hint` gives the next executable step.
