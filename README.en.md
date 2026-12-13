# TELA Workbench (dsh-tela-minimaxh3-ctrl)

A DeepSeek Harness plugin that puts [`sfumato-ai/tela`](https://github.com/sfumato-ai/tela) — the C++/CUDA inference engine for MiniMax-H3 — into one panel. **One start button splits the parameters in two**: above it are the `tela serve` command-line flags (frozen the moment the process starts); below it are the fields sent in each request's JSON (the equivalent of a ComfyUI node's widgets).

```
┌─ TELA workbench ────────────────────────────────────────────┐
│ [ Workbench ] [ Environment ] [ Weights ] [ Output ] [ Logs ]│
├─────────────────────────────────────────────────────────────┤
│ ① Environment & deps   checks · engine install · weight roots│
│                        ↓ fix what is missing here            │
│ ② Before start         port · weights · quant · VRAM · perf  │
│ ═══════════════ Start service ═══ the button sits here ══════│
│ ④ After start          size · frames · seed · steps · CFG    │
│ ⑤ Prompt                                                     │
│ ⑥ References           reference image/video · generate      │
└─────────────────────────────────────────────────────────────┘
```

Chinese documentation: [README.md](README.md).

---

## What problem this solves

tela is a **single binary with no workflow layer**: one HTTP server, every parameter on the command line, no GUI. Three things it does not tell you:

| Missing | What actually happens | Where the panel fixes it |
|---|---|---|
| Which flags are frozen at start vs adjustable per request | You restart the process to change resolution, or you change quantisation and expect it to apply at once | The start button separates the two groups |
| Whether this machine can run it at all | Startup dies with a bare `DLL not found`, or weights OOM halfway through loading | Step ① runs 9 checks, one row each |
| A 20 GB weight is a hand-typed huggingface command | One dropped connection restarts from zero | Weight card with resume + mirror fallback |

---

## Requirements

| Item | Requirement |
|---|---|
| GPU | **sm_86 / 89 / 120 / 121** (RTX 30 / 40 / 50 series). Other compute capabilities are rejected by the engine, and the panel says so |
| Driver | CUDA 13.0+ → pick `cu134`; 12.8 only → `cu128` |
| VRAM | INT4 weights are ~11.8 GB; 16 GB is comfortable. `--vram-budget 3gb` streams the rest to RAM (slower) |
| Disk | Engine + weights: **20–60 GB** depending on how many roles you install |
| OS | Windows + VC++ 2015-2022 x64 runtime (`vcruntime140` / `msvcp140`) |
| Optional | If you already run a ComfyUI pack, point "Reuse ComfyUI models" at its `models` directory — the same weight files do not need downloading twice |

DSH: `>=0.2.2-rc.2 <0.4.0-0` (verified on both the 0.2 and 0.3 lines). Node `>=22`. The plugin has **zero third-party dependencies** — `node:` builtins only.

---

## Install

```bash
dsh plugin add dsh-tela-minimaxh3-ctrl
```

For development, use `link:`; changes to `client.js` take effect on a page refresh, `lib/*.js` and `index.js` need a desktop-process restart:

```json
"dsh-tela-minimaxh3-ctrl": "link:E:/DSHWORK/DSH插件/dsh-tela-minimaxh3-ctrl"
```

A "TELA workbench" entry appears in the sidebar.

---

## First run (in order — skipping steps is how you get stuck)

### 1. Environment check

Open the panel, look at step ①, press **Re-check**. 7 of the 9 checks are required:

`engine` `doctor` `gpu` `ffmpeg` `vcrt` `output` `weights`

Every failing row carries a yellow hint that states the next action. Do not skip this: if `vcrt` fails, startup will show `DLL not found` and nothing else, which does not point at a missing runtime.

### 2. Install the engine

In step ① → "Engine binary":

- Already have tela → put the pack root (the directory containing `bin\tela.exe`, e.g. `D:\ComfyUI\tela-work\pack`) in "Engine directory"
- Do not → type an empty directory, pick `cu134` / `cu128`, press **Download and install**. The path is written back automatically

**Check version** queries the latest upstream release and its asset sizes.

### 3. Get the weights

Step ① → "Weights & modules":

| Field | What to put |
|---|---|
| Weight root | Download target; subdirectories `diffusion_models/text_encoders/vae/loras` are created as needed |
| Reuse ComfyUI models | Optional second lookup root; existing files show up as present |

The manifest has 12 entries, shown in two places without repeating each other:

| Where | What it lists |
|---|---|
| Step ① "Weights & modules" | **Required only**: `base` (VAE / text encoder) plus any one `dit` checkpoint — the minimum that can boot |
| The **Weights** tab | **The full 12**: required items plus optional extras (speed LoRAs, the INT8 reference checkpoint, the FP16 VAE) |

Under the step ① table it says the rest lives in the Weights tab. **Download missing** queues them serially with resume, falling back to `hf-mirror.com` when `huggingface.co` is unreachable. Both views are the same component — step ① filters by `required` — so their wording and behaviour cannot drift apart.

Minimum viable set (~30 GB):

- `vae-video-int8` 2.62 GB · `vae-audio` 0.56 GB · `text-qwen3vl-int4` 14.73 GB
- `dit-ref2va-int4` 11.8 GB (all-reference video model, the 16 GB-card pick)

### 4. Tune the pre-start parameters, press Start

Step ② is grouped into network / weights / resources / performance / output. **Every parameter renders its description underneath**, because a wrong value here does not mean "no effect" — it means the engine refuses to load. Example: LoRA `:fold` only works with INT8/BF16 base weights while INT4 pre-quantised weights require `:branch`.

The exact command line is always on screen, so you can reproduce it in a terminal:

```bash
"D:\ComfyUI\tela-work\pack\bin\tela.exe" serve --port 8765 --quant dit=int4 --vram-budget auto --cuda-graph on
```

After **Start service**, the whole of step ② greys out and is marked "running, parameters locked". That mirrors the engine's real behaviour, it is not the panel being lazy.

### 5. Tune the post-start parameters and generate

Step ④ has 10 fields. A change applies to the very next render — no restart, no weight reload.

For stills set **Generate type** to `image` and **frames** to **1**, otherwise the image weights error out.

Fill the prompt in ⑤ and reference material in ⑥ (one absolute path per line; "Add files" copies the file into the plugin's `uploads` directory and fills in the server-side path, because the engine only accepts local paths). Press generate.

---

## Parameters at a glance

### Before start (15, a change needs a restart)

| Parameter | Flag | Notes |
|---|---|---|
| Port | `--port` | Binds `127.0.0.1` only, never exposed to the LAN |
| Checkpoint | `--checkpoint` | Options come from a live engine scan, not a hard-coded list |
| DiT quantisation | `--quant dit=` | `int4` (11.8 GB) / `int8` (19.5 GB, better) / `w4a8` / `nvfp4*` (Blackwell only) |
| Video VAE decode quant | `--quant vae-video-dec=` | `int8` saves VRAM and is near-lossless; drop to empty if banding appears |
| Text encoder quant | `--quant text=` | `auto` picks by GPU (non-Blackwell → `w4a8`) |
| LoRA list | `--lora` | `file[:strength[:fold\|branch\|ref]]`, one per line |
| VRAM budget | `--vram-budget` | `auto` / `3gb`–`16gb`; the excess streams to RAM |
| VRAM hard limit | `--gpu-limit` | **Percentage** `10`–`100` (optionally suffixed `%`); `off`/`auto` mean 100. Not MiB — `8000` is rejected. The stricter of the two wins |
| Spark sparse attention | `--spark` | `on`/`off`. Faster on long sequences (real cap is 4.19M rows; the README's 197k is stale) |
| Step cache | `--step-cache` | **Six-value enum**: `off` / `reuse` / `tea` / `taylor` / `reuse+tea` / `reuse+taylor`. Not a toggle — `on` makes `tela serve` exit immediately |
| Reference cache | `--ref-cache` | `off` / `on` (=`dna`) / `auto`; the engine also accepts step lists like `dna:0,3` |
| CUDA Graph | `--cuda-graph` | `off` / `on` / `auto`. First render slower (capture), then consistently faster |
| Output CRF | `--crf` | H.264 quality, 16 default, lower is better |
| Pixel format | `--pix-fmt` | `yuv420p` most compatible / `yuv444p` keeps chroma detail |
| API key | `--api-key` | Adds Bearer auth to `/v1/*`; unnecessary on loopback |

### After start (10, effective on the next render)

| Parameter | JSON field | Notes |
|---|---|---|
| Mode | — | `video` → async MP4 / `image` → sync PNG |
| Size | `size` | Prefer presets; free sizes are padded/cropped and may distort edges |
| Frames | `frames` | 73 ≈ 3 s; must be 1 for stills |
| Seed | `seed` | `-1`/`0` random each time; a fixed number reproduces |
| Steps | `steps` | `0` = whatever the weights/LoRA carry; 4-step LoRA → 4, 6-step → 6 |
| CFG | `cfg` | `0` = default; distilled models must use `1.0` |
| Audio | `audio` | `generate` synthesises / `forced` keeps the reference track / `none` silences |
| CRF override | `crf` | `0` = server default, this request only |
| Pixel format override | `pix_fmt` | Empty = inherit the pre-start value |
| Negative prompt | `prompt_neg` | Largely inert under CFG=1.0 distilled models |

---

## Standalone web build (works without DSH)

The whole panel also ships as a DSH-free build under `standalone/`. **That folder is self-contained** — on a
machine with no DSH, copying just this one folder is enough:

```
standalone/
  start.bat      double-click entry: finds node, serves the page, opens the browser
  server.mjs     mounts the same route table onto a bare node:http server
  index.html     page shell
  app.js         all front-end logic (zero dependencies, no build step)
  app.css        its own palette, no DSH theme variables
  icon.svg       page icon
  lib/           copies of the backend modules (schema / routes / store / runtime / probe / download / server)
  runtime/       optional: drop a portable node.exe here to run without Node installed
  data/          created on first start: settings, job history, outputs, upload cache
```

**To use it**: double-click `standalone\start.bat`. The browser opens `http://127.0.0.1:8770/`.
That console window *is* the workbench — closing it shuts the workbench down (the engine is stopped first).

Or run it by hand for more control:

```
node standalone/server.mjs                 # port 8770, opens the browser
node standalone/server.mjs --port 8771     # different port
node standalone/server.mjs --no-open       # do not open a browser
node standalone/server.mjs --host 0.0.0.0  # expose to the LAN (loopback by default)
node standalone/server.mjs --data-dir D:\tela-data
```

**Relation to the plugin build**: identical layout, sections, parameters and description text, because both
read the same backend code (`standalone/lib/` is a copy of the plugin's `lib/`, updated together with it):

- parameter catalogue → `lib/schema.js` (one schema drives both UIs, nothing is duplicated)
- routes → `lib/routes.js` (`server.mjs` only mounts `mountTelaRoutes()` onto plain HTTP)
- settings, jobs, engine process → `lib/store.js` / `lib/runtime.js`
- page and API are same-origin, so no same-origin check is relaxed; a write with a mismatched `Origin` still 403s

**Where its data goes**: the standalone build writes to `data\` inside its own folder and does **not** touch
the DSH plugin's settings — so a folder you copied elsewhere can never fight with the plugin on this machine.
Pass `--data-dir` to both if you do want them shared.

**Requirement**: a node runtime. `start.bat` tries `runtime\node.exe` (portable, travels with the folder)
first, then PATH, then the node bundled with DSH. If the first two are absent, drop any Node.js 18+ `node.exe`
into `runtime\`. No Python, no npm packages, no build.

---

## Agent tools (no browser needed)

Every panel action is also a `tela_*` tool:

```
tela_env                 the 9 environment checks (call this first)
tela_models              what the engine actually resolves + VRAM plan
tela_start / tela_stop   process lifecycle
tela_status              running?, pid, uptime, health, log tail
tela_generate            video/image; video waits, saves, returns the absolute path
tela_jobs                recent jobs
tela_free_vram           unload resident VRAM (POST /free)
tela_install_engine      download the release zip and unpack it
tela_engine_release      latest version and assets
tela_download_weights    download weights (ids from tela_env's weight list)
tela_transfers           live download progress
tela_params              parameter catalogue (launch / render / all)
tela_set_params          change settings (returns restartRequired)
```

Typical chain:

```
tela_env → tela_download_weights(ids=[...]) → tela_transfers → tela_start → tela_generate
```

---

## Where data lives

| Content | Location |
|---|---|
| Settings | `<DSH_HOME>\data\dsh-tela-minimaxh3-ctrl\settings.json` |
| Job history | same directory, `jobs.json` (last 200) |
| Engine log | same directory, `serve.log` |
| Rendered output | same directory, `outputs\` (configurable in step ①) |
| Uploaded references | same directory, `uploads\` |
| Engine binary | your `engineDir` (suggested: `D:\ComfyUI\tela-work\pack`) |
| Weights | your `modelsDir`, plus the optional ComfyUI model root |

`DSH_HOME` falls back to `%USERPROFILE%\.dsh` when unset. The standalone build (`standalone/server.mjs`) shares this directory with the plugin by default; use `--data-dir` to point it elsewhere.

---

## What it deliberately does not do

- **It does not change engine behaviour.** No patching `tela.exe`, no second-guessing quantisation, no rewriting the HTTP contract.
- **No two-stage latent upscaling.** tela has no such path (only pixel-space `--upscaler relayvsr|seedvr2`), and the panel will not pretend otherwise.
- **No Qwen-Image.** The engine registry only knows `h3` / `seedvr2` / `relayvsr`.
- **No parallel downloads.** Several concurrent 20 GB streams only shred the link.
- **The API key never goes back to the browser.** Only `••••••` is returned.

---

## Tests

```bash
node tests/smoke.mjs     # 38 checks: catalogue / argv / body / settings merge / standalone imports / tool output contract
node tests/layout.mjs    # six-block order + element tree
npm run test:all         # both
```

None of them need DSH, the engine, or a GPU.

---

## Licence and credits

MIT (see [LICENSE](LICENSE)).

- Engine: [`sfumato-ai/tela`](https://github.com/sfumato-ai/tela) is **BUSL-1.1, not MIT** — read its Additional Use Grant before commercial use. This plugin does not bundle the engine binary; it downloads and invokes it.
- Weights: each belongs to its own repository (`Comfy-Org/MiniMax-H3`, `sfumato-ai/MiniMax-H3-INT4`, `ostris/ostris_h3_image_vae`, …). This plugin only downloads from the manifest, it does not redistribute.
- MiniMax-H3: a MiniMax model.

Engineering details (why the split, where each module lives, the pitfalls) are in [docs/DETAIL.md](docs/DETAIL.md).
