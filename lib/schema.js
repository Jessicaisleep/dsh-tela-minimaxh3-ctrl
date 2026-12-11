/**
 * dsh-tela-minimaxh3-ctrl — parameter catalogue (single source of truth).
 *
 * Both doors into the engine (the panel and the agent tools) read THIS table,
 * so a flag can never be spelled one way in the UI and another in a tool call.
 * Each entry carries the description text that the panel renders under the
 * control: the user asked for 描述文字 on every parameter, not just a label.
 *
 * Two groups, split by the start button:
 *   LAUNCH_PARAMS — `tela serve` process arguments. Fixed once serving starts;
 *                   changing one requires a restart (they shape weight loading,
 *                   VRAM residency and the CUDA graphs).
 *   RENDER_PARAMS — per-request fields of `/v1/videos` and `/v1/images/*`.
 *                   These behave like a ComfyUI node's widgets: adjustable
 *                   between renders, no restart, no reload.
 */

/* ------------------------------------------------------------------ launch */

/**
 * @typedef {object} ParamSpec
 * @property {string} key      config field name
 * @property {string} label    short label (zh)
 * @property {string} desc     what it does / when to change it
 * @property {'number'|'string'|'select'|'bool'|'list'|'password'} kind
 * @property {string[]} [options]
 * @property {number} [min]
 * @property {number} [max]
 * @property {string} [step]
 * @property {*} [def]        default value
 * @property {string} [flag]   CLI flag this maps to (launch group only)
 * @property {string} [field]  JSON body field (render group only)
 * @property {string} [unit]
 * @property {string} [group]  UI sub-group inside its section
 */

/** @type {ParamSpec[]} */
export const LAUNCH_PARAMS = [
  {
    key: 'port', label: '服务端口', kind: 'number', def: 8765, min: 1, max: 65535, flag: '--port',
    group: '网络',
    desc: 'tela serve 监听的本地端口（等价 --listen 127.0.0.1:<端口>）。只绑回环地址，不对局域网暴露。端口被占用时启动会直接失败，换一个即可。',
  },
  {
    key: 'checkpoint', label: '主权重 (checkpoint)', kind: 'select', def: '', options: [], flag: '--checkpoint', free: true,
    group: '权重',
    desc: '加载哪个 DiT 权重。INT4 约 11.8 GB（显存小、加载 1.37 s），INT8 约 19.5 GB（质量更好、显存吃紧）。此处列出 tela 与 ComfyUI 两个模型根下所有可识别的 safetensors。',
  },
  {
    key: 'quantDit', label: 'DiT 量化', kind: 'select', def: '', flag: '--quant dit=',
    options: ['', 'bf16', 'int8', 'w4a4', 'w4a8', 'nvfp4', 'nvfp4a8'],
    group: '权重',
    desc: 'DiT 线性层量化格式。留空=让引擎按权重自动选（INT4 权重自动走 w4a8，INT8 权重保持 int8，NVFP4 权重走 nvfp4），这是最不会出错的选择。注意「4 bit」在引擎里叫 w4a4（权重 4 bit + 激活 4 bit），写 int4 会直接报错——只有文本编码器那项接受 int4。w4a4 与 vae-video-dec=int4 只能在 sm_86/89 上用；nvfp4 系列只有 Blackwell（sm_120/121）能用。',
  },
  {
    key: 'quantVaeVideoDec', label: '视频 VAE 解码量化', kind: 'select', def: 'int8', flag: '--quant vae-video-dec=',
    options: ['', 'int8', 'int8:bf16', 'int4'],
    group: '权重',
    desc: '视频 VAE 解码器的量化。int8 省显存且几乎无损，是本机首选；输出画质出现色带时再退回留空（bf16）。int8:bf16 只把部分层升到 bf16；int4 更省显存但**只在 sm_86/sm_89 上可用**，30/40 系以外（sm_90+）会被引擎直接拒绝。',
  },
  {
    key: 'quantText', label: '文本编码器量化', kind: 'select', def: 'auto', flag: '--quant text=',
    options: ['', 'auto', 'int8', 'int4', 'w4a8', 'nvfp4', 'nvfp4a8'],
    group: '权重',
    desc: 'Qwen3-VL 文本/视觉编码器的量化。auto=按显卡能力自动挑（非 Blackwell 选 w4a8）。只有 Blackwell 才有 nvfp4 版本可用。',
  },
  {
    key: 'loras', label: 'LoRA 列表', kind: 'list', def: [], flag: '--lora',
    group: '权重',
    desc: '每行一个 file[:strength[:fold|branch|ref]]。INT4/NVFP4 预量化权重只能用 :branch；:fold 只能配 INT8/BF16 底模，否则启动时报错。加速类 LoRA（如 4 步 AnyFlow、6 步 Pika）必须配合对应的 steps/cfg/shift。',
  },
  {
    key: 'vramBudget', label: '显存预算', kind: 'select', def: 'auto', flag: '--vram-budget',
    options: ['', 'auto', 'off', '3gb', '4gb', '6gb', '8gb', '12gb', '16gb'],
    group: '资源',
    desc: '限制 tela 的显存占用上限，超出部分流式换到内存。也接受任意 <N>gb / <N>mb（例如 14gb、7230mb）。auto 或留空=按显卡自动规划；off=不设上限。你要一边用 Blender 一边跑，就设 3gb～6gb；官方实测 3gb 档在 2.69 GiB 显存下仍可出片，代价是速度。',
  },
  {
    key: 'gpuLimit', label: 'GPU 占用上限（%）', kind: 'string', def: '', flag: '--gpu-limit',
    group: '资源',
    desc: '按显卡总显存的百分比限制，取值 10～100（可写 80 或 80%），off/auto 等价于 100，留空=auto。注意这不是 MiB 数字：填 8000 会被引擎拒绝。和「显存预算」同时给时以更严的那个为准。',
  },
  {
    key: 'spark', label: 'Spark 稀疏注意力', kind: 'select', def: '', flag: '--spark',
    options: ['', 'on', 'off'],
    group: '性能',
    desc: '开启后长序列注意力走稀疏通路，长视频/大分辨率提速明显。注意本仓库实测把 Spark 行数上限抬到了 4.19M（README 里仍写 197k，文档滞后），超长序列才需要注意。',
  },
  {
    key: 'stepCache', label: '步间缓存（step-cache）', kind: 'select', def: '', flag: '--step-cache',
    options: ['', 'off', 'reuse', 'tea', 'taylor', 'reuse+tea', 'reuse+taylor'],
    group: '性能',
    desc: '复用相邻采样步的中间结果来少算几步。注意这是六选一的枚举，不是开关（引擎源码 plan/make.cpp 只认这几种，写 on 会直接启动失败）。'
      + 'off=不用；reuse=按块复用，最省最稳；tea=Taylor 展开外推；taylor=多阶外推；reuse+tea / reuse+taylor=两种叠加，提速最多但画面偏移也最大。'
      + '留空=不传，由引擎自己选；想保守就选 reuse。窗口化渲染（超长视频）时这套缓存会被自动关掉。',
  },
  {
    key: 'refCache', label: '参考编码缓存（ref-cache）', kind: 'select', def: '', flag: '--ref-cache',
    options: ['', 'off', 'on', 'auto', 'dna'],
    group: '性能',
    desc: '把参考图/视频的潜变量编码缓存下来，反复用同一组参考素材时省时间。取值：留空或 on/dna=整段缓存；off=不缓存；'
      + 'auto=让引擎按步数自己决定哪些步走全量。引擎还支持 dna:0,3 这种指定步号的高级写法，本面板不做入口，需要时用命令行。',
  },
  {
    key: 'cudaGraph', label: 'CUDA Graph', kind: 'select', def: '', flag: '--cuda-graph',
    options: ['', 'off', 'on', 'auto'],
    group: '性能',
    desc: '把整段计算图捕获后重放，省掉内核启动开销。首次渲染会慢一点（要捕获），之后稳定提速；显存要额外占用一点。'
      + 'auto=能捕获就捕获、形状变了就回退，长宽/帧数反复变化的场景选这个更稳。',
  },
  {
    key: 'crf', label: '输出 CRF', kind: 'number', def: 16, min: 0, max: 51, flag: '--crf',
    group: '输出',
    desc: 'MP4 的 H.264 质量参数，数字越小画质越好、文件越大。16 是默认值；只想快速看效果可以调到 20～24。',
  },
  {
    key: 'pixFmt', label: '像素格式', kind: 'select', def: 'yuv420p', flag: '--pix-fmt',
    options: ['yuv420p', 'yuv444p'],
    group: '输出',
    desc: 'yuv420p 兼容性最好（手机、播放器都能放）；yuv444p 保留色度细节但部分播放器不支持。',
  },
  {
    key: 'apiKey', label: 'API Key（可选）', kind: 'password', def: '', flag: '--api-key',
    group: '网络',
    desc: '给 /v1/* 与 /free 加 Bearer 校验。只在本机回环上跑时一般不需要；要监听局域网或共享给别人填。启动后本插件自己也会带上它去请求。',
  },
];

/** Sub-group order inside the launch section. */
export const LAUNCH_GROUPS = ['网络', '权重', '资源', '性能', '输出'];

/* ------------------------------------------------------------------ render */

/** @type {ParamSpec[]} */
export const RENDER_PARAMS = [
  {
    key: 'mode', label: '生成类型', kind: 'select', def: 'video', options: ['video', 'image'],
    desc: 'video 走 /v1/videos（异步任务 + 轮询 + 取 MP4）；image 走 /v1/images/generations 或 /v1/images/edits（同步出 PNG，走 2D 图像 VAE）。',
  },
  {
    key: 'size', label: '分辨率', kind: 'select', def: '736x1024', field: 'size', free: true,
    options: ['1024x1024', '736x1024', '1024x736', '832x1216', '1216x832', '768x1344', '1344x768', '1280x720', '720x1280', '1920x1080', '1080x1920'],
    desc: '宽x高。H3 对训练时用过的分辨率最友好，尽量从预设里选；自由尺寸会走填充/裁切，边缘可能变形。竖屏视频用 736x1024 或 720x1280。',
  },
  {
    key: 'frames', label: '帧数', kind: 'number', def: 73, min: 1, max: 1024, field: 'frames',
    desc: '只对视频有效。73 帧≈3 秒（按 24 fps 计）；帧数越多越慢且显存越吃。图片模式请把帧数设为 1，否则图像权重会直接报错。',
  },
  {
    key: 'seed', label: '随机种子', kind: 'number', def: 0, min: -1, max: 4294967295, field: 'seed',
    desc: '-1（或 0）表示每次随机；固定数字用于复现同一结果。改了提示词但想保持人物一致时，先固定种子再微调。',
  },
  {
    key: 'steps', label: '采样步数', kind: 'number', def: 0, min: 0, max: 100, field: 'steps',
    desc: '0=用权重/LoRA 自带步数。4 步加速 LoRA（AnyFlow2）配 4；6 步（Pika）配 6；原生多步模型一般 20～30。步数和 LoRA 不匹配是画面糊/崩最常见的原因。',
  },
  {
    key: 'cfg', label: 'CFG 引导强度', kind: 'number', def: 0, min: 0, max: 20, step: '0.1', field: 'cfg',
    desc: '0=用默认。1.0 表示关闭 CFG（蒸馏模型必须 1.0）。大于 1.0 时不能开窗口化，也不能配 --dwd-adapter，否则 tela 直接拒绝运行。',
  },
  {
    key: 'audio', label: '音频', kind: 'select', def: 'generate', field: 'audio', options: ['generate', 'forced', 'none'],
    desc: 'generate=按画面生成音轨；forced=原样保留参考视频的音轨（需要恰好一条有声参考）；none=静音输出。',
  },
  {
    key: 'crf', label: 'CRF 覆盖', kind: 'number', def: 0, min: 0, max: 51, field: 'crf',
    desc: '0=用服务端默认。单次生成想更小/更清晰时填这里，不影响其他任务。',
  },
  {
    key: 'pixFmt', label: '像素格式覆盖', kind: 'select', def: '', field: 'pix_fmt', options: ['', 'yuv420p', 'yuv444p'],
    desc: '只对这一次请求生效，不改服务端默认。yuv420p 兼容性最好（手机、播放器都能放）；yuv444p 保留色度细节但部分播放器不支持。留空=沿用「启动前参数」里设的像素格式。',
  },
  {
    key: 'promptNeg', label: '反向提示词', kind: 'string', def: '', field: 'prompt_neg',
    desc: '不想出现的内容。CFG=1.0 的蒸馏模型下反向提示词基本无效（cfg 为 1 时正负提示词的梯度差被消掉），只有 CFG>1 时才有实际作用。',
  },
];

/* ------------------------------------------------------------ model manifest */

/**
 * Downloadable artefacts, taken from `docs/cli.md` of the upstream repo. Sizes
 * are the upstream published ones (GB, decimal) — shown to the user so a 20 GB
 * click is never a surprise. `dir` is the path under the models root; the
 * models root itself is user-configurable.
 */
export const ENGINE_VARIANTS = [
  { id: 'cu134', label: 'CUDA 13.4（cu134）', file: 'tela-windows-x86_64-cu134.zip', note: '驱动 CUDA 13.0 以上。L2 hints 开启，本机（驱动 591.86 / CUDA 13.1）应选这个。' },
  { id: 'cu128', label: 'CUDA 12.8（cu128）', file: 'tela-windows-x86_64-cu128.zip', note: '驱动 CUDA 12.8 以上的兜底版本。' },
];

export const WEIGHT_ITEMS = [
  {
    id: 'vae-video-int8', repo: 'Comfy-Org/MiniMax-H3', path: 'vae/minimax_h3_video_vae_int8_convrot.safetensors',
    dir: 'vae', sizeGb: 2.62, role: 'base', label: '视频 VAE（INT8 convrot）', match: 'video_vae',
    note: '必需。已内置 F16/F32 编码器权重，FP16 版缺失时 tela 会自动回退到它。整合包里常有改名版本，按 video_vae 关键字认定。',
  },
  {
    id: 'vae-audio', repo: 'Comfy-Org/MiniMax-H3', path: 'vae/minimax_h3_audio_vae_fp32.safetensors',
    dir: 'vae', sizeGb: 0.56, role: 'base', label: '音频 VAE（BigVGAN FP32）', match: 'audio_vae',
    note: '必需。没有它就没有音轨，--audio generate 会失败。按 audio_vae 关键字认定。',
  },
  {
    id: 'text-qwen3vl-int4', repo: 'sfumato-ai/MiniMax-H3-INT4', path: 'text_encoders/qwen3vl_32b_minimax_h3_int4.safetensors',
    dir: 'text_encoders', sizeGb: 14.73, role: 'base', label: 'Qwen3-VL 32B 文本编码器', match: 'qwen3vl_32b',
    note: '上游发布的是 INT4 版（配 --quant text=w4a8）。本机若已有 INT8 convrot 版同样能用——量化是运行参数，不必为此重下 14 GB。按 qwen3vl_32b 关键字认定。',
  },
  {
    id: 'dit-ref2va-int4', repo: 'sfumato-ai/MiniMax-H3-INT4', path: 'dit/minimax-h3-ref2va-int4.safetensors',
    dir: 'diffusion_models', sizeGb: 11.8, role: 'dit', group: 'dit', label: 'DiT · Ref2VA INT4（校准）', match: 'ref2va.*int4|int4.*ref2va',
    note: '全参考视频主模型，sm_86/89/120/121 通吃，16 GB 卡的首选主权重。三个 DiT 里有一个在位就算「主权重就位」，不必全下。',
  },
  {
    id: 'dit-fl2va-int4', repo: 'sfumato-ai/MiniMax-H3-INT4', path: 'dit/minimax-h3-fl2va-int4.safetensors',
    dir: 'diffusion_models', sizeGb: 11.8, role: 'dit', group: 'dit', label: 'DiT · FL2VA INT4（校准）', match: 'fl2va.*int4|int4.*fl2va',
    note: '首尾帧/关键帧控制用。要 --first-frame / --last-frame / --pins 就得有它。',
  },
  {
    id: 'dit-image-int4', repo: 'sfumato-ai/MiniMax-H3-INT4', path: 'dit/minimax-h3-image-int4.safetensors',
    dir: 'diffusion_models', sizeGb: 11.8, role: 'dit', group: 'dit', label: 'DiT · H3-Image INT4', match: 'h3_image',
    note: '纯出图模型（没有时间维和音频头），--frames 必须为 1。只跑文生图才需要。',
  },
  {
    id: 'vae-image-2d', repo: 'ostris/ostris_h3_image_vae', path: 'ostris_h3_image_vae_fp16.safetensors',
    dir: 'vae', sizeGb: 1.11, role: 'image', label: '2D 图像 VAE（ostris FP16）', match: 'image_vae',
    note: 'H3-Image 出图必需；所有静图默认优先用它。只出静图时才需要。',
  },
  {
    id: 'lora-pika-ref2va', repo: 'Comfy-Org/MiniMax-H3', path: 'loras/pika_h3_flex_ref2va_v1_bf16.safetensors',
    dir: 'loras', sizeGb: 1.82, role: 'lora', label: 'LoRA · Pika 6 步 Ref2VA', match: 'pika_h3_flex_ref2va',
    note: '6 步加速 LoRA，配 steps=6 / cfg=1。INT4 底模上用 :branch。',
  },
  {
    id: 'lora-anyflow2-ref2va', repo: 'sfumato-ai/AnyFlow2-H3-safetensors', path: 'anyflow2_h3_ref2va_33b_4step_bf16.safetensors',
    dir: 'loras', sizeGb: 1.9, role: 'lora', label: 'LoRA · AnyFlow2 4 步 Ref2VA', match: 'anyflow2',
    note: 'Apache-2.0 的 4 步加速基线，--preset anyflow2-ref2va 等价配置。',
  },
  {
    id: 'vae-video-fp16', repo: 'Comfy-Org/MiniMax-H3', path: 'vae/minimax_h3_video_vae_fp16.safetensors',
    dir: 'vae', sizeGb: 5.2, role: 'optional', label: '视频 VAE（FP16，可选）', match: 'video_vae.*fp16',
    note: '可选，非必需：有它能省掉一次回退判断，且画质略好；没有就走 INT8 版。',
  },
  {
    id: 'dit-fl2va-int8', repo: 'Comfy-Org/MiniMax-H3', path: 'diffusion_models/minimax_h3_fl2va_pruned_int8_convrot.safetensors',
    dir: 'diffusion_models', sizeGb: 21, role: 'oracle', label: 'DiT · FL2VA INT8（oracle）', match: 'fl2va.*int8',
    note: '21 GB 的 INT8 参考版，画质最好但显存压力大。也是 pi-H3 适配器的基础模型。',
  },
  {
    id: 'lora-codecopsd', repo: 'HikariDawn/CodecOPSD-H3-Ref2VA', path: 'codecopsd_minimax_h3_ref2va.safetensors',
    dir: 'loras', sizeGb: 2.62, role: 'optional', label: 'LoRA · CodecOPSD 参考行裁剪', match: 'codecopsd',
    note: '只有用 --ref-tokens codec 时才需要（把参考视频的 token 砍 70%）。本机 doctor 报 codec_gazer=false，用之前要先编译。',
  },
];

export const WEIGHT_ROLES = {
  base: '基础组件（VAE / 文本编码器）—— 缺了跑不起来',
  dit: '主权重（DiT checkpoint）—— 至少装一个',
  image: '出图专用 VAE',
  lora: '加速 / 效果增强 LoRA —— 按需',
  optional: '可选增强',
  oracle: '高精度参考版 —— 显存富裕再装',
};

/** Role → whether the 体检 page counts it as required. */
export const REQUIRED_ROLES = new Set(['base', 'dit']);

/* ---------------------------------------------------------------- helpers */

/** Build the argv tail for `tela serve` from a saved launch config. */
export function launchArgs(cfg) {
  const args = [];
  const push = (flag, value) => { if (value !== '' && value !== undefined && value !== null) args.push(flag, String(value)); };
  // 这几个是「文本枚举」而不是布尔开关：除了 '' 之外一律原样下发，
  // 布尔 true/false 归一成 on/off 以兼容旧存档（引擎侧 spark 只认 on/off）。
  const pushText = (flag, value) => {
    if (value === true) { args.push(flag, 'on'); return; }
    if (value === false) { args.push(flag, 'off'); return; }
    if (typeof value === 'string' && value.trim() !== '') args.push(flag, value.trim());
  };

  push('--port', cfg.port);
  push('--checkpoint', cfg.checkpoint);
  if (cfg.quantDit) push('--quant', `dit=${cfg.quantDit}`);
  if (cfg.quantVaeVideoDec) push('--quant', `vae-video-dec=${cfg.quantVaeVideoDec}`);
  if (cfg.quantText) push('--quant', `text=${cfg.quantText}`);
  for (const lora of cfg.loras ?? []) {
    const spec = String(lora).trim();
    if (spec) push('--lora', spec);
  }
  push('--vram-budget', cfg.vramBudget);
  push('--gpu-limit', cfg.gpuLimit);
  pushText('--spark', cfg.spark);
  pushText('--step-cache', cfg.stepCache);
  pushText('--ref-cache', cfg.refCache);
  pushText('--cuda-graph', cfg.cudaGraph);
  push('--crf', cfg.crf);
  push('--pix-fmt', cfg.pixFmt);
  push('--api-key', cfg.apiKey);
  return args;
}

/** Build the JSON body for a video job from a render config. */
export function videoBody(cfg, prompt, refs) {
  const body = {
    prompt,
    size: cfg.size,
    frames: Number(cfg.frames) || 73,
    seed: Number(cfg.seed) || 0,
    audio: cfg.audio || 'generate',
  };
  if (Number(cfg.steps) > 0) body.steps = Number(cfg.steps);
  if (Number(cfg.cfg) > 0) body.cfg = Number(cfg.cfg);
  if (cfg.promptNeg) body.prompt_neg = cfg.promptNeg;
  if (Number(cfg.crf) > 0) body.crf = Number(cfg.crf);
  if (cfg.pixFmt) body.pix_fmt = cfg.pixFmt;
  if (refs.length) body.refs = refs;
  return body;
}

/** Build the JSON body for a still image from a render config. */
export function imageBody(cfg, prompt, refDataUri) {
  const body = { prompt, size: cfg.size, seed: Number(cfg.seed) || 0, response_format: 'b64_json' };
  if (Number(cfg.steps) > 0) body.steps = Number(cfg.steps);
  if (Number(cfg.cfg) > 0) body.cfg = Number(cfg.cfg);
  if (refDataUri) body.image = refDataUri;
  return body;
}
