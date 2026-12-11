/**
 * dsh-tela-minimaxh3-ctrl — Client half: the TELA workbench panel.
 *
 * Layout is dictated by one fact about the engine: `tela serve` fixes part of
 * its configuration at process start (quantisation, VRAM budget, loaded
 * checkpoint, CUDA graphs) and fixes nothing else. So the panel is split in
 * two by the start button:
 *
 *   ① 启动前参数  — passed as CLI flags, frozen while the process lives
 *   ── 启动 / 停止 ──
 *   ② 启动后参数  — per-request JSON fields, adjustable between renders
 *                    (the equivalent of a ComfyUI node's widgets)
 *
 * Every control renders its description text underneath: the parameters are
 * engine flags with real consequences (a wrong LoRA mode refuses to load), so
 * a label alone would be a trap.
 *
 * React comes from the host module table; styling uses only --dsw-alias-*
 * tokens so light/dark themes are inherited. All registrations live in one
 * ctx.effect with a single cleanup.
 */
window.__ModuleLoader__.load({
  id: 'dsh-tela-minimaxh3-ctrl',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { useState, useEffect, useCallback, useRef, useMemo } = React;

    const NS = 'dsh-tela-minimaxh3-ctrl';
    const PANEL_ID = 'dsh-tela-minimaxh3-ctrl';
    const API = '/tela/api';

    /* ------------------------------------------------------------------ i18n */

    const DICT = {
      zh: {
        nav: 'TELA 工作台',
        title: 'TELA 工作台',
        subtitle: 'MiniMax-H3 的本地推理引擎：一个进程跑视频/图像/音频，不依赖 Python 与 ComfyUI。',
        tabRender: '工作台',
        tabEnv: '环境体检',
        tabWeights: '权重',
        tabOutputs: '输出',
        tabLogs: '日志',
        stepEnv: '① 运行环境与依赖',
        stepEnvHint: '先确认能不能跑，再谈怎么跑。下面的检查项决定「启动」会不会成功；引擎、权重、模块缺哪一样，就在这里补齐，目录可以自己指定。',
        stepLaunch: '② 启动前参数',
        stepStart: '③ 启动服务',
        stepRender: '④ 启动后参数',
        stepPrompt: '⑤ 提示词',
        stepRefs: '⑥ 参考素材',
        stepEnvBad: '必需项未通过',
        stepEnvOk: '必需项全部通过',
        weightsInline: '权重与模块',
        weightsMoreHint: '这里只列「缺了就跑不起来」的必需项：基础 VAE / 文本编码器，加任意一个 DiT 主权重。加速 LoRA、INT8 参考版、FP16 VAE 这些可选增强不在此列——其余的权重全部见「权重」栏。',
        engineInline: '引擎本体',
        launchTitle: '② 启动前参数',
        launchHint: '这些是 tela serve 的命令行参数：进程启动的那一刻就写死了。改任何一项都要重新启动服务才会生效（面板会提示）。',
        renderTitle: '④ 启动后参数',
        renderHint: '这些是每次请求随 JSON 一起发出去的字段，相当于 ComfyUI 节点上的控件：改完直接下一次生成就用，不用重启、不重新加载权重。',
        start: '启动服务',
        stop: '停止服务',
        restart: '重启服务',
        starting: '启动中…（正在把权重读进显存）',
        running: '运行中',
        stopped: '未运行',
        envTitle: '环境体检',
        envHint: '逐项检查引擎、显卡、运行库与权重。红色项会直接导致出不了片。',
        envRun: '重新体检',
        probe: '体检中…',
        weightsTitle: '权重下载',
        weightsHint: '这里是完整清单：必需项 + 可选增强（加速 LoRA、INT8 参考版、FP16 VAE 等）。工作台只列必需项。权重按需下载，断点续传，落到 <根目录>/<子目录>/<文件名>。',
        modelsDir: '权重根目录',
        downloadMissing: '下载缺的必需项',
        downloadSelected: '下载选中项',
        outputsTitle: '输出文件',
        outputsHint: '生成结果落在输出目录，可直接预览、打开目录或删除。',
        logsTitle: '运行日志',
        logsHint: 'tela serve 的 stdout/stderr 尾部。启动失败先看这里：端口占用、权重名不存在、LoRA 与量化格式不匹配都会在这里说清楚。',
        prompt: '提示词',
        promptPh: '描述画面：主体、动作、镜头、光线。Ref2VA 权重下要指明参考素材各自扮演什么角色。',
        refs: '参考素材',
        refsPh: '一行一个绝对路径（图片或视频）。留空 = 纯文生视频。',
        refsPick: '添加文件…',
        generate: '生成',
        generating: '生成中…',
        result: '结果',
        engineTitle: '引擎安装',
        engineHint: '本机没有 tela 时在这里装。下载的是 GitHub release 的 Windows 包，解压后自动写好引擎目录。',
        engineCheck: '查询最新版本',
        engineInstall: '下载并安装',
        cmd: '等价的命令行',
        cmdHint: '面板实际会执行的完整命令。想脱离面板手动跑，或贴到问题报告里，用这个。',
        save: '保存',
        saved: '已保存',
        savedRestart: '已保存。启动参数改了，重启服务后生效。',
        advanced: '高级',
        noWeight: '还没有权重清单',
        empty: '这里还什么都没有。',
        copy: '复制',
        copied: '已复制',
        delete: '删除',
        openDir: '打开目录',
        refresh: '刷新',
        noServer: '服务未运行：先在上面点「启动服务」，②的参数才会真正生效。',
        loadFail: '加载失败',
      },
      en: {
        nav: 'TELA',
        title: 'TELA workbench',
        subtitle: 'Local MiniMax-H3 engine — video, image and audio from one process, no Python, no ComfyUI.',
        tabRender: 'Workbench',
        tabEnv: 'Environment',
        tabWeights: 'Weights',
        tabOutputs: 'Outputs',
        tabLogs: 'Logs',
        stepEnv: '① Environment & dependencies',
        stepEnvHint: 'Decide whether it can run before deciding how. These checks decide whether Start succeeds; engine, weights and modules are fetched right here, and every directory can be pointed wherever you keep things.',
        stepLaunch: '② Launch flags',
        stepStart: '③ Start the service',
        stepRender: '④ Per-request settings',
        stepPrompt: '⑤ Prompt',
        stepRefs: '⑥ Reference media',
        stepEnvBad: 'required checks failing',
        stepEnvOk: 'all required checks pass',
        weightsInline: 'Weights & modules',
        weightsMoreHint: 'Only what must exist for Start to work is listed here: the base VAE / text encoder, plus any one DiT checkpoint. Optional extras — speed LoRAs, the INT8 reference checkpoint, the FP16 VAE — are not shown; the full manifest lives in the Weights tab.',
        engineInline: 'Engine binary',
        launchTitle: '② Before start',
        launchHint: 'These are `tela serve` CLI flags — frozen the moment the process starts. Any change needs a restart.',
        renderTitle: '④ After start',
        renderHint: 'These travel in the request JSON, like a ComfyUI node widget: change and render, no restart.',
        start: 'Start', stop: 'Stop', restart: 'Restart',
        starting: 'Starting… (loading weights into VRAM)',
        running: 'Running', stopped: 'Stopped',
        envTitle: 'Environment', envHint: 'Checks engine, GPU, runtimes and weights.', envRun: 'Re-check', probe: 'Checking…',
        weightsTitle: 'Weights', weightsHint: 'The full manifest: required items plus optional extras (speed LoRAs, the INT8 reference checkpoint, the FP16 VAE). The workbench lists the required ones only. Resumable downloads into <root>/<subdir>/<file>.', modelsDir: 'Models root',
        downloadMissing: 'Download required', downloadSelected: 'Download selected',
        outputsTitle: 'Outputs', outputsHint: 'Rendered files. Preview, open the folder, or delete.',
        logsTitle: 'Logs', logsHint: 'Tail of tela serve stdout/stderr — start failures explain themselves here.',
        prompt: 'Prompt', promptPh: 'Describe the shot: subject, motion, camera, light.',
        refs: 'References', refsPh: 'One absolute path per line (image or video).',
        refsPick: 'Add files…', generate: 'Generate', generating: 'Generating…', result: 'Result',
        engineTitle: 'Install engine', engineHint: 'Fetch the Windows release and unpack it.',
        engineCheck: 'Check latest', engineInstall: 'Download & install',
        cmd: 'Equivalent command line', cmdHint: 'Exactly what the panel runs.',
        save: 'Save', saved: 'Saved', savedRestart: 'Saved — restart to apply launch flags.',
        advanced: 'advanced', noWeight: 'No weight manifest', empty: 'Nothing here yet.',
        copy: 'Copy', copied: 'Copied', delete: 'Delete', openDir: 'Open folder', refresh: 'Refresh',
        noServer: 'Server is not running: start it above before ② has any effect.',
        loadFail: 'Load failed',
      },
    };

    /* --------------------------------------------------------------- styling */

    const C = {
      bgBase: 'var(--dsw-alias-bg-base,#ffffff)',
      bgLayer1: 'var(--dsw-alias-bg-layer-1,#f7f8fa)',
      bgLayer2: 'var(--dsw-alias-bg-layer-2,#eef0f4)',
      border: 'var(--dsw-alias-border-l2,#d9dee6)',
      label: 'var(--dsw-alias-label-primary,#1f2328)',
      label2: 'var(--dsw-alias-label-secondary,#5c6570)',
      label3: 'var(--dsw-alias-label-tertiary,#8b93a1)',
      hover: 'var(--dsw-alias-interactive-bg-hover,#2631480f)',
      brand: 'var(--dsw-alias-brand-primary,#4f6ef7)',
      warn: 'var(--dsw-alias-state-warn-primary,#d98f0b)',
      success: 'var(--dsw-alias-state-success-primary,#1a9c5b)',
      error: 'var(--dsw-alias-state-error-primary,#d64545)',
      radius: 'var(--dsw-radius-sm,8px)',
      radiusMd: 'var(--dsw-radius-md,12px)',
      mono: 'ui-monospace,SFMono-Regular,Consolas,monospace',
    };

    const S = {
      // 宿主的面板槽位是 `display:flex; flex-direction:column; min-height:0`
      // 的定高容器，外层 frame 还带 `overflow:hidden`。之前这里用 minHeight:'100%'
      // 撑不开高度，内容一超高就被直接裁掉——既没有滚动条、滚轮也滚不动，
      // 屏幕外的启动参数根本够不着。必须显式 height:100% + minHeight:0 +
      // overflowY:auto，让滚动发生在面板内部。
      panel: {
        padding: '20px 24px 40px', background: C.bgBase, color: C.label, fontFamily: 'inherit', fontSize: 13,
        height: '100%', minHeight: 0, flex: '1 1 auto', overflowY: 'auto', overflowX: 'hidden',
        boxSizing: 'border-box',
      },
      h1: { fontSize: 19, fontWeight: 650, margin: '0 0 4px' },
      sub: { color: C.label2, fontSize: 12.5, margin: '0 0 16px', lineHeight: 1.6 },
      tabs: { display: 'flex', gap: 4, borderBottom: `1px solid ${C.border}`, marginBottom: 18, flexWrap: 'wrap' },
      tab: (on) => ({
        padding: '8px 14px', cursor: 'pointer', fontSize: 13, background: 'transparent',
        border: 'none', borderBottom: `2px solid ${on ? C.brand : 'transparent'}`,
        color: on ? C.brand : C.label2, fontWeight: on ? 600 : 400,
      }),
      card: { border: `1px solid ${C.border}`, borderRadius: C.radiusMd, background: C.bgLayer1, padding: '14px 16px', marginBottom: 14 },
      cardHead: { display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 12, marginBottom: 8 },
      h2: { fontSize: 14.5, fontWeight: 650, margin: 0 },
      hint: { color: C.label2, fontSize: 12, lineHeight: 1.65, margin: '0 0 12px' },
      groupHead: { fontSize: 12, fontWeight: 600, color: C.label3, letterSpacing: '.04em', margin: '14px 0 8px', textTransform: 'uppercase' },
      field: { marginBottom: 12 },
      fieldRow: { display: 'grid', gridTemplateColumns: '210px 1fr', gap: 12, alignItems: 'start' },
      fieldLabel: { fontSize: 12.5, color: C.label, fontWeight: 550, paddingTop: 6, display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' },
      desc: { fontSize: 11.5, color: C.label2, lineHeight: 1.6, margin: '5px 0 0' },
      flag: { fontFamily: C.mono, fontSize: 10.5, color: C.label3, background: C.bgLayer2, padding: '1px 5px', borderRadius: 4, whiteSpace: 'nowrap' },
      input: { width: '100%', boxSizing: 'border-box', padding: '6px 9px', fontSize: 12.5, color: C.label, background: C.bgBase, border: `1px solid ${C.border}`, borderRadius: C.radius, outline: '2px solid transparent', outlineOffset: 1 },
      textarea: { width: '100%', boxSizing: 'border-box', padding: '8px 10px', fontSize: 12.5, lineHeight: 1.6, color: C.label, background: C.bgBase, border: `1px solid ${C.border}`, borderRadius: C.radius, resize: 'vertical', outline: '2px solid transparent', outlineOffset: 1, fontFamily: 'inherit' },
      btn: (kind) => {
        const base = { padding: '7px 14px', fontSize: 12.5, fontWeight: 600, borderRadius: C.radius, cursor: 'pointer', border: '1px solid transparent', outline: '2px solid transparent', outlineOffset: 1 };
        if (kind === 'primary') return { ...base, background: C.brand, color: '#fff' };
        if (kind === 'danger') return { ...base, background: 'transparent', color: C.error, borderColor: C.error };
        if (kind === 'ghost') return { ...base, background: 'transparent', color: C.label2, borderColor: C.border };
        return { ...base, background: C.bgLayer2, color: C.label, borderColor: C.border };
      },
      divider: {
        display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap',
        padding: '12px 16px', margin: '18px 0 4px', borderRadius: C.radiusMd,
        background: C.bgLayer2, border: `1px solid ${C.border}`,
        position: 'relative',
      },
      badge: (tone) => ({
        display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11.5, fontWeight: 600,
        padding: '2px 8px', borderRadius: 999,
        color: tone === 'ok' ? C.success : tone === 'bad' ? C.error : tone === 'warn' ? C.warn : C.label2,
        background: C.bgLayer2, border: `1px solid ${C.border}`,
      }),
      code: { fontFamily: C.mono, fontSize: 11.5, background: C.bgLayer2, padding: '8px 10px', borderRadius: C.radius, whiteSpace: 'pre-wrap', wordBreak: 'break-all', color: C.label, lineHeight: 1.55 },
      table: { width: '100%', borderCollapse: 'collapse', fontSize: 12 },
      th: { textAlign: 'left', padding: '6px 8px', color: C.label3, fontWeight: 600, borderBottom: `1px solid ${C.border}`, fontSize: 11.5 },
      td: { padding: '7px 8px', borderBottom: `1px solid ${C.border}`, verticalAlign: 'top' },
    };

    const onFocus = (e) => { try { e.target.style.outlineColor = C.brand; } catch { /* noop */ } };
    const onBlur = (e) => { try { e.target.style.outlineColor = 'transparent'; } catch { /* noop */ } };
    const focusable = { onFocus, onBlur };

    /* ------------------------------------------------------------------- api */

    /** Prefix-aware path (never root-absolute); keeps the query string. */
    function api(path) {
      const relative = String(path).replace(/^\/+/, '');
      if (typeof document === 'undefined') return '/' + relative;
      try {
        const u = new URL(relative, document.baseURI);
        return u.pathname + u.search;
      } catch { return '/' + relative; }
    }

    const getJSON = async (path) => {
      const res = await fetch(api(path), { credentials: 'same-origin' });
      if (!res.ok) throw new Error(`${res.status} ${path}`);
      return res.json();
    };

    const postJSON = async (path, body) => {
      const res = await fetch(api(path), {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body ?? {}),
      });
      const text = await res.text();
      let data;
      try { data = text === '' ? {} : JSON.parse(text); } catch { data = { error: text }; }
      if (!res.ok) throw new Error(data?.error ?? `${res.status} ${path}`);
      return data;
    };

    const fmtGB = (gb) => (gb >= 1 ? `${gb.toFixed(2)} GB` : `${Math.round(gb * 1024)} MB`);
    const fmtBytes = (n) => {
      if (!n) return '—';
      const u = ['B', 'KB', 'MB', 'GB', 'TB'];
      let v = n; let i = 0;
      while (v >= 1024 && i < u.length - 1) { v /= 1024; i += 1; }
      return `${v.toFixed(v >= 100 || i === 0 ? 0 : 1)} ${u[i]}`;
    };
    const fmtMs = (ms) => {
      if (!ms || ms < 0) return '—';
      const s = Math.round(ms / 1000);
      if (s < 60) return `${s} s`;
      const m = Math.floor(s / 60);
      if (m < 60) return `${m} 分 ${s % 60} 秒`;
      return `${Math.floor(m / 60)} 时 ${m % 60} 分`;
    };
    const fmtTime = (ts) => {
      if (!ts) return '—';
      const d = new Date(ts);
      const p = (n) => String(n).padStart(2, '0');
      return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
    };

    /* ------------------------------------------------------------- primitives */

    function Field({ spec, value, onChange, disabled }) {
      const v = value === undefined || value === null ? (spec.def ?? '') : value;
      let control;
      if (spec.kind === 'select') {
        const options = spec.options ?? [];
        // A value that is not in the option list (e.g. a checkpoint that has
        // since been deleted) would silently render as the first option; keep
        // it visible as an explicit "missing" entry instead.
        const has = options.includes(v) || options.includes(String(v));
        control = h('select', {
          value: String(v ?? ''), disabled, ...focusable,
          onChange: (e) => onChange(e.target.value),
          style: { ...S.input, cursor: disabled ? 'default' : 'pointer' },
        },
        !has && v !== '' ? h('option', { value: String(v) }, `${v}（清单里没有）`) : null,
        options.map((o) => h('option', { key: o, value: o }, o === '' ? '（不指定）' : o)));
      } else if (spec.kind === 'bool') {
        control = h('input', {
          type: 'checkbox', checked: Boolean(v), disabled, ...focusable,
          onChange: (e) => onChange(e.target.checked),
        });
      } else if (spec.kind === 'list') {
        const text = Array.isArray(v) ? v.join('\n') : String(v ?? '');
        control = h('textarea', {
          rows: 3, value: text, disabled, ...focusable, placeholder: '一行一个',
          onChange: (e) => onChange(e.target.value.split('\n').map((s) => s.trim()).filter((s) => s !== '')),
          style: S.textarea,
        });
      } else if (spec.kind === 'password') {
        control = h('input', {
          type: 'password', value: String(v ?? ''), disabled, ...focusable, autoComplete: 'off',
          onChange: (e) => onChange(e.target.value), style: S.input,
        });
      } else if (spec.kind === 'number') {
        control = h('input', {
          type: 'number', value: String(v ?? ''), disabled, ...focusable,
          min: spec.min, max: spec.max, step: spec.step ?? '1',
          onChange: (e) => onChange(e.target.value === '' ? '' : Number(e.target.value)),
          style: { ...S.input, maxWidth: 180 },
        });
      } else {
        control = h('input', {
          type: 'text', value: String(v ?? ''), disabled, ...focusable,
          onChange: (e) => onChange(e.target.value), style: S.input,
        });
      }

      return h('div', { style: S.field },
        h('div', { style: S.fieldRow },
          h('div', { style: S.fieldLabel },
            h('span', null, spec.label),
            spec.flag ? h('span', { style: S.flag, title: '映射到的命令行参数' }, spec.flag) : null,
            spec.field ? h('span', { style: S.flag, title: '映射到的 JSON 字段' }, spec.field) : null,
            spec.unit ? h('span', { style: S.flag }, spec.unit) : null),
          h('div', null, control, spec.desc ? h('p', { style: S.desc }, spec.desc) : null)));
    }

    function Row({ children, style }) {
      return h('div', { style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', ...(style ?? {}) } }, children);
    }

    function Empty({ text }) {
      return h('div', { style: { padding: '18px 0', color: C.label3, fontSize: 12.5 } }, text);
    }

    function Badge({ tone, children }) {
      return h('span', { style: S.badge(tone) }, children);
    }

    /* -------------------------------------------------------------- tab: 生成 */

    function LaunchSection({ meta, launch, running, onChange, disabled }) {
      const groups = meta?.groups ?? [];
      const byGroup = useMemo(() => {
        const map = new Map();
        for (const spec of meta?.params ?? []) {
          const g = spec.group ?? '其他';
          if (!map.has(g)) map.set(g, []);
          map.get(g).push(spec);
        }
        return map;
      }, [meta]);

      const order = groups.length > 0 ? groups.filter((g) => byGroup.has(g)) : [...byGroup.keys()];
      const rest = [...byGroup.keys()].filter((g) => !order.includes(g));

      return h('div', null,
        ...[...order, ...rest].map((group) => h('div', { key: group },
          h('div', { style: S.groupHead }, group),
          byGroup.get(group).map((spec) => {
            // The checkpoint dropdown is filled from the live engine probe, not
            // from the static catalogue: option lists are data, not defaults.
            const spec2 = spec.key === 'checkpoint'
              ? { ...spec, options: ['', ...(meta?.checkpoints ?? [])] }
              : spec;
            return h(Field, {
              key: spec.key, spec: spec2,
              value: launch?.[spec.key],
              disabled: disabled || runningAndLocked(spec, running),
              onChange: (v) => onChange({ [spec.key]: v }),
            });
          }))));
    }

    // Launch flags are frozen while serving; the panel greys them out rather
    // than letting the user type into a control that cannot take effect.
    function runningAndLocked(_spec, running) { return Boolean(running); }

    function StartBar({ t, status, busy, onStart, onStop, cmd, port, onPort }) {
      const running = Boolean(status?.running);
      return h('div', { style: S.divider },
        h('div', { style: { display: 'flex', flexDirection: 'column', gap: 2, minWidth: 210 } },
          h('div', { style: { fontSize: 13.5, fontWeight: 650, display: 'flex', alignItems: 'center', gap: 8 } },
            running ? Badge({ tone: 'ok', children: t('running') }) : Badge({ tone: 'bad', children: t('stopped') }),
            running ? h('span', { style: { fontFamily: C.mono, fontSize: 11.5, color: C.label2 } }, `${status.baseUrl} · pid ${status.pid}`) : null),
          running
            ? h('span', { style: { fontSize: 11.5, color: C.label2 } }, `已运行 ${fmtMs(status.uptimeMs)}`)
            : h('span', { style: { fontSize: 11.5, color: C.label2 } }, `等价的命令行见下方「${t('cmd')}」`)),
        h(Row, { style: { marginLeft: 'auto' } },
          !running ? h('label', { style: { fontSize: 11.5, color: C.label2, display: 'flex', alignItems: 'center', gap: 6 } },
            '端口',
            h('input', {
              type: 'number', value: String(port ?? 8765), min: 1, max: 65535, ...focusable,
              onChange: (e) => onPort(Number(e.target.value)),
              style: { ...S.input, width: 90, maxWidth: 90 },
            })) : null,
          !running
            ? h('button', { type: 'button', disabled: busy, onClick: onStart, style: { ...S.btn('primary'), opacity: busy ? 0.6 : 1, ...focusable } }, busy ? t('starting') : t('start'))
            : h('button', { type: 'button', disabled: busy, onClick: onStop, style: { ...S.btn('danger'), ...focusable } }, busy ? '…' : t('stop'))));
    }

    function RenderSection({ meta, render, onChange, running }) {
      const byKey = useMemo(() => {
        const map = new Map();
        for (const spec of meta?.params ?? []) map.set(spec.key, spec);
        return map;
      }, [meta]);
      const order = meta?.params ?? [];
      return h('div', null,
        running ? null : h('div', { style: { ...S.card, borderColor: C.warn, background: C.bgBase } },
          h('div', { style: { fontSize: 12, color: C.warn } }, '服务未运行。这些参数可以照常填，但要点上面的「启动服务」之后生成才会成功。')),
        order.map((spec) => h(Field, {
          key: spec.key, spec, value: render?.[spec.key], onChange: (v) => onChange({ [spec.key]: v }),
        })));
    }

    /* --------------------------------------------------- shared: 环境检查卡 */

    /**
     * The check table without its own card wrapper: the workbench uses it as
     * step ① and the Environment tab uses it as the whole page, so the markup
     * must not assume which container it sits in.
     */
    function EnvChecks({ t, env, busy, onProbe }) {
      const checks = env?.checks ?? [];
      const required = checks.filter((c) => c.required);
      const bad = required.filter((c) => !c.ok);
      return h('div', { style: S.card },
        h('div', { style: S.cardHead },
          h('h2', { style: S.h2 }, t('envTitle')),
          h(Row, null,
            h('button', { type: 'button', onClick: onProbe, disabled: busy, style: { ...S.btn('ghost'), ...focusable } },
              busy ? t('probe') : t('envRun')))),
        h('p', { style: S.hint }, t('envHint')),
        env === undefined
          ? h(Empty, { text: busy ? t('probe') : '点「重新体检」逐项检查本机是否具备运行条件；下面的引擎与权重也照此补齐。' })
          : h('div', null,
            h('div', { style: { marginBottom: 12, display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' } },
              bad.length === 0
                ? Badge({ tone: 'ok', children: `${t('stepEnvOk')}（${required.length}/${required.length}）` })
                : Badge({ tone: 'bad', children: `${bad.length} 项${t('stepEnvBad')}` }),
              env.probedAt ? h('span', { style: { fontSize: 11.5, color: C.label3 } }, `体检时间 ${fmtTime(env.probedAt)}`) : null),
            h('table', { style: S.table },
              h('thead', null, h('tr', null,
                h('th', { style: S.th }, '检查项'),
                h('th', { style: { ...S.th, width: 70 } }, '状态'),
                h('th', { style: S.th }, '详情'))),
              h('tbody', null, checks.map((c) => h('tr', { key: c.id },
                h('td', { style: S.td },
                  h('div', { style: { fontWeight: 550 } }, c.title, c.required ? null
                    : h('span', { style: { color: C.label3, fontSize: 10.5, marginLeft: 6 } }, '可选')),
                  c.hint ? h('div', { style: { fontSize: 11, color: C.warn, marginTop: 3, lineHeight: 1.5 } }, c.hint) : null),
                h('td', { style: S.td }, h(Badge, { tone: c.ok ? 'ok' : 'bad' }, c.ok ? '通过' : '未通过')),
                h('td', { style: { ...S.td, fontFamily: C.mono, fontSize: 11.5, color: C.label2 } }, c.detail ?? '—')))))));
    }

    /* --------------------------------------------------- shared: 引擎安装卡 */

    function EngineInstall({ t, settings, onSettings, engineRelease, onCheckRelease, onInstall, variants }) {
      const variant = settings?.engineVariant ?? 'cu134';
      const destDir = settings?.engineDir ?? '';
      const choices = variants && variants.length > 0
        ? variants
        : [{ id: 'cu134', label: 'cu134 — CUDA 13.4' }, { id: 'cu128', label: 'cu128 — CUDA 12.8' }];
      return h('div', { style: S.card },
        h('div', { style: S.cardHead },
          h('h2', { style: S.h2 }, t('engineTitle')),
          h(Row, null,
            h('button', { type: 'button', onClick: onCheckRelease, style: { ...S.btn('ghost'), ...focusable } }, t('engineCheck')))),
        h('p', { style: S.hint }, t('engineHint')),
        engineRelease
          ? h('div', { style: { fontSize: 12, marginBottom: 10 } },
            engineRelease.ok
              ? h('div', null,
                h('div', { style: { marginBottom: 6 } }, `最新版本 ${engineRelease.tag} · 发布于 ${fmtTime(Date.parse(engineRelease.publishedAt))}`),
                (engineRelease.assets ?? []).map((a) => h('div', { key: a.name, style: { fontFamily: C.mono, fontSize: 11.5, color: C.label2 } }, `${a.name} · ${fmtBytes(a.size)}`)))
              : h('div', { style: { color: C.error } }, engineRelease.error))
          : null,
        h('div', { style: S.field },
          h('div', { style: S.fieldRow },
            h('div', { style: S.fieldLabel }, '安装目录'),
            h('div', null,
              h('input', {
                type: 'text', value: destDir, ...focusable,
                onChange: (e) => onSettings({ engineDir: e.target.value }),
                placeholder: 'D:\\ComfyUI\\tela', style: S.input,
              }),
              h('p', { style: S.desc }, '引擎本体（tela.exe）放哪。目录必须是空的或不存在；装完解压出 bin\\tela.exe，并自动写回「引擎目录」设置。')))),
        h('div', { style: S.field },
          h('div', { style: S.fieldRow },
            h('div', { style: S.fieldLabel }, 'CUDA 变体'),
            h('div', null,
              h('select', {
                value: variant, ...focusable,
                onChange: (e) => onSettings({ engineVariant: e.target.value }),
                style: { ...S.input, maxWidth: 380 },
              }, choices.map((v) => h('option', { key: v.id ?? v, value: v.id ?? v }, v.label ?? v.id ?? v))),
              h('p', { style: S.desc }, '按驱动支持的 CUDA 版本挑。选错会在启动时直接报 CUDA 初始化失败——先跑一次环境体检看驱动版本。')))),
        h(Row, null,
          h('button', {
            type: 'button', style: { ...S.btn('primary'), ...focusable },
            onClick: () => onInstall({ destDir, variant }),
          }, t('engineInstall'))),
        h('p', { style: S.desc }, '来源是 GitHub release 的 Windows 压缩包。国内直连失败时会走镜像；下载可断点续传。'));
    }

    /* --------------------------------------------------- shared: 下载进度条 */

    function Transfers({ transfers, title }) {
      if (!transfers || transfers.length === 0) return null;
      return h('div', { style: { marginTop: 12 } },
        h('div', { style: S.groupHead }, title ?? '下载进度'),
        transfers.map((job) => h('div', { key: job.id, style: { marginBottom: 8 } },
          h(Row, null,
            h('span', { style: { fontSize: 12, minWidth: 230 } }, job.label),
            h(Badge, { tone: job.status === 'done' ? 'ok' : job.status === 'failed' ? 'bad' : 'warn' }, job.status),
            h('span', { style: { fontSize: 11.5, color: C.label2 } },
              `${fmtBytes(job.receivedBytes)} / ${fmtBytes(job.totalBytes)}${job.speedBps ? ` · ${fmtBytes(job.speedBps)}/s` : ''}`)),
          h('div', { style: { height: 4, background: C.bgLayer2, borderRadius: 2, overflow: 'hidden', marginTop: 4 } },
            h('div', {
              style: {
                height: '100%', background: job.status === 'failed' ? C.error : C.brand,
                width: `${job.totalBytes > 0 ? Math.min(100, (job.receivedBytes / job.totalBytes) * 100) : 0}%`,
                transition: 'width .3s',
              },
            })),
          job.error ? h('div', { style: { fontSize: 11, color: C.error, marginTop: 3 } }, job.error) : null,
          job.note ? h('div', { style: { fontSize: 11, color: C.label3, marginTop: 3 } }, job.note) : null)));
    }

    /* --------------------------------------------------- shared: 权重清单卡 */

    /**
     * Weight manifest + directory pickers + download buttons. Used as step ①
     * of the workbench and as the whole Weights tab, hence `showDirFields`:
     * the workbench already prints the roots in a compact row above.
     */
    /**
     * A weight entry is satisfied when the file itself is present, or — for
     * entries in an alternative `group` (the three DiT checkpoints are one
     * requirement, not three) — when some sibling in the group is present.
     * Without this the panel would ask for two more 11 GB downloads on a
     * machine that can already generate.
     */
    function sat(w) { return w.group ? Boolean(w.groupSatisfied) : Boolean(w.present); }
    function missingRequiredOf(items) { return items.filter((w) => w.required && !sat(w)); }

    function WeightsCard({ t, weights, settings, onSettings, onDownload, transfers, busy, compact }) {
      const [picked, setPicked] = useState([]);
      const items = weights?.weights ?? [];
      const missingRequired = missingRequiredOf(items);
      const toggle = (id) => setPicked((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));

      return h('div', { style: S.card },
        h('div', { style: S.cardHead },
          h('h2', { style: S.h2 }, t('weightsTitle')),
          h(Row, null,
            h('button', {
              type: 'button', disabled: busy || missingRequired.length === 0, ...focusable,
              onClick: () => onDownload(missingRequired.map((w) => w.id)),
              style: { ...S.btn('primary'), opacity: missingRequired.length === 0 ? 0.55 : 1 },
            }, `${t('downloadMissing')}（${missingRequired.length}）`),
            h('button', {
              type: 'button', disabled: busy || picked.length === 0, ...focusable,
              onClick: () => onDownload(picked),
              style: { ...S.btn(), opacity: picked.length === 0 ? 0.55 : 1 },
            }, `${t('downloadSelected')}（${picked.length}）`))),
        h('p', { style: S.hint }, t('weightsHint')),
        h('div', { style: S.field },
          h('div', { style: S.fieldLabel }, t('modelsDir')),
          h('input', {
            type: 'text', value: settings?.modelsDir ?? '', ...focusable,
            onChange: (e) => onSettings({ modelsDir: e.target.value }),
            placeholder: 'D:\\models', style: S.input,
          }),
          h('p', { style: S.desc }, compact
            ? '下载目标根目录。已经有一份权重的话把这里指过去即可，扫描结果会立刻变成「就位」。'
            : '下载目标根目录。tela 会在此目录下按 diffusion_models / text_encoders / vae / loras 分文件夹查找。')),
        h('div', { style: S.field },
          h('div', { style: S.fieldLabel }, '复用 ComfyUI 模型'),
          h('input', {
            type: 'text', value: settings?.comfyuiModelsDir ?? '', ...focusable,
            onChange: (e) => onSettings({ comfyuiModelsDir: e.target.value }),
            placeholder: 'D:\\ComfyUI\\ComfyUI_ROB4501\\ComfyUI\\models', style: S.input,
          }),
          h('p', { style: S.desc }, '可选。填了之后引擎会把第二个根目录也纳入查找（COMFYUI_MODELS）：ComfyUI 里已有的 MiniMax-H3 权重不用再下一遍。')),
        items.length === 0 ? h(Empty, { text: t('noWeight') }) : h('table', { style: S.table },
          h('thead', null, h('tr', null,
            h('th', { style: { ...S.th, width: 28 } }, ''),
            h('th', { style: S.th }, '权重'),
            h('th', { style: { ...S.th, width: 78 } }, '大小'),
            h('th', { style: { ...S.th, width: 70 } }, '状态'),
            h('th', { style: S.th }, '说明'))),
          h('tbody', null, items.map((w) => h('tr', { key: w.id },
            h('td', { style: S.td },
              !w.present ? h('input', {
                type: 'checkbox', checked: picked.includes(w.id), ...focusable,
                onChange: () => toggle(w.id),
              }) : null),
            h('td', { style: S.td },
              h('div', { style: { fontWeight: 550 } }, w.label,
                w.required ? h('span', { style: { color: C.label3, fontSize: 10.5, marginLeft: 6 } }, w.required && w.group && !w.present ? '必需（同类择一）' : '必需') : null),
              h('div', { style: { fontFamily: C.mono, fontSize: 10.5, color: C.label3, marginTop: 2, wordBreak: 'break-all' } },
                w.foundName ? `已用：${w.dir}/${w.foundName}` : `${w.dir}/${String(w.path).split('/').pop()}`)),
            h('td', { style: { ...S.td, fontFamily: C.mono, fontSize: 11.5 } }, fmtGB(w.sizeGb)),
            h('td', { style: S.td }, w.present
              ? h(Badge, { tone: 'ok' }, '就位')
              : (w.group && w.groupSatisfied
                ? h(Badge, { tone: 'idle' }, '同类已就位')
                : h(Badge, { tone: 'warn' }, '缺失'))),
            h('td', { style: { ...S.td, fontSize: 11.5, color: C.label2, lineHeight: 1.55 } }, w.note))))),
        h(Transfers, { transfers }));
    }

    /* --------------------------------------------------------- step ①: 环境组 */

    /**
     * The top block of the workbench: what must exist before Start can work.
     * Probe table + engine install + weight manifest + module/other downloads,
     * each with its own directory field, because "already installed somewhere
     * else on this machine" is the normal case, not the exception.
     */
    function StepEnvironment({ t, env, weights, settings, transfers, busy, onProbe, onSettings, onCheckRelease, onInstall, onDownload, engineRelease, variants }) {
      const checks = env?.checks ?? [];
      const required = checks.filter((c) => c.required);
      const bad = required.filter((c) => !c.ok);
      return h('div', { style: S.card },
        h('div', { style: S.cardHead },
          h('h2', { style: S.h2 }, t('stepEnv')),
          h(Row, null,
            env === undefined ? null
              : (bad.length === 0
                ? Badge({ tone: 'ok', children: t('stepEnvOk') })
                : Badge({ tone: 'bad', children: `${bad.length}/${required.length} ${t('stepEnvBad')}` })),
            h('button', { type: 'button', onClick: onProbe, disabled: busy.probe, style: { ...S.btn('ghost'), ...focusable } },
              busy.probe ? t('probe') : t('envRun')))),
        h('p', { style: S.hint }, t('stepEnvHint')),

        // --- 1a: the checks themselves
        env === undefined
          ? h(Empty, { text: busy.probe ? t('probe') : '还没体检。点右上角「重新体检」逐项检查。' })
          : h('div', { style: { marginBottom: 16 } },
            h('table', { style: S.table },
              h('thead', null, h('tr', null,
                h('th', { style: S.th }, '检查项'),
                h('th', { style: { ...S.th, width: 70 } }, '状态'),
                h('th', { style: S.th }, '详情'))),
              h('tbody', null, checks.map((c) => h('tr', { key: c.id },
                h('td', { style: S.td },
                  h('div', { style: { fontWeight: 550 } }, c.title, c.required ? null
                    : h('span', { style: { color: C.label3, fontSize: 10.5, marginLeft: 6 } }, '可选')),
                  c.hint ? h('div', { style: { fontSize: 11, color: C.warn, marginTop: 3, lineHeight: 1.5 } }, c.hint) : null),
                h('td', { style: S.td }, h(Badge, { tone: c.ok ? 'ok' : 'bad' }, c.ok ? '通过' : '未通过')),
                h('td', { style: { ...S.td, fontFamily: C.mono, fontSize: 11.5, color: C.label2 } }, c.detail ?? '—')))))),

        // --- 1b: engine binary
        h('div', { style: S.groupHead }, t('engineInline')),
        h('div', { style: S.field },
          h('div', { style: S.fieldRow },
            h('div', { style: S.fieldLabel }, '引擎目录'),
            h('div', null,
              h('input', {
                type: 'text', value: settings?.engineDir ?? '', ...focusable,
                onChange: (e) => onSettings({ engineDir: e.target.value }),
                placeholder: 'D:\\ComfyUI\\tela', style: S.input,
              }),
              h('p', { style: S.desc }, '引擎本体所在目录（含 bin\\tela.exe）。已有就填路径，没有就把下面的安装目录填成空目录再点安装。')))),
        engineRelease
          ? h('div', { style: { fontSize: 12, marginBottom: 8 } },
            engineRelease.ok
              ? h('div', { style: { fontFamily: C.mono, fontSize: 11.5, color: C.label2 } },
                `最新 release ${engineRelease.tag} · ${(engineRelease.assets ?? []).map((a) => `${a.name} ${fmtBytes(a.size)}`).join(' · ')}`)
              : h('div', { style: { color: C.error } }, engineRelease.error))
          : null,
        h('div', { style: S.field },
          h('div', { style: S.fieldRow },
            h('div', { style: S.fieldLabel }, '安装到'),
            h('div', null,
              h(Row, null,
                h('input', {
                  type: 'text', value: settings?.engineDir ?? '', ...focusable,
                  onChange: (e) => onSettings({ engineDir: e.target.value }),
                  placeholder: 'D:\\ComfyUI\\tela', style: { ...S.input, flex: '1 1 300px' },
                }),
                h('select', {
                  value: settings?.engineVariant ?? 'cu134', ...focusable,
                  onChange: (e) => onSettings({ engineVariant: e.target.value }),
                  style: { ...S.input, width: 170, flex: '0 0 auto' },
                }, (variants && variants.length > 0 ? variants
                  : [{ id: 'cu134', label: 'cu134' }, { id: 'cu128', label: 'cu128' }])
                  .map((v) => h('option', { key: v.id ?? v, value: v.id ?? v }, v.label ?? v.id ?? v))),
                h('button', { type: 'button', onClick: onCheckRelease, style: { ...S.btn('ghost'), ...focusable } }, '查版本'),
                h('button', {
                  type: 'button', ...focusable,
                  onClick: () => onInstall({ destDir: settings?.engineDir ?? '', variant: settings?.engineVariant ?? 'cu134' }),
                  style: S.btn('primary'),
                }, '下载并安装'))),
              h('p', { style: S.desc }, '目标目录必须为空或不存在。装完自动把路径写回上面的「引擎目录」。'))),

        // --- 1c: weights and modules
        h('div', { style: S.groupHead }, t('weightsInline')),
        h('div', { style: S.field },
          h('div', { style: S.fieldRow },
            h('div', { style: S.fieldLabel }, '权重根目录'),
            h('div', null,
              h('input', {
                type: 'text', value: settings?.modelsDir ?? '', ...focusable,
                onChange: (e) => onSettings({ modelsDir: e.target.value }),
                placeholder: 'D:\\models', style: S.input,
              }),
              h('p', { style: S.desc }, '下载目标根目录；已有权重指到这里就会显示「就位」。下面按 diffusion_models / text_encoders / vae / loras 分子目录。')))),
        h('div', { style: S.field },
          h('div', { style: S.fieldRow },
            h('div', { style: S.fieldLabel }, '复用 ComfyUI 模型'),
            h('div', null,
              h('input', {
                type: 'text', value: settings?.comfyuiModelsDir ?? '', ...focusable,
                onChange: (e) => onSettings({ comfyuiModelsDir: e.target.value }),
                placeholder: 'D:\\ComfyUI\\ComfyUI_ROB4501\\ComfyUI\\models', style: S.input,
              }),
              h('p', { style: S.desc }, '可选。第二个查找根目录（COMFYUI_MODELS）：ComfyUI 里已有的同一批权重不必再下一遍。')))),
        h('p', { style: { ...S.desc, margin: '0 0 10px' } }, t('weightsMoreHint')),
        h(WeightTable, {
          t, weights, busy: busy.download, requiredOnly: true,
          onDownload, onRefreshWeights: () => onProbe(),
        }),
        h(Transfers, { transfers }));
    }

    /**
     * The manifest table. Step ① renders it in `requiredOnly` mode: the
     * workbench is about "can this machine run at all", so the optional LoRAs,
     * the INT8 oracle and the FP16 VAE duplicate belong in the Weights tab,
     * not here. The Weights tab renders the same table unfiltered, so the two
     * views can never drift apart in wording or behaviour.
     */
    function WeightTable({ t, weights, busy, onDownload, onRefreshWeights, requiredOnly }) {
      const [picked, setPicked] = useState([]);
      const all = weights?.weights ?? [];
      const items = requiredOnly ? all.filter((w) => w.required) : all;
      const missingRequired = missingRequiredOf(items);
      const toggle = (id) => setPicked((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
      return h('div', null,
        h(Row, { style: { marginBottom: 8 } },
          h('button', {
            type: 'button', disabled: busy || missingRequired.length === 0, ...focusable,
            onClick: () => onDownload(missingRequired.map((w) => w.id)),
            style: { ...S.btn('primary'), opacity: missingRequired.length === 0 ? 0.55 : 1 },
          }, `${t('downloadMissing')}（${missingRequired.length}）`),
          h('button', {
            type: 'button', disabled: busy || picked.length === 0, ...focusable,
            onClick: () => onDownload(picked),
            style: { ...S.btn(), opacity: picked.length === 0 ? 0.55 : 1 },
          }, `${t('downloadSelected')}（${picked.length}）`),
          h('button', { type: 'button', onClick: onRefreshWeights, style: { ...S.btn('ghost'), ...focusable } }, '重新扫描')),
        items.length === 0 ? h(Empty, { text: t('noWeight') }) : h('table', { style: S.table },
          h('thead', null, h('tr', null,
            h('th', { style: { ...S.th, width: 28 } }, ''),
            h('th', { style: S.th }, '权重'),
            h('th', { style: { ...S.th, width: 78 } }, '大小'),
            h('th', { style: { ...S.th, width: 70 } }, '状态'),
            h('th', { style: S.th }, '说明'))),
          h('tbody', null, items.map((w) => h('tr', { key: w.id },
            h('td', { style: S.td },
              !sat(w) ? h('input', {
                type: 'checkbox', checked: picked.includes(w.id), ...focusable,
                onChange: () => toggle(w.id),
              }) : null),
            h('td', { style: S.td },
              h('div', { style: { fontWeight: 550 } }, w.label, w.required
                ? h('span', { style: { color: C.label3, fontSize: 10.5, marginLeft: 6 } }, w.group && !w.present ? '必需（同类择一）' : '必需') : null),
              h('div', { style: { fontFamily: C.mono, fontSize: 10.5, color: C.label3, marginTop: 2, wordBreak: 'break-all' } },
                w.foundName ? `已用：${w.dir}/${w.foundName}` : `${w.dir}/${String(w.path).split('/').pop()}`)),
            h('td', { style: { ...S.td, fontFamily: C.mono, fontSize: 11.5 } }, fmtGB(w.sizeGb)),
            h('td', { style: S.td }, w.present
              ? h(Badge, { tone: 'ok' }, '就位')
              : (w.group && w.groupSatisfied ? h(Badge, { tone: 'idle' }, '同类已就位') : h(Badge, { tone: 'warn' }, '缺失'))),
            h('td', { style: { ...S.td, fontSize: 11.5, color: C.label2, lineHeight: 1.55 } }, w.note))))));
    }

    /* -------------------------------------------------------------- tab: 体检 */

    function EnvTab({ t, env, busy, onProbe, settings, onSettings, onInstall, engineRelease, onCheckRelease, transfers, variants }) {
      return h('div', null,
        h(EnvChecks, { t, env, busy, onProbe }),
        h(EngineInstall, { t, settings, onSettings, engineRelease, onCheckRelease, onInstall, variants }),
        h(Transfers, { transfers }));
    }

    /* -------------------------------------------------------------- tab: 权重 */

    function WeightsTab({ t, weights, settings, onSettings, onDownload, transfers, busy }) {
      return h('div', null,
        h(WeightsCard, { t, weights, settings, onSettings, onDownload, transfers, busy }));
    }


    /* -------------------------------------------------------------- tab: 输出 */

    function OutputsTab({ t, outputs, onRefresh, onDelete, onOpenDir, onCopy }) {
      const files = outputs?.files ?? [];
      return h('div', { style: S.card },
        h('div', { style: S.cardHead },
          h('h2', { style: S.h2 }, t('outputsTitle')),
          h(Row, null,
            h('button', { type: 'button', onClick: onRefresh, style: { ...S.btn('ghost'), ...focusable } }, t('refresh')),
            h('button', { type: 'button', onClick: onOpenDir, style: { ...S.btn('ghost'), ...focusable } }, t('openDir')))),
        h('p', { style: S.hint }, t('outputsHint')),
        h('div', { style: { ...S.code, marginBottom: 12 } }, outputs?.dir ?? '—'),
        files.length === 0 ? h(Empty, { text: t('empty') }) : h('table', { style: S.table },
          h('thead', null, h('tr', null,
            h('th', { style: S.th }, '文件'),
            h('th', { style: { ...S.th, width: 90 } }, '大小'),
            h('th', { style: { ...S.th, width: 170 } }, '时间'),
            h('th', { style: { ...S.th, width: 150 } }, '操作'))),
          h('tbody', null, files.map((f) => h('tr', { key: f.path },
            h('td', { style: S.td }, h('span', { style: { fontFamily: C.mono, fontSize: 11.5 } }, f.name)),
            h('td', { style: { ...S.td, fontFamily: C.mono, fontSize: 11.5 } }, fmtBytes(f.bytes)),
            h('td', { style: { ...S.td, fontSize: 11.5, color: C.label2 } }, fmtTime(f.modified)),
            h('td', { style: S.td }, h(Row, null,
              h('button', { type: 'button', onClick: () => onCopy(f.path), style: { ...S.btn('ghost'), ...focusable, padding: '4px 9px' } }, t('copy')),
              h('button', { type: 'button', onClick: () => onDelete(f.path), style: { ...S.btn('danger'), ...focusable, padding: '4px 9px', fontSize: 11.5 } }, t('delete')))))))));
    }

    /* -------------------------------------------------------------- tab: 日志 */

    function LogsTab({ t, status, jobs, onRefresh }) {
      const logs = status?.logs ?? [];
      const recent = jobs ?? [];
      return h('div', null,
        h('div', { style: S.card },
          h('div', { style: S.cardHead },
            h('h2', { style: S.h2 }, t('logsTitle')),
            h(Row, null,
              h('button', { type: 'button', onClick: onRefresh, style: { ...S.btn('ghost'), ...focusable } }, t('refresh')))),
          h('p', { style: S.hint }, t('logsHint')),
          logs.length === 0
            ? h(Empty, { text: '还没有日志。启动服务后这里会实时填充。' })
            : h('div', {
              style: {
                ...S.code, maxHeight: 340, overflow: 'auto', fontSize: 11,
                color: C.label2, lineHeight: 1.5, whiteSpace: 'pre-wrap',
              },
            }, logs.join('\n'))),
        h('div', { style: S.card },
          h('h2', { style: { ...S.h2, marginBottom: 10 } }, '最近任务'),
          recent.length === 0
            ? h(Empty, { text: '还没有渲染任务。' })
            : h('table', { style: S.table },
              h('thead', null,
                h('tr', null,
                  h('th', { style: S.th }, '提示词'),
                  h('th', { style: { ...S.th, width: 66 } }, '类型'),
                  h('th', { style: { ...S.th, width: 78 } }, '状态'),
                  h('th', { style: { ...S.th, width: 170 } }, '开始'),
                  h('th', { style: { ...S.th, width: 84 } }, '耗时'))),
              h('tbody', null,
                recent.map((j) => h('tr', { key: j.id },
                  h('td', { style: S.td },
                    h('div', { style: { fontSize: 12, maxWidth: 420, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, j.prompt),
                    j.error ? h('div', { style: { fontSize: 11, color: C.error, marginTop: 2 } }, j.error) : null),
                  h('td', { style: { ...S.td, fontSize: 11.5 } }, j.mode),
                  h('td', { style: S.td }, h(Badge, { tone: j.status === 'done' ? 'ok' : j.status === 'failed' ? 'bad' : 'warn' }, j.status)),
                  h('td', { style: { ...S.td, fontSize: 11.5, color: C.label2 } }, fmtTime(j.createdAt)),
                  h('td', { style: { ...S.td, fontSize: 11.5 } }, j.startedAt && j.finishedAt ? fmtMs(j.finishedAt - j.startedAt) : '—')))))));
    }

    /* ------------------------------------------------------------------ panel */

    function Panel({ t }) {
      const [tab, setTab] = useState('render');
      const [meta, setMeta] = useState(undefined);
      const [state, setState] = useState(undefined);
      const [env, setEnv] = useState(undefined);
      const [weights, setWeights] = useState(undefined);
      const [outputs, setOutputs] = useState(undefined);
      const [engineRelease, setEngineRelease] = useState(undefined);
      const [launch, setLaunch] = useState({});
      const [render, setRender] = useState({});
      const [prompt, setPrompt] = useState('');
      const [refsText, setRefsText] = useState('');
      const [busy, setBusy] = useState({ probe: false, start: false, download: false, gen: false, save: false });
      const [toast, setToast] = useState('');
      const [error, setError] = useState('');
      const [result, setResult] = useState(undefined);
      const fileInput = useRef(null);
      const toastTimer = useRef(undefined);

      const flash = useCallback((text) => {
        setToast(text);
        if (toastTimer.current) clearTimeout(toastTimer.current);
        toastTimer.current = setTimeout(() => setToast(''), 3200);
      }, []);

      const loadMeta = useCallback(async () => {
        try {
          const data = await getJSON(`${API}/meta`);
          setMeta(data);
          setLaunch(data.settings?.launch ?? {});
          setRender(data.settings?.render ?? {});
          setPrompt(data.settings?.lastPrompt ?? '');
        } catch (e) { setError(String(e?.message ?? e)); }
      }, []);

      const loadState = useCallback(async () => {
        try {
          const data = await getJSON(`${API}/state`);
          setState(data);
          return data;
        } catch { return undefined; }
      }, []);

      const loadWeights = useCallback(async (refresh) => {
        try { setWeights(await getJSON(`${API}/weights${refresh ? '?refresh=1' : ''}`)); }
        catch (e) { setError(String(e?.message ?? e)); }
      }, []);

      const loadOutputs = useCallback(async () => {
        try { setOutputs(await getJSON(`${API}/outputs`)); } catch { /* ignore */ }
      }, []);

      const probe = useCallback(async () => {
        setBusy((b) => ({ ...b, probe: true }));
        try { setEnv(await getJSON(`${API}/env`)); } catch (e) { setError(String(e?.message ?? e)); }
        finally { setBusy((b) => ({ ...b, probe: false })); }
      }, []);

      useEffect(() => { loadMeta(); }, [loadMeta]);

      // Poll while the panel is open: the server, transfers and jobs all change
      // without a user gesture, so a static snapshot would go stale at once.
      useEffect(() => {
        let alive = true;
        const tick = async () => {
          if (!alive) return;
          const data = await loadState();
          if (!alive) return;
          if (data?.jobs?.[0]?.status === 'done' && result === undefined) {
            const out = data.jobs[0].outputs;
            if (out && out.length > 0) setResult(out[0]);
          }
        };
        tick();
        const timer = setInterval(tick, 2500);
        return () => { alive = false; clearInterval(timer); };
      }, [loadState]); // eslint-disable-line react-hooks/exhaustive-deps

      useEffect(() => () => { if (toastTimer.current) clearTimeout(toastTimer.current); }, []);

      const saveSettings = useCallback(async (patch) => {
        try {
          const data = await postJSON(`${API}/settings`, { patch });
          if (data.settings) {
            setLaunch(data.settings.launch ?? {});
            setRender(data.settings.render ?? {});
          }
          if (data.settings) setState((s) => (s ? { ...s, settings: data.settings } : s));
          flash(data.restartRequired ? t('savedRestart') : t('saved'));
        } catch (e) { setError(String(e?.message ?? e)); }
      }, [flash, t]);

      const changeLaunch = useCallback((patch) => {
        setLaunch((prev) => {
          const next = { ...prev, ...patch };
          // Persist immediately: these are saved settings, not form state that
          // should be lost if the user closes the panel to go check something.
          saveSettings({ launch: next });
          return next;
        });
      }, [saveSettings]);

      const changeRender = useCallback((patch) => {
        setRender((prev) => {
          const next = { ...prev, ...patch };
          saveSettings({ render: next });
          return next;
        });
      }, [saveSettings]);

      const start = useCallback(async () => {
        setBusy((b) => ({ ...b, start: true }));
        setError('');
        try {
          const data = await postJSON(`${API}/tela/start`, {});
          if (data.ok) flash('服务已启动');
          else setError(`${data.error ?? '启动失败'}${data.hint ? ` — ${data.hint}` : ''}`);
          await loadState();
        } catch (e) { setError(String(e?.message ?? e)); }
        finally { setBusy((b) => ({ ...b, start: false })); }
      }, [flash, loadState]);

      const stop = useCallback(async () => {
        setBusy((b) => ({ ...b, start: true }));
        try { await postJSON(`${API}/tela/stop`, {}); await loadState(); }
        catch (e) { setError(String(e?.message ?? e)); }
        finally { setBusy((b) => ({ ...b, start: false })); }
      }, [loadState]);

      const generate = useCallback(async () => {
        if (prompt.trim() === '') { setError('提示词不能为空'); return; }
        setBusy((b) => ({ ...b, gen: true }));
        setError('');
        setResult(undefined);
        try {
          const refs = refsText.split('\n').map((s) => s.trim()).filter((s) => s !== '');
          const data = await postJSON(`${API}/generate`, { prompt, render, refs });
          if (!data.ok) setError(data.error ?? '提交失败');
          await loadState();
        } catch (e) { setError(String(e?.message ?? e)); }
        finally { setBusy((b) => ({ ...b, gen: false })); }
      }, [prompt, refsText, render, loadState]);

      const uploadRefs = useCallback(async (fileList) => {
        const files = Array.from(fileList ?? []);
        const added = [];
        for (const file of files) {
          try {
            const res = await fetch(`${api(`${API}/upload`)}?name=${encodeURIComponent(file.name)}`, {
              method: 'POST', credentials: 'same-origin', body: file,
            });
            const data = await res.json();
            if (data?.path) added.push(data.path);
          } catch { /* skip this file */ }
        }
        if (added.length > 0) {
          setRefsText((prev) => [prev.trim(), ...added].filter((s) => s !== '').join('\n'));
        }
        if (fileInput.current) fileInput.current.value = '';
      }, []);

      // Derived state used by both the callbacks below and the layout: declared
      // before the callbacks so their dependency arrays can read it without
      // hitting the temporal dead zone.
      const status = state?.server;
      const running = Boolean(status?.running);
      const transfers = state?.transfers ?? [];
      const settings = state?.settings ?? meta?.settings ?? {};
      const launchMeta = useMemo(() => ({
        params: meta?.launch?.params ?? [],
        groups: meta?.launch?.groups ?? [],
        checkpoints: (meta?.checkpoints ?? []),
      }), [meta]);
      const renderMeta = useMemo(() => ({ params: meta?.render?.params ?? [] }), [meta]);
      // CUDA variants are advertised by the server (schema.js ENGINE_VARIANTS),
      // so the select is filled from data instead of a hard-coded pair.
      const variants = meta?.engines?.variants ?? [];

      const downloadWeights = useCallback(async (ids) => {
        if (!ids || ids.length === 0) return;
        setBusy((b) => ({ ...b, download: true }));
        try {
          await postJSON(`${API}/weights/download`, { ids, modelsDir: settings.modelsDir });
          flash(`已排队下载 ${ids.length} 项`);
        } catch (e) { setError(String(e?.message ?? e)); }
        finally { setBusy((b) => ({ ...b, download: false })); }
      }, [settings.modelsDir, flash]);

      const checkRelease = useCallback(async () => {
        try { setEngineRelease(await getJSON(`${API}/engine/release`)); }
        catch (e) { setEngineRelease({ ok: false, error: String(e?.message ?? e) }); }
      }, []);

      const installEngine = useCallback(async (o) => {
        try {
          await postJSON(`${API}/engine/install`, o);
          flash('已开始下载引擎，进度见下方');
          setEnv(undefined);
        } catch (e) { setError(String(e?.message ?? e)); }
      }, [flash]);

      // The checkpoint list comes from the engine probe (live), so fetch it once
      // the panel opens — the static catalogue cannot know what is on disk.
      useEffect(() => {
        let alive = true;
        (async () => {
          try {
            const data = await getJSON(`${API}/models`);
            if (!alive) return;
            if (data.ok) {
              const names = (data.checkpoints ?? []).map((c) => (typeof c === 'string' ? c : c.name)).filter(Boolean);
              setMeta((prev) => (prev ? { ...prev, checkpoints: names } : prev));
            }
          } catch { /* engine may not be installed yet */ }
        })();
        return () => { alive = false; };
      }, []);

      useEffect(() => {
        if (tab === 'weights' && weights === undefined) loadWeights(false);
        if (tab === 'outputs' && outputs === undefined) loadOutputs();
        if (tab === 'env' && env === undefined) probe();
      }, [tab, weights, outputs, env, loadWeights, loadOutputs, probe]);

      const tabs = [
        ['render', t('tabRender')],
        ['env', t('tabEnv')],
        ['weights', t('tabWeights')],
        ['outputs', t('tabOutputs')],
        ['logs', t('tabLogs')],
      ];

      const latestJob = (state?.jobs ?? [])[0];
      const activeJob = latestJob && (latestJob.status === 'running' || latestJob.status === 'queued') ? latestJob : undefined;

      return h('div', { style: S.panel },
        h('h1', { style: S.h1 }, t('title')),
        h('p', { style: S.sub }, t('subtitle')),

        h('div', { style: S.tabs }, tabs.map(([id, label]) => h('button', {
          key: id, type: 'button', onClick: () => setTab(id), style: { ...S.tab(tab === id), ...focusable },
        }, label))),

        error ? h('div', {
          style: { ...S.card, borderColor: C.error, marginBottom: 12, display: 'flex', gap: 10, alignItems: 'start' },
        },
        h('div', { style: { flex: 1, fontSize: 12, color: C.error, lineHeight: 1.6, wordBreak: 'break-word' } }, error),
        h('button', { type: 'button', onClick: () => setError(''), style: { ...S.btn('ghost'), ...focusable, padding: '3px 9px' } }, '×')) : null,

        toast ? h('div', {
          style: {
            ...S.card, borderColor: C.success, marginBottom: 12, fontSize: 12, color: C.success,
            position: 'sticky', top: 8, zIndex: 5,
          },
        }, toast) : null,

        /* ------------------------------------------------------- 生成 tab */
        tab === 'render' ? h('div', null,
          // ① environment: probe + engine + weights, each with its own directory
          h(StepEnvironment, {
            t, env, weights, settings, transfers,
            busy: { probe: busy.probe, download: busy.download },
            onProbe: probe,
            onSettings: (patch) => saveSettings(patch),
            onCheckRelease: checkRelease,
            onInstall: installEngine,
            onDownload: downloadWeights,
            engineRelease,
            variants,
          }),

          // ② before start
          h('div', { style: { ...S.card, marginTop: 14 } },
            h('h2', { style: { ...S.h2, marginBottom: 6 } }, t('launchTitle'),
              running ? h('span', { style: { marginLeft: 8, fontSize: 11.5, color: C.warn, fontWeight: 500 } }, '已启动，以下参数已锁定') : null),
            h('p', { style: S.hint }, t('launchHint')),
            h(LaunchSection, {
              meta: launchMeta, launch, running,
              onChange: changeLaunch,
            })),

          // ③ the divider: the start button sits between the two halves
          h(StartBar, {
            t, status, busy: busy.start, onStart: start, onStop: stop,
            port: launch.port, onPort: (v) => changeLaunch({ port: v }),
          }),

          // ④ after start
          h('div', { style: { ...S.card, marginTop: 14 } },
            h('h2', { style: { ...S.h2, marginBottom: 6 } }, t('renderTitle')),
            h('p', { style: S.hint }, t('renderHint')),
            h(RenderSection, { meta: renderMeta, render, running, onChange: changeRender })),

          // ⑤ prompt
          h('div', { style: { ...S.card, marginTop: 14 } },
            h('div', { style: S.groupHead }, t('stepPrompt')),
            h('textarea', {
              rows: 4, value: prompt, ...focusable, placeholder: t('promptPh'),
              onChange: (e) => setPrompt(e.target.value), style: S.textarea,
            })),

          // ⑥ reference material
          h('div', { style: { ...S.card, marginTop: 14 } },
            h('div', { style: S.groupHead }, t('stepRefs')),
            h(Row, { style: { marginBottom: 6 } },
              h('button', {
                type: 'button', onClick: () => fileInput.current?.click(),
                style: { ...S.btn('ghost'), ...focusable, padding: '3px 9px', fontSize: 11.5 },
              }, t('refsPick')),
              h('input', {
                ref: fileInput, type: 'file', multiple: true, style: { display: 'none' },
                onChange: (e) => uploadRefs(e.target.files),
              }),
              activeJob ? h('span', { style: { fontSize: 12, color: C.label2 } },
                `进行中：${activeJob.progress ?? 0}% · ${activeJob.mode}`) : null),
            h('textarea', {
              rows: 3, value: refsText, ...focusable, placeholder: t('refsPh'),
              onChange: (e) => setRefsText(e.target.value), style: S.textarea,
            }),
            h('p', { style: S.desc }, '一行一个：图片或视频的绝对路径。Ref2VA 权重下这里是「参考视频」；留空就是用纯文本生成。也可以直接粘贴路径，「添加文件…」会把文件复制到插件的 uploads 目录再把服务端路径填进来（引擎只认本机路径）。'),
            h(Row, { style: { marginTop: 12 } },
              h('button', {
                type: 'button', disabled: busy.gen || !running, onClick: generate,
                style: { ...S.btn('primary'), opacity: busy.gen || !running ? 0.6 : 1, ...focusable },
              }, busy.gen ? t('generating') : t('generate')),
              h('span', { style: { fontSize: 11.5, color: C.label3, marginLeft: 'auto' } }, `输出目录 ${state?.outputsDir ?? '—'}`))),

          // result
          result ? h('div', { style: { ...S.card, marginTop: 14 } },
            h('h2', { style: { ...S.h2, marginBottom: 10 } }, t('result')),
            result.kind === 'video' || /\.mp4$/i.test(result.path)
              ? h('video', {
                src: `${api(`${API}/media`)}?path=${encodeURIComponent(result.path)}`,
                controls: true, style: { width: '100%', maxHeight: 420, borderRadius: C.radius, background: '#000' },
              })
              : result.kind === 'image' || /\.(png|jpe?g|webp)$/i.test(result.path)
                ? h('img', {
                  src: `${api(`${API}/media`)}?path=${encodeURIComponent(result.path)}`,
                  style: { width: '100%', maxHeight: 420, objectFit: 'contain', borderRadius: C.radius },
                })
                : null,
            h('div', { style: { ...S.code, marginTop: 8 } }, result.path)) : null,

          // the equivalent command line — always visible, because "what exactly
          // will be launched" is the only way to debug a flag hypothesis
          h('div', { style: { ...S.card, marginTop: 14 } },
            h('div', { style: S.cardHead },
              h('h2', { style: S.h2 }, t('cmd')),
              h(Row, null, h('button', {
                type: 'button', style: { ...S.btn('ghost'), ...focusable, padding: '4px 10px' },
                onClick: async () => {
                  try { await navigator.clipboard.writeText(state?.command?.line ?? ''); flash(t('copied')); }
                  catch { flash('复制失败'); }
                },
              }, t('copy')))),
            h('p', { style: S.hint }, t('cmdHint')),
            h('div', { style: S.code }, state?.command?.line ?? '—'))) : null,

        /* ---------------------------------------------------------- 体检 tab */
        tab === 'env' ? h(EnvTab, {
          t, env, busy: busy.probe, onProbe: probe,
          settings, onSettings: (patch) => saveSettings(patch),
          engineRelease, onCheckRelease: checkRelease, onInstall: installEngine,
          transfers, variants,
        }) : null,

        /* ---------------------------------------------------------- 权重 tab */
        tab === 'weights' ? h(WeightsTab, {
          t, weights, settings, transfers, busy: busy.download,
          onSettings: (patch) => saveSettings(patch),
          onDownload: downloadWeights,
        }) : null,

        /* ---------------------------------------------------------- 输出 tab */
        tab === 'outputs' ? h(OutputsTab, {
          t, outputs, onRefresh: loadOutputs,
          onDelete: async (path) => {
            try { await postJSON(`${API}/outputs/delete`, { path }); await loadOutputs(); }
            catch (e) { setError(String(e?.message ?? e)); }
          },
          onOpenDir: async () => {
            try { await postJSON(`${API}/open-output-dir`, {}); }
            catch (e) { setError(String(e?.message ?? e)); }
          },
          onCopy: async (text) => {
            try { await navigator.clipboard.writeText(text); flash(t('copied')); }
            catch { flash('复制失败'); }
          },
        }) : null,

        /* ---------------------------------------------------------- 日志 tab */
        tab === 'logs' ? h(LogsTab, {
          t, status, jobs: state?.jobs, onRefresh: loadState,
        }) : null);
    }

    /* -------------------------------------------------------------- sidebar */

    function TelaIcon({ size = 16 }) {
      return h('svg', {
        width: size, height: size, viewBox: '0 0 16 16', fill: 'none',
        'aria-hidden': 'true', style: { display: 'block' },
      },
      h('rect', { x: 1.4, y: 2.6, width: 13.2, height: 10.8, rx: 2.2, stroke: 'currentColor', strokeWidth: 1.3 }),
      h('path', { d: 'M6.3 6.1 L10.4 8.0 L6.3 9.9 Z', fill: 'currentColor' }));
    }

    /* ------------------------------------------------------------ registration */

    return {
      inject: ['slots', 'locale', 'theme'],
      apply(ctx) {
        let t = (k) => k;
        let layout;
        if (ctx.locale && typeof ctx.locale.register === 'function' && typeof ctx.locale.bind === 'function') {
          ctx.effect(() => ctx.locale.register(NS, DICT), 'dsh-tela: dictionaries');
          t = ctx.locale.bind(NS);
        }
        try { ctx.inject(['layout'], (scoped) => { layout = scoped.layout; }); } catch { /* optional */ }

        ctx.effect(() => {
          const offs = [];
          // `main` and `sidebar.panellist` are declared lazily by the layout
          // owner, so a bare register() at apply time is silently dropped.
          // ctx.slots.inject(name, () => register(...)) is the supported form.
          try {
            offs.push(ctx.slots.inject('main', () => ctx.slots.register({
              name: 'main', key: PANEL_ID, locale: NS, inject: () => ({ t }),
            }, () => h(Panel, { t }))));
          } catch (e) { console.warn('[dsh-tela] main panel registration failed:', e?.message); }
          try {
            offs.push(ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
              name: 'sidebar.panellist', id: PANEL_ID, order: 6, label: () => t('nav'), locale: NS,
            }, (owner = {}) => h(TelaIcon, { size: owner.size ?? 16 }))));
          } catch (e) { console.warn('[dsh-tela] sidebar row unavailable:', e?.message); }

          return () => {
            for (const off of offs) { if (typeof off === 'function') { try { off(); } catch { /* noop */ } } }
            try {
              if (layout?.panelInfo?.getSnapshot?.().activePanelId === PANEL_ID) layout.selectPanel?.(null);
            } catch { /* noop */ }
          };
        }, 'dsh-tela: workbench panel');
      },
    };
  },
});
