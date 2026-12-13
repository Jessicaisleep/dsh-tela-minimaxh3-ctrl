/**
 * Agent-facing tools — the same actions the panel performs, callable without
 * a browser. Every tool reads `lib/schema.js`, so a parameter changed in the
 * panel is visible to a tool call and vice versa.
 *
 * Naming: `tela_*`, matching the panel's vocabulary (env / start / stop /
 * generate / status / weights) so the two are easy to pair in a conversation.
 */
import { probeEnvironment, runDoctor } from './probe.js';
import { downloadWeight, installEngine, latestEngineRelease } from './download.js';
import { LAUNCH_PARAMS, RENDER_PARAMS, videoBody, imageBody, launchArgs } from './schema.js';
import { join } from 'node:path';

/**
 * Tool result contract.
 *
 * DSH 0.3.0 requires an `output` of the shape `{ schema, render, presentationMeta? }`
 * — a bare JSON Schema (what this file used before) is rejected at register time with
 * `tool "<name>" must declare output { schema, render, presentationMeta? }`, so every
 * tool in the plugin silently vanished. `render` turns the returned value into the
 * blocks the model reads: a JSON dump keeps every field visible without a bespoke
 * formatter per tool.
 */
const OUTPUT_SCHEMA = {
  type: 'object',
  properties: {
    ok: { type: 'boolean' },
    error: { type: 'string' },
  },
  additionalProperties: true,
};

function renderResult(_args, value) {
  return [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }];
}

const OUTPUT = { schema: OUTPUT_SCHEMA, render: renderResult };

/** Compact schema for tools that accept ad-hoc render overrides. */
const RENDER_SCHEMA = {
  type: 'object',
  properties: {
    mode: { type: 'string', enum: ['video', 'image'], description: 'video 出视频（带音轨），image 出静图' },
    size: { type: 'string', description: '宽x高，例如 736x1024 / 1280x720 / 1920x1080' },
    frames: { type: 'number', description: '帧数；73≈3 秒。出图时必须为 1' },
    seed: { type: 'number', description: '随机种子，-1 或 0 表示每次随机' },
    steps: { type: 'number', description: '采样步数，0=用权重/LoRA 自带' },
    cfg: { type: 'number', description: 'CFG，0=默认，蒸馏模型用 1.0' },
    audio: { type: 'string', enum: ['generate', 'forced', 'none'], description: '音轨策略' },
    promptNeg: { type: 'string', description: '反向提示词' },
  },
  required: [],
};

export function mountTelaTools(ctx, rt) {
  ctx.effect(() => {
    const tools = ctx.tools;
    if (tools === undefined || typeof tools.register !== 'function') return () => {};
    const disposers = [];
    const reg = (def) => {
      try { disposers.push(tools.register(def)); }
      catch (error) { console.warn('[dsh-tela] tool register failed:', error?.message); }
    };

    /* ----------------------------------------------------------- diagnosis */

    reg({
      name: 'tela_env',
      description: '体检 tela 运行环境：引擎是否存在、GPU 计算能力与显存、ffmpeg、VC++ 运行库、权重是否齐、输出目录是否可写。第一次用它。返回逐项 {id,title,ok,detail,hint}。',
      parameters: { type: 'object', properties: {}, required: [] },
      output: OUTPUT,
      async execute() {
        await rt.ready;
        const settings = { ...rt.store.get(), dataDir: rt.store.root };
        const report = await probeEnvironment(settings);
        if (report.doctor) rt.lastDoctor = report.doctor;
        return {
          ok: report.ok,
          checks: report.checks.map(({ id, title, ok, detail, hint }) => ({ id, title, ok, detail, hint })),
          weights: report.weights.map((w) => ({ id: w.id, label: w.label, present: w.present, sizeGb: w.sizeGb, required: w.required })),
          gpu: report.doctor?.gpu,
          plan: report.doctor?.plan,
          probedAt: report.probedAt,
        };
      },
    });

    reg({
      name: 'tela_models',
      description: '列出引擎实际能解析到的模型：可用 checkpoint（含家族/量化格式/能力）、文本编码器、VAE、LoRA，以及显存规划。启动前用它挑 --checkpoint。',
      parameters: { type: 'object', properties: {}, required: [] },
      output: OUTPUT,
      async execute() {
        await rt.ready;
        const cfg = rt.store.get();
        const doctor = await runDoctor(String(cfg.engineDir ?? ''), {
          modelsDir: cfg.modelsDir,
          comfyuiModelsDir: cfg.comfyuiModelsDir,
          cacheDir: join(String(cfg.engineDir ?? ''), 'cache'),
        });
        if (!doctor.ok) return { ok: false, error: doctor.error, hint: doctor.hint };
        const m = doctor.report.models ?? {};
        return {
          ok: true,
          checkpoints: m.checkpoints ?? [],
          textEncoders: m.text_encoders ?? [],
          vaes: m.vaes ?? [],
          loras: m.loras ?? [],
          missing: m.missing_components ?? [],
          roots: m.roots ?? [],
          gpu: doctor.report.gpu,
          plan: doctor.report.plan,
        };
      },
    });

    /* ------------------------------------------------------------- process */

    reg({
      name: 'tela_start',
      description: '启动 tela serve（首次启动会把权重读进显存，INT4 约 1.4 s、INT8 更久，最长等 3 分钟）。启动参数来自插件设置里的「启动前参数」组，只能在这里改：改完必须重启。',
      parameters: {
        type: 'object',
        properties: {
          port: { type: 'number', description: '服务端口，默认 8765' },
          checkpoint: { type: 'string', description: '主权重文件名；留空用引擎默认' },
          quantDit: { type: 'string', enum: ['bf16', 'int8', 'w4a4', 'w4a8', 'nvfp4', 'nvfp4a8'], description: 'DiT 量化' },
          quantVaeVideoDec: { type: 'string', enum: ['int8', 'int8:bf16', 'int4'], description: '视频 VAE 解码量化' },
          vramBudget: { type: 'string', description: '显存预算：auto / off / <N>gb / <N>mb（如 8gb、7230mb）' },
          gpuLimit: { type: 'string', description: 'GPU 占用上限：百分比 10..100（可带 %），off / auto' },
          quantText: { type: 'string', enum: ['auto', 'int8', 'int4', 'w4a8', 'nvfp4', 'nvfp4a8'], description: '文本编码器量化' },
          loras: { type: 'array', items: { type: 'string' }, description: 'LoRA 规格列表，每项 file[:strength[:fold|branch|ref]]' },
          vramBudget: { type: 'string', description: '显存预算：auto/3gb/4gb/6gb/8gb/10gb/12gb/14gb/16gb' },
          spark: { type: 'string', enum: ['on', 'off'], description: 'Spark 稀疏注意力' },
          cudaGraph: { type: 'string', enum: ['on', 'off'], description: 'CUDA Graph 捕获' },
        },
        required: [],
      },
      output: OUTPUT,
      async execute(args) {
        await rt.ready;
        const patch = {};
        for (const key of ['port', 'checkpoint', 'quantDit', 'quantVaeVideoDec', 'quantText', 'loras', 'vramBudget', 'gpuLimit', 'spark', 'stepCache', 'refCache', 'cudaGraph', 'crf', 'pixFmt', 'apiKey']) {
          if (args?.[key] !== undefined) patch[key] = args[key];
        }
        if (Object.keys(patch).length > 0) await rt.store.patch({ launch: patch });
        const result = await rt.server.start();
        return { ...result, command: rt.previewCommand().line };
      },
    });

    reg({
      name: 'tela_stop',
      description: '停止 tela serve 并释放显存。渲染到一半也可以停，任务记录会保留为未完成。',
      parameters: { type: 'object', properties: {}, required: [] },
      output: OUTPUT,
      async execute() { await rt.ready; return rt.server.stop(); },
    });

    reg({
      name: 'tela_status',
      description: '看 tela serve 是否在跑、PID、运行时长、健康快照（显存占用、已加载权重）、最近的日志尾部和最近任务。排错先看它。',
      parameters: {
        type: 'object',
        properties: { logLines: { type: 'number', description: '返回多少行日志，默认 60，最大 400' } },
        required: [],
      },
      output: OUTPUT,
      async execute(args) {
        await rt.ready;
        const status = rt.server.status();
        let health;
        if (status.running) {
          const res = await rt.server.health();
          health = res.ok ? res.body : { ok: false, error: res.error };
        }
        const n = Math.max(1, Math.min(400, Number(args?.logLines) || 60));
        return {
          ok: true,
          running: status.running,
          pid: status.pid,
          uptimeMs: status.uptimeMs,
          baseUrl: status.baseUrl,
          health,
          command: rt.previewCommand().line,
          logs: status.logs.slice(-n),
          jobs: await rt.store.listJobs(10),
        };
      },
    });

    reg({
      name: 'tela_free_vram',
      description: '让引擎卸载常驻显存（POST /free），想腾出显卡跑别的东西时用。服务本身不退出，下次渲染会重新加载。',
      parameters: { type: 'object', properties: {}, required: [] },
      output: OUTPUT,
      async execute() { await rt.ready; return rt.server.freeVram(); },
    });

    /* ---------------------------------------------------------- generation */

    reg({
      name: 'tela_generate',
      description: '用 tela 生成视频或图片。要求 tela serve 已在跑（先 tela_start）。视频异步执行、插件会一直轮询到完成并落盘，返回输出文件的绝对路径；图片同步返回。参考素材用 refs 传绝对路径。',
      parameters: {
        type: 'object',
        properties: {
          prompt: { type: 'string', description: '正向提示词' },
          refs: { type: 'array', items: { type: 'string' }, description: '参考图/视频的绝对路径（Ref2VA 多参考；图片模式取第一张做垫图）' },
          render: RENDER_SCHEMA,
          wait: { type: 'boolean', description: 'true（默认）等到出片再返回；false 立刻返回 job id，用 tela_jobs 查进度' },
        },
        required: ['prompt'],
      },
      output: OUTPUT,
      async execute(args) {
        await rt.ready;
        if (!rt.server.status().running) return { ok: false, error: 'tela serve 未运行，先调用 tela_start。' };
        const cfg = rt.store.get();
        const render = { ...cfg.render, ...(args?.render ?? {}) };
        const refs = (args?.refs ?? []).map((r) => String(r).trim()).filter((r) => r !== '');
        const prompt = String(args?.prompt ?? '').trim();
        if (prompt === '') return { ok: false, error: 'prompt 不能为空' };

        const id = `j${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
        const job = { id, prompt, mode: render.mode === 'image' ? 'image' : 'video', render, refs, status: 'queued', createdAt: Date.now(), progress: 0 };
        await rt.store.recordJob(job);
        await rt.store.patch({ lastPrompt: prompt, render });

        if (args?.wait === false) {
          rt.runRender(job).catch(() => undefined);
          return { ok: true, accepted: true, job };
        }
        await rt.runRender(job);
        const done = (await rt.store.listJobs(200)).find((j) => j.id === id) ?? job;
        return {
          ok: done.status === 'done',
          job: done,
          outputs: done.outputs,
          error: done.error,
          body: done.mode === 'image'
            ? imageBody(render, prompt, refs[0])
            : videoBody(render, prompt, refs),
        };
      },
    });

    reg({
      name: 'tela_jobs',
      description: '列出最近的渲染任务（含状态、进度、耗时、输出路径、错误）。默认 20 条。',
      parameters: {
        type: 'object',
        properties: { limit: { type: 'number', description: '最多返回多少条，1-200' } },
        required: [],
      },
      output: OUTPUT,
      async execute(args) {
        await rt.ready;
        const limit = Math.max(1, Math.min(200, Number(args?.limit) || 20));
        return { ok: true, jobs: await rt.store.listJobs(limit), outputsDir: rt.store.outputDir() };
      },
    });

    /* ------------------------------------------------------------ install */

    reg({
      name: 'tela_install_engine',
      description: '下载并安装 tela 引擎（从 GitHub release 取 Windows zip 解压到指定目录）。cu134 需要驱动 CUDA 13.0+，cu128 是兜底。下载在后台串行进行，用 tela_transfers 看进度。',
      parameters: {
        type: 'object',
        properties: {
          destDir: { type: 'string', description: '安装到哪个绝对目录（该目录下会生成 bin\\tela.exe）' },
          variant: { type: 'string', enum: ['cu134', 'cu128'], description: 'CUDA 变体，默认 cu134' },
        },
        required: ['destDir'],
      },
      output: OUTPUT,
      async execute(args) {
        await rt.ready;
        const destDir = String(args?.destDir ?? '').trim();
        if (destDir === '') return { ok: false, error: 'destDir 必须是绝对路径' };
        const variant = args?.variant === 'cu128' ? 'cu128' : 'cu134';
        rt.transfers.create('engine', `引擎 tela ${variant}`, 0);
        rt.enqueue(async () => {
          try {
            const result = await installEngine({ variant, destDir, transfers: rt.transfers, id: 'engine' });
            await rt.store.patch({ engineDir: result.destDir });
          } catch { /* recorded on the transfer */ }
        });
        return { ok: true, queued: true, destDir, variant, hint: '用 tela_transfers 看进度；完成后 engineDir 已自动写入设置。' };
      },
    });

    reg({
      name: 'tela_engine_release',
      description: '查 tela 最新 release 的版本号、发布时间和可下载的 Windows 包（名称/大小/CUDA 变体）。',
      parameters: { type: 'object', properties: {}, required: [] },
      output: OUTPUT,
      async execute() {
        try { return { ok: true, ...(await latestEngineRelease()) }; }
        catch (error) { return { ok: false, error: error?.message ?? String(error), hint: 'GitHub API 不通时请让用户手动指定已安装的引擎目录。' }; }
      },
    });

    reg({
      name: 'tela_download_weights',
      description: '下载权重文件到指定模型根目录（自动 huggingface.co → hf-mirror.com 回退，支持断点续传）。ids 来自 tela_env 的 weights 列表。后台串行下载，用 tela_transfers 看进度。',
      parameters: {
        type: 'object',
        properties: {
          ids: { type: 'array', items: { type: 'string' }, description: '权重 id 列表，例如 ["dit-ref2va-int4","text-qwen3vl-int4"]' },
          modelsDir: { type: 'string', description: '模型根目录绝对路径；留空用设置里的 modelsDir' },
        },
        required: ['ids'],
      },
      output: OUTPUT,
      async execute(args) {
        await rt.ready;
        const ids = (args?.ids ?? []).map(String).filter((s) => s !== '');
        if (ids.length === 0) return { ok: false, error: 'ids 不能为空' };
        const cfg = rt.store.get();
        const modelsDir = String(args?.modelsDir ?? cfg.modelsDir ?? '').trim();
        if (modelsDir === '') return { ok: false, error: '需要 modelsDir（绝对路径）' };
        rt.enqueue(async () => {
          for (const id of ids) {
            try { await downloadWeight({ id, modelsDir, transfers: rt.transfers }); }
            catch (error) { rt.transfers.update(`w:${id}`, { status: 'failed', error: error?.message ?? String(error) }); }
          }
        });
        return { ok: true, queued: ids, modelsDir, hint: '用 tela_transfers 看进度。' };
      },
    });

    reg({
      name: 'tela_transfers',
      description: '看引擎与权重下载的实时进度（字节数、总大小、状态、错误）。',
      parameters: { type: 'object', properties: {}, required: [] },
      output: OUTPUT,
      async execute() { await rt.ready; return { ok: true, transfers: rt.transfers.list(), queueDepth: rt.queueDepth() }; },
    });

    /* ---------------------------------------------------------- parameters */

    reg({
      name: 'tela_params',
      description: '列出全部参数定义，分两组：launch（启动前必须定、改了要重启）与 render（启动后每次渲染都能调，相当于 ComfyUI 节点上的控件）。每项带 key/label/描述/默认值/映射的 CLI flag 或 JSON 字段。',
      parameters: {
        type: 'object',
        properties: { section: { type: 'string', enum: ['launch', 'render', 'all'], description: '默认 all' } },
        required: [],
      },
      output: OUTPUT,
      async execute(args) {
        const section = args?.section ?? 'all';
        const strip = (p) => ({ key: p.key, label: p.label, kind: p.kind, def: p.def, options: p.options, min: p.min, max: p.max, flag: p.flag, field: p.field, group: p.group, desc: p.desc });
        return {
          ok: true,
          launch: section === 'render' ? undefined : LAUNCH_PARAMS.map(strip),
          render: section === 'launch' ? undefined : RENDER_PARAMS.map(strip),
          current: rt.store.get(),
        };
      },
    });

    reg({
      name: 'tela_set_params',
      description: '改插件设置。launch 段的改动要重启服务才生效（返回 restartRequired=true）；render 段的改动下一次生成就生效。只传要改的键即可。',
      parameters: {
        type: 'object',
        properties: {
          launch: { type: 'object', description: '启动参数（键见 tela_params 的 launch）', additionalProperties: true },
          render: { type: 'object', description: '渲染参数（键见 tela_params 的 render）', additionalProperties: true },
          engineDir: { type: 'string', description: '引擎根目录（含 bin\\tela.exe）' },
          modelsDir: { type: 'string', description: '权重根目录' },
          comfyuiModelsDir: { type: 'string', description: 'ComfyUI 模型根目录（复用已有模型）' },
          outputDir: { type: 'string', description: '输出目录' },
        },
        required: [],
      },
      output: OUTPUT,
      async execute(args) {
        await rt.ready;
        const patch = {};
        for (const key of ['launch', 'render', 'engineDir', 'modelsDir', 'comfyuiModelsDir', 'outputDir']) {
          if (args?.[key] !== undefined) patch[key] = args[key];
        }
        if (Object.keys(patch).length === 0) return { ok: false, error: '没有要改的字段' };
        const running = rt.server.status().running;
        const saved = await rt.store.patch(patch);
        return {
          ok: true,
          settings: saved,
          restartRequired: running && patch.launch !== undefined,
        };
      },
    });

    return () => {
      for (const dispose of disposers) {
        try { dispose(); } catch { /* ignore */ }
      }
    };
  }, 'dsh-tela: tools');
}
