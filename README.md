# TELA 工作台（dsh-tela-minimaxh3-ctrl）

把 [`sfumato-ai/tela`](https://github.com/sfumato-ai/tela) —— MiniMax-H3 的 C++/CUDA 视频推理引擎 —— 装进 DeepSeek Harness 的一个面板里。**一个启动按钮把参数劈成两半**：按钮上方是 `tela serve` 的命令行参数（进程一起来就写死），按钮下方是每次请求随 JSON 发出去的字段（相当于 ComfyUI 节点上的控件）。

```
┌─ TELA 工作台 ───────────────────────────────────────────────┐
│ [ 工作台 ] [ 环境体检 ] [ 权重 ] [ 输出 ] [ 日志 ]           │
├─────────────────────────────────────────────────────────────┤
│ ① 运行环境与依赖   体检表 · 引擎目录/安装 · 权重根 · 权重清单 │
│                        ↓ 缺什么在这里补齐                     │
│ ② 启动前参数       端口 · 权重 · 量化 · 显存预算 · 性能 · 输出│
│ ═══════════ 启动服务 ═══ 按钮就横在这 ═══════════════════════ │
│ ④ 启动后参数       分辨率 · 帧数 · 种子 · 步数 · CFG · 音轨   │
│ ⑤ 提示词                                                     │
│ ⑥ 参考素材          参考图/视频 · 生成                       │
└─────────────────────────────────────────────────────────────┘
```

**TELA workbench** — a DeepSeek Harness plugin for the `sfumato-ai/tela` engine. Layout is built around one start button: `tela serve` CLI flags above it (frozen once the process starts), per-request JSON fields below it (the equivalent of a ComfyUI node's widgets). See [README.en.md](README.en.md) for the English version.

---

## 它解决什么问题

tela 是**单二进制、无 workflow 层**的引擎：一个 HTTP 服务，参数全在命令行，没有图形界面。而它有三个东西不会告诉用户：

| 缺的东西 | 你实际会遇到的 | 面板里 |
|---|---|---|
| 不知道哪些参数是「启动时定死」哪些是「每次能改」 | 改完分辨率去重启进程，或者反过来改了量化以为立刻生效 | 启动按钮把两组参数隔开 |
| 不知道本机能不能跑 | 启动失败只看到一句 DLL not found，或权重加载到一半 OOM | ① 段 9 项逐条体检 |
| 20 GB 权重只能手抄 huggingface 命令 | 断一次重头下 | 权重卡 + 断点续传 + 镜像回退 |

---

## 你需要什么

| 项 | 要求 |
|---|---|
| 显卡 | **sm_86 / 89 / 120 / 121**（RTX 30 / 40 / 50 系）。其他算力引擎直接不支持，面板会明说 |
| 驱动 | CUDA 13.0+ 选 `cu134` 变体；只有 12.8 就选 `cu128` |
| 显存 | INT4 权重约 11.8 GB，16 GB 卡最舒服；官方支持 `--vram-budget 3gb` 流式出片（慢） |
| 磁盘 | 引擎包 + 权重合计 **20–60 GB**（按装的 role 数量） |
| 系统 | Windows + VC++ 2015-2022 x64 运行库（`vcruntime140` / `msvcp140`） |
| 可选 | 已有 ComfyUI 整合包的话，把 `ComfyUI\models` 填进「复用 ComfyUI 模型」，同批权重不必再下一遍 |

DSH 版本：`>=0.2.2-rc.2 <0.4.0-0`（0.2 与 0.3 两条线都跑过）。Node `>=22`（插件零第三方依赖，只用 `node:` 内置模块）。

---

## 安装

```bash
dsh plugin add dsh-tela-minimaxh3-ctrl
```

开发时用 `link:`，改代码即时生效（`client.js` 刷新页面即可；`lib/*.js` 与 `index.js` 要重启桌面进程）：

```json
"dsh-tela-minimaxh3-ctrl": "link:E:/DSHWORK/DSH插件/dsh-tela-minimaxh3-ctrl"
```

装完侧栏出现「TELA 工作台」入口。

---

## 第一次用（按顺序，跳步会踩坑）

### 1. 体检

打开面板先看 ① 段，点「重新体检」。9 项里 7 项必需：

`engine` `doctor` `gpu` `ffmpeg` `vcrt` `output` `weights`

没通过的那行会带一句黄色提示，写的就是下一步该干什么。**别跳过这步**——比如 `vcrt` 挂了（找不到 `vcruntime140.dll`），启动时只会看到一句 `DLL not found`，看不出是运行库缺。

### 2. 装引擎

① 段「引擎本体」：

- 已经有 tela 安装 → 在「引擎目录」填含 `bin\tela.exe` 的包根（例如 `D:\ComfyUI\tela-work\pack`）
- 没有 → 填一个空目录，选 `cu134` / `cu128`，点「下载并安装」，装完自动写回路径

「查版本」可以看上游最新 release 和包大小。

### 3. 拿权重

① 段「权重与模块」：

| 字段 | 填什么 |
|---|---|
| 权重根目录 | 下载目标，会按 `diffusion_models/text_encoders/vae/loras` 分子目录 |
| 复用 ComfyUI 模型 | 可选，第二个查找根，ComfyUI 已有的同批权重直接「就位」 |

清单一共 12 项，但两处只显示各自该显示的部分，不重复：

| 位置 | 列什么 |
|---|---|
| ① 段「权重与模块」 | **只有必需项**：`base`（VAE / 文本编码器）+ 任意一个 `dit` 主权重。这是「能不能跑起来」的最小集合 |
| 「权重」栏 | **完整清单 12 项**：必需项 + 加速 LoRA、INT8 参考版、FP16 VAE 这些可选增强 |

① 段表下写着「其余权重见「权重」栏」。点「下载缺失项」一次排队，串行下载、断点续传、`huggingface.co` 不通自动走 `hf-mirror.com`。两处是同一张表组件，只是 ① 段按 `required` 过滤，措辞和行为不会各说一套。

最小可用集合（约 30 GB）：

- `vae-video-int8` 2.62 GB · `vae-audio` 0.56 GB · `text-qwen3vl-int4` 14.73 GB
- `dit-ref2va-int4` 11.8 GB（全参考视频主模型，16 GB 卡首选）

### 4. 调启动前参数，点启动

② 段分 5 组：网络 / 权重 / 资源 / 性能 / 输出。**每一项下面都有描述文字**，因为这个段里的参数填错不是「没效果」而是「拒绝加载」——比如 LoRA 的 `:fold` 只能配 INT8/BF16 底模，INT4 预量化权重只能用 `:branch`。

面板常驻显示「等价的命令行」，可以直接抄到终端复现：

```bash
"D:\ComfyUI\tela-work\pack\bin\tela.exe" serve --port 8765 --quant dit=int4 --vram-budget auto --cuda-graph on
```

点「启动服务」后，② 段整个灰掉并标「已启动，以下参数已锁定」——这是引擎的真实行为，不是面板偷懒。

### 5. 调启动后参数，生成

④ 段 10 项，改完下一次生成就生效，不重启、不重载权重。

出图的话记得把 `生成类型` 改成 `image`、`帧数` 改成 **1**（否则图像权重直接报错）。

⑤ 填提示词，⑥ 填参考素材（一行一个绝对路径；「添加文件」会把文件复制进插件 uploads 目录再把服务端路径填回来，因为引擎只认本机路径），点生成。

---

## 参数速查

### 启动前（15 项，改了要重启）

| 参数 | flag | 说明 |
|---|---|---|
| 服务端口 | `--port` | 只绑 `127.0.0.1`，不对局域网暴露 |
| 主权重 | `--checkpoint` | 下拉选项来自引擎实时扫描，不写死 |
| DiT 量化 | `--quant dit=` | `int4`（11.8 GB）/ `int8`（19.5 GB，质量更好）/ `w4a8` / `nvfp4*`（仅 Blackwell） |
| 视频 VAE 解码量化 | `--quant vae-video-dec=` | `int8` 省显存且几乎无损；出现色带再退回留空 |
| 文本编码器量化 | `--quant text=` | `auto` 按显卡挑（非 Blackwell → `w4a8`） |
| LoRA 列表 | `--lora` | `file[:strength[:fold\|branch\|ref]]`，一行一个 |
| 显存预算 | `--vram-budget` | `auto` / `3gb`～`16gb`，超出流式到内存 |
| 显存硬上限 | `--gpu-limit` | **百分比** `10`～`100`（可带 `%`），`off`/`auto` 等价 100。不是 MiB 数字，填 `8000` 会被引擎拒绝；与上一项取更严的 |
| Spark 稀疏注意力 | `--spark` | `on`/`off`。长序列提速（实际上限 4.19M 行，README 写的 197k 已过时） |
| 步间缓存 | `--step-cache` | **六选一枚举**：`off` / `reuse` / `tea` / `taylor` / `reuse+tea` / `reuse+taylor`。不是开关，写 `on` 会让 `tela serve` 直接退出 |
| 参考编码缓存 | `--ref-cache` | `off` / `on`（=`dna`）/ `auto`；引擎还认 `dna:0,3` 这类步号写法 |
| CUDA Graph | `--cuda-graph` | `off` / `on` / `auto`。首次慢（要捕获），之后稳定提速 |
| 输出 CRF | `--crf` | H.264 质量，16 默认，越小越好 |
| 像素格式 | `--pix-fmt` | `yuv420p` 兼容最好 / `yuv444p` 保留色度 |
| API Key | `--api-key` | 给 `/v1/*` 加 Bearer；只在本机跑一般不需要 |

### 启动后（10 项，下一次生成即生效）

| 参数 | JSON 字段 | 说明 |
|---|---|---|
| 生成类型 | — | `video` 异步出 MP4 / `image` 同步出 PNG |
| 分辨率 | `size` | 尽量选预设；自由尺寸走填充/裁切，边缘可能变形 |
| 帧数 | `frames` | 73≈3 秒；出图必须为 1 |
| 随机种子 | `seed` | `-1`/`0` 每次随机，固定数字复现 |
| 采样步数 | `steps` | `0`=用权重/LoRA 自带；4 步 LoRA 配 4，6 步配 6 |
| CFG | `cfg` | `0`=默认；蒸馏模型必须 `1.0` |
| 音频 | `audio` | `generate` 生成音轨 / `forced` 保留参考音轨 / `none` 静音 |
| CRF 覆盖 | `crf` | `0`=服务端默认，只影响这一次 |
| 像素格式覆盖 | `pix_fmt` | 留空=沿用启动前那项 |
| 反向提示词 | `prompt_neg` | CFG=1.0 的蒸馏模型下基本无效 |

---

## 独立网页版（不启动 DSH 也能用）

整个面板还有一个不依赖 DSH 的版本，在 `standalone/` 目录里。**这个目录是自包含的**——没有 DSH 的电脑上，把这一个文件夹复制过去就能用：

```
standalone/
  start.bat      双击入口（自动找 node，然后拉起服务并开浏览器）
  server.mjs     把同一份路由表挂到裸 node:http 上
  index.html     页面骨架
  app.js         全部前端逻辑（零依赖、无构建步骤）
  app.css        独立配色，不引用 DSH 的主题变量
  icon.svg       页面图标
  lib/           后端模块的副本（schema / routes / store / runtime / probe / download / server）
  runtime/       可选：放一个便携版 node.exe 进去，没有 Node 的机器也能跑
  data/          首次启动自动创建：设置、任务历史、输出、上传缓存
```

**怎么用**：双击 `standalone\start.bat`，浏览器会自己打开 `http://127.0.0.1:8770/`。
这个黑窗口就是工作台本体，关掉它等于关掉工作台（引擎会先被停掉）。

也可以手动起，参数更灵活：

```
node standalone/server.mjs                 # 默认 8770，自动开浏览器
node standalone/server.mjs --port 8771     # 换端口
node standalone/server.mjs --no-open       # 不自动开浏览器
node standalone/server.mjs --host 0.0.0.0  # 暴露到局域网（默认只绑回环）
node standalone/server.mjs --data-dir D:\tela-data
```

**它和插件版是什么关系**：页面长相、分区、参数、描述文字完全一致，因为两边读的是同一份后端代码（`standalone/lib/` 就是插件 `lib/` 的副本，随插件一起更新）：

- 参数清单 → `lib/schema.js`（同一份 schema 驱动两套界面，不重复定义）
- 接口路由 → `lib/routes.js`（`server.mjs` 只做一件事：把 `mountTelaRoutes()` 挂到裸 HTTP 上）
- 设置、任务、引擎进程 → `lib/store.js` / `lib/runtime.js`
- 页面与接口同源，因此不放宽任何一条同源校验；`Origin` 不匹配的写请求照样 403

**数据放哪**：独立版默认写在自己文件夹下的 `data\`，和 DSH 插件的设置**互不影响**（这样复制走一份不会跟本机的插件抢配置）。想共用就在两边都加 `--data-dir` 指到同一个目录。

**要什么前提**：一个 node 运行时。`start.bat` 依次找：`runtime\node.exe`（便携版，随文件夹走）→ PATH 里的 node → DSH 自带的 node。前两个都不在时，把任意一份 Node.js 18+ 的 `node.exe` 丢进 `runtime\` 即可。不需要 Python、不需要装任何 Node 包、不需要构建。

---

## 模型工具（不开浏览器也能用）

同一批动作全有 `tela_*` 工具：

```
tela_env                 9 项体检（第一次就调它）
tela_models              引擎实际能解析到的模型 + 显存规划
tela_start / tela_stop   起停服务
tela_status              跑没跑、PID、时长、health、日志尾
tela_generate            出视频/图片，视频等到落盘并返回绝对路径
tela_jobs                最近任务
tela_free_vram           卸载常驻显存（要腾卡跑别的）
tela_install_engine      下 release zip 解压
tela_engine_release      查最新版本与资产
tela_download_weights    下权重（ids 来自 tela_env 的 weights 列表）
tela_transfers           下载实时进度
tela_params              列参数定义（launch / render / all）
tela_set_params          改设置（返回 restartRequired）
```

典型链路：

```
tela_env → tela_download_weights(ids=[...]) → tela_transfers → tela_start → tela_generate
```

---

## 数据在哪

| 内容 | 位置 |
|---|---|
| 设置 | `<DSH_HOME>\data\dsh-tela-minimaxh3-ctrl\settings.json` |
| 任务历史 | 同目录 `jobs.json`（最近 200 条） |
| 引擎日志 | 同目录 `serve.log` |
| 渲染输出 | 默认同目录 `outputs\`，可在①段改 |
| 上传的参考素材 | 同目录 `uploads\` |
| 引擎本体 | 你指定的 `engineDir`（默认建议 `D:\ComfyUI\tela-work\pack`） |
| 权重 | 你指定的 `modelsDir` + 可选的 ComfyUI 模型根 |

`DSH_HOME` 未设时回落到 `%USERPROFILE%\.dsh`。网页版（`standalone/server.mjs`）与插件版默认读写同一个目录，可用 `--data-dir` 指到别处。

---

## 它明确不做的事

- **不改引擎行为**。不 patch `tela.exe`，不替你决定量化，不重写它的 HTTP 契约。
- **不做两段式潜空间放大**。tela 全仓没有这能力（只有像素空间 `--upscaler relayvsr|seedvr2`），面板不会假装有。
- **不支持 Qwen-Image**。引擎 registry 只有 `h3` / `seedvr2` / `relayvsr`。
- **不并行下载**。同时拉几条 20 GB 流只会把带宽撕碎。
- **不把 API Key 回传前端**。返回给浏览器的永远只有 `••••••`。

---

## 测试

```bash
node tests/smoke.mjs     # 37 项：参数清单 / argv / body / 设置合并 / 模块独立 import / 工具输出契约
node tests/layout.mjs    # 六段式顺序 + 元素树
npm run test:all         # 两者串跑
```

都不需要 DSH、不需要引擎、不需要 GPU。

---

## 许可与致谢

MIT（见 [LICENSE](LICENSE)）。

- 引擎：[`sfumato-ai/tela`](https://github.com/sfumato-ai/tela)（BUSL-1.1，**不是** MIT；商用前请读它的 Additional Use Grant）。本插件不打包引擎二进制，只负责下载与调用。
- 模型权重：版权归各自仓库（`Comfy-Org/MiniMax-H3`、`sfumato-ai/MiniMax-H3-INT4`、`ostris/ostris_h3_image_vae` 等），本插件只按清单下载，不重新分发。
- MiniMax-H3：MiniMax 的模型。

技术细节（为什么这么切、每个模块在哪、踩过的坑）见 [docs/DETAIL.zh.md](docs/DETAIL.zh.md)。
