# TELA 工作台 · 技术说明

一个 DSH 插件，把 [`sfumato-ai/tela`](https://github.com/sfumato-ai/tela)（MiniMax-H3 的 C++/CUDA 推理引擎）包成「能点、能调、能体检」的一页面板，同时把同一批动作暴露成 14 个 `tela_*` 模型工具。

本文讲**为什么这么切**、**每一块在哪**、**踩过的坑**。只想用的话看 [README](../README.md)。

---

## 1. 这个插件解决的真实问题

tela 是**单二进制、无 workflow 层**的引擎：一个 `tela serve` 进程，参数全在命令行，请求全走 HTTP。它没有 ComfyUI 那样的节点图，也没有图形界面。对「想跑一条视频」的人来说，中间缺的东西正是这个插件补的三块：

| 缺的东西 | 现实后果 | 插件里的位置 |
|---|---|---|
| 不知道参数哪些是「启动时定死」哪些是「每次能改」 | 改完分辨率去重启进程，或者反过来改了量化以为立刻生效 | **启动按钮把参数劈成两半**（本文第 3 节） |
| 不知道本机能不能跑（GPU 算力 / 驱动 / VC++ / ffmpeg / 权重） | 启动失败只看到一句 DLL not found，或者权重加载到一半 OOM | ① 运行环境与依赖（第 4 节） |
| 20 GB 的权重只能手抄 huggingface 命令 | 断一次重头下 | 权重卡 + 断点续传 + 镜像回退（第 5 节） |

一句话：**tela 是引擎，这个插件是仪表盘**。它不替代引擎、不改引擎行为，只把「引擎本来就要的那些输入」摆到该摆的位置。

---

## 2. 两半结构

```
index.js        212 行  Host 半：进程、路由、工具
client.js      1299 行  Client 半：面板（React，无第三方依赖）
lib/
  schema.js     317    参数与权重清单 —— 唯一事实来源
  store.js      237    设置持久化（settings.json / jobs.json）
  server.js     236    tela serve 生命周期 + 带鉴权的 HTTP 客户端
  probe.js      318    环境体检：9 项检查 + doctor --json 解析
  routes.js     467    /tela/api/* 共 23 条路由
  tools.js      386    14 个 tela_* 工具
  download.js   264    引擎包与权重的断点续传下载
```

### 2.1 为什么参数清单是「唯一事实来源」

`lib/schema.js` 里的 `LAUNCH_PARAMS` / `RENDER_PARAMS` 同时被三个消费者读：

- 面板渲染控件（`client.js` 的 `Field`，通过 `GET /tela/api/meta` 拿到）
- 模型工具（`tela_params` 原样返回，`tela_set_params` 按 key 收）
- 启动时拼 argv（`launchArgs()`）、请求时拼 body（`videoBody()` / `imageBody()`）

如果面板和工具各写一份，**同一个 flag 会被拼成两种写法**，而且只有在真机上才暴露。所以清单只写一份，`tests/smoke.mjs` 里断言「每个 launch spec 必有 `flag`、每个 render spec 必有 `field`、key 不重复、描述文字 > 20 字」。

### 2.2 Host 半的挂载顺序陷阱

`apply()` 里没有用 `ctx.get('webServer')` 直接取，而是 `ctx.inject(['webServer'], ...)`：

```js
ctx.inject(['webServer'], (webCtx) => {
  webCtx.effect(() => {
    const dispose = mountTelaRoutes(webCtx, rt);
    return () => { try { dispose?.(); } catch { /* ignore */ } };
  }, `${PLUGIN_ID}: routes`);
});
```

原因：loader 各条目是**并发落位**的，`apply` 执行时 `webServer` 可能还没激活，一次性 `ctx.get()` 会静默返回 `undefined`，路由就永远挂不上——而且不报错。Headless 宿主不会激活这个 fiber，正好只剩工具可用，这是想要的行为。

同理 Client 半的 slot 注册用 `ctx.slots.inject('main', () => ctx.slots.register(...))` 而不是直接 `register()`：`main` 与 `sidebar.panellist` 由 layout 持有者在之后才声明，裸 `register()` 会被静默丢弃（`client.js:1275-1287` 的注释记的就是这个）。

### 2.3 插件卸载时必须杀进程

```js
ctx.effect(() => () => { rt.server.stop().catch(() => undefined); }, `${PLUGIN_ID}: engine cleanup`);
```

不杀的话，`tela serve` 会带着 12–20 GB 权重常驻显存；下次启动会跟它抢卡，报错还看不出是「上一个实例没退」。`stop()` 走 `taskkill /pid <pid> /T /F`：`tela serve` 自己不再 spawn 别的进程，但 Windows 上被杀父进程可能留下孤儿 `ffmpeg`，`/T` 把整棵树带走。

---

## 3. 核心设计：启动按钮劈开参数

这是这个插件**唯一必须理解的设计**，也是面板布局的全部理由。

### 3.1 两类参数的本质差别

| | 启动前（`LAUNCH_PARAMS`，15 项） | 启动后（`RENDER_PARAMS`，10 项） |
|---|---|---|
| 去哪了 | `tela serve` 的命令行 argv | `POST /v1/videos`、`/v1/images/*` 的 JSON body |
| 什么时候定 | 进程起来那一刻 | 每次请求 |
| 改了怎么办 | **必须重启**（面板会灰掉控件并提示） | 下一次生成立刻生效，不重载权重 |
| 典型项 | `--port` `--checkpoint` `--quant dit=` `--vram-budget` `--cuda-graph` `--spark` | `size` `frames` `seed` `steps` `cfg` `audio` `prompt_neg` |
| 为什么这样 | 决定权重怎么量化、显存怎么驻留、CUDA graph 怎么捕获 | 决定这一次生成什么 |

用户原话是「一部分是启动前才能调整，启动后写死的，一部分是启动以后可调的（如 COMFYUI 节点）」。所以界面上**不是两个页签，是同一条竖线上被一个按钮隔开**——隔开本身就是说明。

### 3.2 六段式布局（用户定的，测试锁死）

`Panel` 在 `tab === 'render'` 时按顺序渲染（`client.js:1110-1179`）：

| 序 | 组件 | 内容 |
|---|---|---|
| ① | `StepEnvironment` | 体检表 + 引擎目录/安装 + 权重根目录 + 复用 ComfyUI 模型 + **必需项**权重表（`requiredOnly`）+ 传输进度 |
| ② | `LaunchSection` | 启动前参数，按 `LAUNCH_GROUPS = ['网络','权重','资源','性能','输出']` 分组 |
| ③ | `StartBar` | **分隔条**：状态徽章、`baseUrl · pid`、运行时长、端口输入、启动/停止按钮 |
| ④ | `RenderSection` | 启动后参数 |
| ⑤ | 提示词卡 | textarea（4 行） |
| ⑥ | 参考素材卡 | 添加文件按钮 + 路径 textarea + 生成按钮 + 输出目录 |

顺序由 `tests/layout.mjs` 断言，**改布局会直接测试失败**：

```
OK order: StepEnvironment > LaunchSection > StartBar > RenderSection > prompt > refs
tree nodes: 40
```

这个测试用 React 替身（`createElement`/`useState`/`useEffect`/`useCallback`/`useMemo`/`useRef`/`Fragment`）+ 假 `window.__ModuleLoader__` 捕获工厂，`new Function('window', src)` 真跑一遍 `client.js`，再拿 `main` slot 的 render 结果遍历元素树。**不需要浏览器、不需要 DSH**。

### 3.3 每个控件必须带描述文字

用户要求「记得写清描述文字」。落到实现：`Field` 组件在控件下方无条件渲染 `spec.desc`（`client.js:335`），并且 `smoke.mjs` 断言 `desc.length > 20`——短到说不出东西的描述算测试失败。

为什么这条值得写进测试：这些参数是引擎 flag，**填错的后果不是「没效果」而是「拒绝加载」**。例如：

- LoRA 的 `:fold` 只能配 INT8/BF16 底模，INT4 预量化权重只能用 `:branch`，否则启动直接报错；
- 出图时 `frames` 必须为 1，否则图像权重报错；
- `cfg > 1.0` 时不能开窗口化、不能配 `--dwd-adapter`，否则 tela 拒绝运行。

只给 label 等于挖坑，所以描述不是装饰，是**防错装置**。

### 3.4 启动后锁灰，而不是让用户白改

```js
// Launch flags are frozen while serving; the panel greys them out rather
// than letting the user type into a control that cannot take effect.
function runningAndLocked(_spec, running) { return Boolean(running); }
```

服务在跑时，②段的全部控件 `disabled`，标题旁加「已启动，以下参数已锁定」。API 层也拦：`POST /tela/api/settings` 若 `patch.launch` 存在且服务在跑，返回 `restartRequired: true` + `note: '启动参数已改，需要重启服务后生效。'`，**不会静默保留旧权重在服务**。

### 3.5 参数一定要能看见「到底启动了什么」

`GET /tela/api/tela/command` 返回 `previewCommand()` 的完整 argv，面板常驻显示。理由写在 `client.js` 的注释里：验证一个 flag 假设不该需要调试器。用户可以直接把这一行抄到终端复现，报障时也不必猜。

---

## 4. ① 运行环境与依赖：9 项体检

`probe.js` 的 `probeEnvironment()` 返回 `{ok, checks, weights, doctor, probedAt}`，每项检查固定形状 `{id, title, ok, detail, hint, required}`——`hint` 只在失败时有值，面板直接渲染成黄色小字，不给含糊措辞。

| id | required | 查什么 | 失败时怎么办（hint 原文要点） |
|---|---|---|---|
| `engine` | ✓ | `<engineDir>\bin\tela.exe` 在不在 | 点「下载引擎」或手动指定目录 |
| `doctor` | ✓ | 跑 `tela doctor --json`，读 ABI/CUDA | 展开原始输出看报错 |
| `gpu` | ✓ | `doctor.report.gpu`：名字、`sm_` 计算能力、驱动版本、空闲/总显存 | **只支持 sm_86 / 89 / 120 / 121**，其他卡直接说不支持 |
| `ffmpeg` | ✓ | `doctor.report.media.ffmpeg` 与 `ffprobe` | 引擎包自带 `bin\ffmpeg\`，检查该目录是否完整 |
| `ffmpeg-bundled` | ✗ | 随包 `bin\ffmpeg\ffmpeg.exe` | 系统 ffmpeg 可用则无妨 |
| `vcrt` | ✓ | `System32` 下 `vcruntime140.dll` / `vcruntime140_1.dll` / `msvcp140.dll`，**≥2 个算通过** | 装 VC++ 2015-2022 x64 运行库 |
| `python` | ✗ | `python -c "import sys;print(sys.version.split()[0])"` | 只影响下载器快慢，不影响能用 |
| `output` | ✓ | 输出目录 `access(W_OK)` | 换可写目录或清空用默认 |
| `weights` | ✓ | 按 `REQUIRED_ROLES = {base, dit}` 过滤后的必需权重是否齐全 | 到权重清单勾选缺的下载 |

### 4.1 为什么 `doctor --json` 是主力而不是自己扫盘

引擎**自己**知道它怎么解析模型根（包括 `COMFYUI_MODELS` 那个回退根），`doctor.report.models` 里有 `checkpoints` / `text_encoders` / `vaes` / `loras` / `missing_components` / `roots`，还带显存 `plan`。自己扫目录只能得到文件名，得不到「这个 safetensors 是什么家族、什么量化格式、能不能当 checkpoint」。所以**checkpoint 下拉框的选项来自 doctor 的实时结果，不写死在清单里**（`schema.js` 里 `checkpoint` 的 `options: []` 是设计，不是遗漏；`client.js` 用 `GET /tela/api/models` 填）。

体检时的环境变量（`probe.js` 的 `runDoctor`）：

```js
env.TELA_MODELS      = modelsDir
env.COMFYUI_MODELS   = comfyuiModelsDir
env.TELA_CACHE       = cacheDir
env.TELA_ROOT        = engineDir
env.PATH             = `<engineDir>\bin\ffmpeg;<engineDir>\bin;` + 原 PATH
```

超时 `DOCTOR_TIMEOUT_MS = 60_000`。`extractJson()` 从可能带横幅的 stdout 里取最外层 JSON，不假设输出干净。

### 4.2 三个目录分开填

面板在①段给了三个独立输入框，**不是**为了好看：

| 字段 | 环境变量 | 作用 |
|---|---|---|
| 引擎目录 `engineDir` | `TELA_ROOT` | 含 `bin\tela.exe` 的包根 |
| 权重根目录 `modelsDir` | `TELA_MODELS` | 下载目标，按 `diffusion_models/text_encoders/vae/loras` 分子目录 |
| 复用 ComfyUI 模型 `comfyuiModelsDir` | `COMFYUI_MODELS` | **第二个查找根**：ComfyUI 里已有的同一批权重不必再下一遍 |

第三个是本插件的实用主义决策：用户机器上通常已经有 ComfyUI 整合包，`minimax_h3_video_vae_int8_convrot.safetensors` 这类文件是同一份字节。填上就能「就位」，省 20+ GB 流量。

`store.js` 还提供 `guessEngineCandidates()` / `guessModelRoots()` 供 `GET /paths/detect` 用：扫 `D:\ComfyUI` 下一层找 `bin\tela.exe`，扫 `diffusion_models` 与 `models\diffusion_models` 两种布局（ComfyUI 整合包常见两种都有）。

---

## 5. 引擎与权重的下载

### 5.1 断点续传的实现要点

`downloadFile()`（`download.js:75`）写 `<target>.part`，下次启动读它的 size 发 `Range: bytes=N-`。三个必须处理的边界：

1. **服务端忽略 Range** 回 200 全量 → `append = res.status === 206`，不是 206 就 `unlink(.part)` 从头来，绝不在旧字节后面接新字节；
2. **总长度来源不唯一** → 优先 `content-range` 的 `/N`，没有才用 `content-length`（且要加回已续的 `startAt`）；
3. **不完整不能改名** → `received < total` 抛错并**保留 `.part`**，只有字节数对上才 `rename()` 到正式名。这条是核心：宁可留一个能续的半截，也不要留一个看起来正常的坏文件。

### 5.2 权重清单 12 项，按 role 分必需性

`WEIGHT_ITEMS` 每项带 `id / repo / path / dir / sizeGb / role / label / note`，`role` 取值见 `WEIGHT_ROLES`：

| role | 含义 | 是否必需 |
|---|---|---|
| `base` | 基础组件（VAE / 文本编码器） | ✓ 缺了跑不起来 |
| `dit` | 主权重（DiT checkpoint） | ✓ 至少装一个 |
| `image` | 出图专用 VAE | ✗ |
| `lora` | 加速 / 效果增强 LoRA | ✗ 按需 |
| `optional` | 可选增强 | ✗ |
| `oracle` | 高精度参考版（21 GB INT8） | ✗ 显存富裕再装 |

**坑（已修）**：`dit-*` 系列落在 `diffusion_models/` 目录下，如果按「目录名是否等于 `vae`/`text_encoders`/`diffusion_models`」来判断必需性，会把 LoRA 也当成必需。正确做法是按 `REQUIRED_ROLES` 过滤 role，`tests/smoke.mjs` 里对这条单独断言并写明了理由。

**同一个清单，两处展示（已修）**：`WeightTable` 走一个 `requiredOnly` 开关——工作台 ① 段传 `requiredOnly: true`（只列 `base` + `dit`，「缺了跑不起来」的最小集），「权重」栏不传（完整 12 项给装 LoRA / oracle 的人）。这两处曾经各渲染一张全清单，同一页出现两张一模一样的表；现在 ① 段表下还有一句「其余权重见「权重」栏」。`tests/layout.mjs` 断言 ① 段的表必须 `requiredOnly === true`、可选增强不得漏进 ① 段、且 ① 段必须渲染 `weightsMoreHint`。

### 5.3 镜像回退

`HF_HOSTS = ['https://huggingface.co', 'https://hf-mirror.com']`，逐个试，全失败才抛。每个 host 的 `.part` 可以续（同一份字节）。传输进度统一进 `Transfers`（内存 Map），面板只轮询 `GET /transfers` 一个接口，结束 10 分钟后自动清理。

**串行不并行**：`rt.enqueue()` 是单条 Promise 链。并行拉若干条 20 GB 流只会把带宽撕碎，`routes.js:199` 的注释写明「parallel 20 GB streams just thrash the link」。

---

## 6. 引擎进程与生成

### 6.1 启动

```js
const args = ['serve', ...launchArgs(cfg.launch ?? {})];
```

`launchArgs()` 的「留空则省略」分支是关键：`push()` 遇到 `''` / `undefined` / `null` 就不 push，`pushBool()` 只认 `'on'` / `'off'`。所以「不指定」和「指定为空字符串」在 argv 上完全等价——这是最容易在 UI 上破而看不出来的地方，`smoke.mjs` 对 `launchArgs` 做了精确 argv 断言。

启动后 `waitForHealth(180_000)`：每 1.5 s 打一次 `/health`。**3 分钟预算**是因为首次启动要把 12–20 GB 权重读进显存（INT4 约 1.4 s，INT8 更久，还要捕获 CUDA graph）。提前退出会带上具体 code 和提示（端口被占 / checkpoint 文件名不存在 / LoRA 与量化格式不匹配）。

日志：stdout+stderr 都进 `serve.log` 文件，内存里留最近 400 行给面板。

### 6.2 生成：视频异步、图片同步

这是引擎行为，不是选择：

| | 视频 | 图片 |
|---|---|---|
| 提交 | `POST /v1/videos` → 拿 `id`/`task_id` | `POST /v1/images/generations` |
| 等待 | 轮询 `GET /v1/videos/<id>`，2 s 一次，读到 `progress` | 同步返回 `b64_json` |
| 落盘 | `GET /v1/videos/<id>/content` 取字节写 MP4 | base64 解码写 PNG |
| 超时 | `max(20 min, frames × 1 min)` | 30 min |

轮询预算按帧数线性放大（`index.js:103`）：500 帧 1080p 的窗口化渲染真的可能要一小时，写死 20 分钟会误判。

落盘文件名 `<时间戳>-<提示词slug>-<jobid>.mp4`，slug 把 `\/:*?"<>|` 和空白换成 `_` 再截 24 字符——Windows 文件名不能带这些字符，直接用提示词会写盘失败。

**兜底分支**：某些构建版本没有 `/content` 端点，改从 `GET /v1/videos/<id>` 的 `output.url` 取远端地址，返回 `{remote: true}`。图片同理（`b64_json` 或 `url` 二者其一）。

### 6.3 任务记录

`jobs.json` 保留最近 200 条，`GET /jobs` 返回 50 条，`tela_jobs` 可指定 1–200。写入用 `.tmp` + `rename` 原子替换，且**历史写失败不抛**（`store.js:163` 的注释：history is best-effort）——历史丢了不该让一次成功的渲染报错。

---

## 7. HTTP 面：23 条路由

前缀 `/tela/api`（`routes.js` 的 `const API = '/tela/api'`）。

| 分组 | 路由 | 方法 |
|---|---|---|
| 元数据 | `/meta` `/state` | GET |
| 设置 | `/settings` | POST |
| 路径探测 | `/paths/detect` | GET |
| 环境 | `/env` `/models` `/weights` | GET |
| 下载 | `/weights/download` `/engine/release` `/engine/install` `/transfers` | 混合 |
| 进程 | `/tela/start` `/tela/stop` `/tela/free` `/tela/command` | 混合 |
| 进程状态 | `/tela/status` | GET |
| 生成 | `/generate` `/jobs` | POST / GET |
| 素材 | `/upload` `/media` | POST / GET |
| 输出 | `/outputs` `/outputs/delete` `/open-output-dir` | 混合 |

### 7.1 三条安全约束

1. **同源检查**：所有写操作先过 `sameOrigin(request)`。没有 `Origin` 头（curl、同机脚本）放行；有就必须与 `Host` 一致。这些路由会起进程、写 20 GB 文件，不能靠「反正是本地」蒙混。
2. **`/media` 只读输出目录**：`path` 来自浏览器，`resolve()` 后必须落在 `outputDir` 内（`target === root || target.startsWith(root + sep)`），否则 403。不然任意文件读就是送给任何 XSS 的礼物。
3. **`/outputs/delete` 只能删输出目录内的文件**：同样的前缀判断，且用 `startsWith(root + sep)` 而不是 `startsWith(root)`——后者会让 `D:\out-evil` 通过 `D:\out` 的检查。

`/media` 还实现了 **Range**：没有它 HTML5 `<video>` 无法拖动进度条。416 也按规范返回 `content-range: bytes */<size>`。

### 7.2 API Key 不回传浏览器

`redact()`（`routes.js:461`）把 `launch.apiKey` 换成 `••••••` 再返回。面板不需要真值（它只判断有没有填），但服务端自己请求时用 `server.apiKey()` 读原始值加 `Authorization: Bearer`。

---

## 8. 14 个模型工具

命名统一 `tela_*`，与面板用语对齐（env / start / generate / status / weights），方便对话时成对引用。

| 工具 | 作用 | 关键参数 |
|---|---|---|
| `tela_env` | 9 项体检，返回 `{id,title,ok,detail,hint}` | — |
| `tela_models` | 引擎实际能解析到的模型 + 显存 plan | — |
| `tela_start` | 起 `tela serve` | 15 项启动参数的子集 |
| `tela_stop` | 停服务、释放显存 | — |
| `tela_status` | 是否在跑、PID、时长、health、日志尾 | `logLines` |
| `tela_free_vram` | `POST /free` 卸载常驻显存 | — |
| `tela_generate` | 出视频/图片（视频等到完成并落盘） | `prompt`（必填）、`refs`、`render`、`wait` |
| `tela_jobs` | 最近任务 | `limit` |
| `tela_install_engine` | 下 release zip 解压 | `destDir`（必填）、`variant` |
| `tela_engine_release` | 查最新版本与资产 | — |
| `tela_download_weights` | 下权重（续传 + 镜像） | `ids`（必填）、`modelsDir` |
| `tela_transfers` | 下载实时进度 | — |
| `tela_params` | 列参数定义（launch / render / all） | `section` |
| `tela_set_params` | 改设置 | `launch` / `render` / 三个目录 |

### 8.1 工具与面板共享状态

两者操作**同一个** `Store` 实例（`Runtime` 持有），所以工具改的 launch 参数面板刷新就能看到，反之亦然。`tela_set_params` 会返回 `restartRequired: running && patch.launch !== undefined`——把「这个改动要不要重启」的判断放在服务端，不让模型猜。

`tela_start` 允许带参数覆盖：先 `store.patch({launch: {...}})` 再启动，这样「临时换一次 checkpoint 试试」不需要两次调用。

---

## 9. 踩过的坑

### 9.1 `quantDit` 默认值不在自己的 options 里

`quantDit` 的 `def` 是 `'int4'`，但 `options` 一开始是 `['', 'bf16', 'int8', 'w4a4', 'w4a8', 'nvfp4', 'nvfp4a8']`——**没有 `int4`**。面板的 `Field` 有「值不在选项里就显示成 `（清单里没有）`」的保护，于是下拉框会多出一个假选项。已把 `'int4'` 补进 options。

这个保护本身要保留（checkpoint 被删掉后旧值还应该看得见），但清单必须自洽——`smoke.mjs` 现在断言「select 类的默认值必须在 options 里」。

### 9.2 描述文字太短

`RENDER_PARAMS` 的 `pixFmt` 最初只写「空=用服务端默认。单次覆盖。」（12 字），不满足「写清描述文字」。改写成解释 `yuv420p`/`yuv444p` 的兼容性差异 + 「留空=沿用启动前参数」。测试门槛（>20 字）就是为这类退化设的。

### 9.3 用 pwsh 的 `Get-Content` 判断中文文件内容会误判

终端里中文常显示成 `??`，于是会误以为 `edit` 工具匹配不到是文件编码问题。实际读写都正常，**用 `read` 工具取准确文本**再编辑，别拿 `Get-Content` 的乱码输出当依据。

### 9.4 别在需要 GPU 时跑 `tela serve --help`

`--help` 会真的抢先加载模型占卡。查 help 之前先确认没有其它任务在等显存。

### 9.5 引擎文档滞后于代码

上游 README 写 Spark 行数上限 `197,632`，但 `native/src/kernels/attn/phases.h` 里 `k_spark_max_tiles = 65535` → 实际上限 4,194,240 行（commit `577074c` 抬高了但 README 没跟上）。面板里 `spark` 的描述按**代码事实**写，不照抄 README。

### 9.6 DSH 0.3.0 改了工具 `output` 契约，14 个工具会静默消失

0.2.x 里工具的 `output` 就是一份裸 JSON Schema：

```js
const OUTPUT = { type: 'object', properties: { ok: { type: 'boolean' } } };
```

0.3.0 起必须是 `{ schema, render, presentationMeta? }`。裸 Schema 会在 `tools.register()` 里抛
`tool "tela_env" must declare output { schema, render, presentationMeta? }`，而 `mountTelaTools` 的 `reg()` 是
`try { ... } catch (error) { console.warn(...) }`——**抛错被自己吞掉，控制台只有一行 warn，面板和 `tela_*` 工具全都不见了**。
症状极具误导性：`node tests/smoke.mjs` 全绿（它只 import 模块、不注册工具），面板照常渲染，只有「模型突然用不了 tela 工具」。

改法：

```js
const OUTPUT_SCHEMA = { type: 'object', properties: { ok: {...}, error: {...} }, additionalProperties: true };
function renderResult(_args, value) {
  return [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }];
}
const OUTPUT = { schema: OUTPUT_SCHEMA, render: renderResult };
```

**教训（比改法更重要）**：真正的坑不是 API 变了，是「注册失败被 catch 吞了，测试却照样绿」。所以
`smoke.mjs` 加了一条断言：用假 ctx 跑一遍 `mountTelaTools`，收集所有 `register()` 的 def，逐个检查
`output.schema` 是对象、`output.render` 是函数、总数等于 14。这条断言在旧写法上必然失败（已实测验证过它确实会红），
这才算把回归钉住了。

---

## 10. 测试

三层，全部不需要 DSH、不需要引擎、不需要 GPU：

```bash
node tests/smoke.mjs     # 37 项：参数清单 / argv / body / 设置合并 / 模块独立 import / 身份声明 / 工具输出契约
node tests/layout.mjs    # 六段式顺序 + 元素树
npm run test:all         # 两者串跑
```

`smoke.mjs` 覆盖的是「错了也不会报错」的层：

- 每个 spec 有 `key`/`label`/`desc`（>20 字），`key` 唯一，launch 必带 `flag`、render 必带 `field`，select 默认值在 options 内；
- `launchArgs` / `videoBody` / `imageBody` 产出**精确**的 argv 与 JSON，含「留空则省略」分支；
- `mergeSettings`：顶层替换 + `launch`/`render` 一层深合并（部分 patch 不能把同组的兄弟字段抹掉）；
- 7 个 lib 模块能独立 import（防止误引入只有 DSH 才有的模块）；
- `index.js` 的身份声明；`client.js` 只 `require('react')` 且通过 `__ModuleLoader__` 注册。

`layout.mjs` 覆盖的是「顺序错了但看起来正常」的层——用户明确要求「两部分直接用启动按钮分隔开」，顺序是需求，不是审美，所以要锁。

---

## 11. 明确不做的事

- **不改引擎行为**。不 patch `tela.exe`，不替它做量化决策，不重写它的 HTTP 契约。
- **不做两段式潜空间放大**。tela 全仓没有这个能力（只有像素空间 `--upscaler relayvsr|seedvr2`），面板不会假装有。
- **不做 Qwen-Image**。引擎 registry 只有 `h3` / `seedvr2` / `relayvsr`，没有就是没有。
- **不并行下载**。见 5.3。
- **不把 API Key 回传前端**。见 7.2。
- **不在 UI 上写「可能/大概」**。测不到就说测不到，`hint` 里给可执行的下一步。
