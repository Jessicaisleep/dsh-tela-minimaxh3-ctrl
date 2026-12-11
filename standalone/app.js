/**
 * TELA 工作台（独立版）— 前端逻辑，零依赖，不用构建。
 *
 * 功能与 DSH 面板一致，因为两边读的是同一套后端：
 *   /tela/api/meta / state / settings / env / models / weights / transfers
 *   /tela/api/engine/release / engine/install / tela/start / tela/stop / command
 *   /tela/api/generate / jobs / upload / media / outputs / outputs/delete
 *
 * 参数表不在这个文件里硬编码：全部来自 /meta 的 schema，与 lib/schema.js
 * 同源，所以后端加一个参数，这个页面会自动出现它。
 */

'use strict';

const API = '/tela/api';

/* ---------------------------------------------------------------- 工具函数 */

function h(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (key === 'html') node.innerHTML = value;
    else if (key === 'on') {
      for (const [event, fn] of Object.entries(value)) node.addEventListener(event, fn);
    } else if (key === 'style') {
      for (const [prop, val] of Object.entries(value)) node.style[prop] = val;
    } else if (key === 'value') {
      node.value = value;
    } else if (key in node && key !== 'list') {
      node[key] = value;
    } else {
      node.setAttribute(key, value);
    }
  }
  const list = Array.isArray(children) ? children : [children];
  for (const child of list) {
    if (child === undefined || child === null || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

const fmtBytes = (n) => {
  const v = Number(n) || 0;
  if (v < 1000) return `${v} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let x = v / 1000;
  let i = 0;
  while (x >= 1000 && i < units.length - 1) { x /= 1000; i += 1; }
  return `${x >= 100 ? x.toFixed(0) : x.toFixed(1)} ${units[i]}`;
};

const fmtGB = (gb) => {
  const v = Number(gb) || 0;
  return v >= 1 ? `${v.toFixed(1)} GB` : `${Math.round(v * 1000)} MB`;
};

const fmtMs = (ms) => {
  const v = Number(ms) || 0;
  if (v < 1000) return `${v} ms`;
  const s = v / 1000;
  if (s < 60) return `${s.toFixed(1)} s`;
  const m = s / 60;
  if (m < 60) return `${Math.floor(m)} 分 ${Math.round(s % 60)} 秒`;
  return `${Math.floor(m / 60)} 时 ${Math.round(m % 60)} 分`;
};

const fmtTime = (ts) => {
  if (!ts) return '';
  const d = new Date(ts);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
};

async function getJSON(path) {
  const res = await fetch(API + path, { credentials: 'same-origin' });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.ok === false) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

async function postJSON(path, body) {
  const res = await fetch(API + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    credentials: 'same-origin',
    body: JSON.stringify(body ?? {}),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.ok === false) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

/* -------------------------------------------------------------------- 状态 */

const S = {
  tab: 'render',
  meta: null,
  settings: { launch: {}, render: {} },
  server: {},
  env: null,
  weights: [],
  jobs: [],
  transfers: [],
  outputs: [],
  release: null,
  result: null,
  prompt: '',
  refs: '',
  selectedWeights: new Set(),
  busy: {},
  error: '',
  markers: {},       // checkpoint 等动态选项
  pollTimer: 0,
};

let toastTimer = 0;
function toast(text) {
  const box = document.getElementById('toast');
  if (!box) return;
  box.textContent = text;
  box.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => box.classList.remove('on'), 2600);
}

function fail(error) {
  S.error = String(error?.message ?? error);
  renderError();
  toast(S.error);
}

/* ---------------------------------------------------------------- 设置持久化 */

async function savePatch(patch) {
  try {
    const data = await postJSON('/settings', { patch });
    S.settings = data.settings ?? S.settings;
    if (data.restartRequired) toast(data.note || '启动参数已改，需要重启服务后生效。');
  } catch (error) { fail(error); }
}

function setLaunch(key, value) {
  S.settings.launch = { ...(S.settings.launch ?? {}), [key]: value };
  savePatch({ launch: { [key]: value } });
}

function setRender(key, value) {
  S.settings.render = { ...(S.settings.render ?? {}), [key]: value };
  savePatch({ render: { [key]: value } });
}

function setTop(key, value) {
  S.settings[key] = value;
  savePatch({ [key]: value });
  // 目录变了要重新扫描权重/环境，否则表里还是旧的
  if (key === 'modelsDir' || key === 'comfyuiModelsDir') loadWeights(true);
  if (key === 'engineDir') { loadEnv(); loadModels(); }
}

/* ------------------------------------------------------------------ 参数控件 */

function fieldControl(spec, value, onChange, disabled) {
  const kind = spec.kind ?? 'text';

  if (kind === 'bool') {
    const box = h('input', { type: 'checkbox', checked: Boolean(value), disabled });
    box.addEventListener('change', () => onChange(box.checked));
    return box;
  }

  if (kind === 'select') {
    const options = Array.isArray(spec.options) ? [...spec.options] : [];
    if (spec.free && typeof value === 'string' && value !== '' && !options.includes(value)) {
      options.push(value);
    }
    const sel = h('select', { disabled });
    for (const option of options) {
      const label = option === '' ? '（不指定）' : option;
      sel.append(h('option', { value: option, text: label, selected: String(option) === String(value ?? '') }));
    }
    if (!options.includes(String(value ?? '')) && value !== undefined && value !== null && value !== '') {
      sel.append(h('option', { value: String(value), text: `${value}（清单里没有）`, selected: true }));
    }
    sel.value = String(value ?? '');
    sel.addEventListener('change', () => onChange(sel.value));
    return sel;
  }

  if (kind === 'list') {
    const area = h('textarea', { rows: 3, disabled });
    area.value = Array.isArray(value) ? value.join('\n') : String(value ?? '');
    area.addEventListener('change', () => {
      const lines = area.value.split(/\r?\n/).map((x) => x.trim()).filter((x) => x !== '');
      onChange(lines);
    });
    return area;
  }

  if (kind === 'number') {
    const input = h('input', {
      type: 'number', disabled,
      min: spec.min ?? undefined, max: spec.max ?? undefined, step: spec.step ?? 'any',
      style: { maxWidth: '180px' },
    });
    input.value = value === undefined || value === null ? '' : String(value);
    input.addEventListener('change', () => {
      onChange(input.value === '' ? '' : Number(input.value));
    });
    return input;
  }

  if (kind === 'password') {
    const input = h('input', { type: 'password', disabled, placeholder: '（留空表示不校验）' });
    input.value = value === undefined || value === null ? '' : String(value);
    input.addEventListener('change', () => onChange(input.value));
    return input;
  }

  const input = h('input', { type: 'text', disabled });
  input.value = value === undefined || value === null ? '' : String(value);
  input.addEventListener('change', () => onChange(input.value));
  return input;
}

function fieldRow(spec, value, onChange, disabled) {
  const left = h('div', { class: 'field-label' }, [spec.label || spec.key]);
  if (spec.flag) left.append(h('span', { class: 'flag', text: spec.flag }));
  if (spec.unit) left.append(h('span', { class: 'flag', text: spec.unit }));

  const right = h('div', {}, [fieldControl(spec, value, onChange, disabled)]);
  if (spec.desc) right.append(h('div', { class: 'desc', text: spec.desc }));

  return h('div', { class: 'field' }, [h('div', { class: 'field-row' }, [left, right])]);
}

/* -------------------------------------------------------------------- 头部 */

function buildHeader() {
  const tabs = [
    ['render', '生成'],
    ['env', '环境检查'],
    ['weights', '权重与模块'],
    ['outputs', '输出'],
    ['logs', '日志'],
  ];
  const bar = h('div', { class: 'tabs' });
  for (const [id, label] of tabs) {
    const btn = h('button', {
      class: `tab${S.tab === id ? ' on' : ''}`, type: 'button',
      on: { click: () => { S.tab = id; syncTabs(); renderTab(); } },
    }, [label]);
    btn.dataset.tab = id;
    bar.append(btn);
  }
  return bar;
}

function syncTabs() {
  for (const btn of document.querySelectorAll('.tab')) {
    btn.classList.toggle('on', btn.dataset.tab === S.tab);
  }
}

/* ------------------------------------------------------------ ① 环境检查区 */

function envBadge() {
  const checks = S.env?.checks ?? [];
  const required = checks.filter((c) => c.required);
  const bad = required.filter((c) => !c.ok).length;
  if (!S.env) return h('span', { class: 'badge', text: '尚未体检' });
  if (bad === 0) return h('span', { class: 'badge ok', text: `必需项全部通过（${required.length}/${required.length}）` });
  return h('span', { class: 'badge warn', text: `${bad}/${required.length} 必需项未通过` });
}

function envTable(onlyRequired) {
  const checks = (S.env?.checks ?? []).filter((c) => !onlyRequired || c.required);
  if (checks.length === 0) return h('div', { class: 'empty', text: '还没有体检结果。点右侧「重新体检」。' });
  const rows = checks.map((c) => h('tr', {}, [
    h('td', {}, [c.title || c.id]),
    h('td', {}, [h('span', { class: `badge ${c.ok ? 'ok' : 'warn'}`, text: c.ok ? '通过' : (c.required ? '未通过' : '可忽略') })]),
    h('td', { class: 'mono' }, [c.detail ?? '']),
  ]));
  const table = h('table', {}, [
    h('thead', {}, [h('tr', {}, [h('th', {}, ['检查项']), h('th', {}, ['状态']), h('th', {}, ['详情'])])]),
    h('tbody', {}, rows),
  ]);
  const hints = checks.filter((c) => c.hint).map((c) => h('div', { class: 'hint warn', text: `${c.title}：${c.hint}` }));
  return h('div', {}, [table, ...hints]);
}

function buildEnvCard() {
  const probeBtn = h('button', {
    class: 'btn', type: 'button',
    on: {
      click: async () => {
        const btn = probeBtn;
        btn.disabled = true;
        btn.textContent = '体检中…';
        try {
          S.env = await getJSON('/env');
          renderTab();
        } catch (error) { fail(error); }
        finally { btn.disabled = false; btn.textContent = '重新体检'; }
      },
    },
  }, ['重新体检']);

  const head = h('div', { class: 'card-head' }, [
    h('h2', { class: 'h2', text: '① 运行环境检查' }),
    h('div', { class: 'spacer' }),
    envBadge(),
    S.env?.probedAt ? h('span', { class: 'hint', text: fmtTime(S.env.probedAt) }) : null,
    probeBtn,
  ]);

  return h('div', { class: 'card', id: 'env-card' }, [
    head,
    h('div', { class: 'hint', text: '引擎、显卡驱动、ffmpeg、VC++ 运行库、输出目录、必需权重——这几项任一项不通过，生成本身就会失败，所以放在最上面。' }),
    h('div', { style: { marginTop: '10px' } }, [envTable(false)]),
    h('div', { id: 'env-inline', style: { marginTop: '10px' } }),
  ]);
}

/* ------------------------------------------------------------ ② 引擎与权重 */

function engineCard() {
  const cfg = S.settings ?? {};
  const dirField = fieldRow(
    { key: 'engineDir', label: 'tela 引擎目录', desc: '包含 bin\\tela.exe 的目录。已装好的整合包可以直接指过去，不用重新下载。' },
    cfg.engineDir ?? '',
    (v) => { setTop('engineDir', v); },
    false,
  );

  const variants = S.meta?.engines?.variants ?? [];
  let variant = 'cu134';
  const vsel = h('select', { style: { width: '170px' } });
  for (const item of variants) vsel.append(h('option', { value: item.id, text: item.label, selected: item.id === variant }));
  vsel.addEventListener('change', () => { variant = vsel.value; });

  const rel = S.release;
  const relLine = rel
    ? h('div', { class: 'hint', text: `最新发布 ${rel.tag}（${fmtTime(Date.parse(rel.publishedAt))}）· ${(rel.assets ?? []).map((a) => `${a.name} ${fmtBytes(a.size)}`).join(' / ')}` })
    : h('div', { class: 'hint', text: '尚未查询发布信息。' });

  const btns = h('div', { class: 'row-inline' }, [
    h('button', {
      class: 'btn', type: 'button',
      on: {
        click: async () => {
          try { S.release = await getJSON('/engine/release'); renderTab(); }
          catch (error) { fail(error); }
        },
      },
    }, ['查版本']),
    vsel,
    h('button', {
      class: 'btn primary', type: 'button',
      on: {
        click: async () => {
          const dest = String(S.settings?.engineDir ?? '').trim();
          if (!dest) return toast('先在下面填一个绝对路径作为安装目录');
          try {
            await postJSON('/engine/install', { destDir: dest, variant });
            toast('已加入下载队列，进度看下方传输列表');
            poll();
          } catch (error) { fail(error); }
        },
      },
    }, ['下载并安装']),
  ]);

  return h('div', { class: 'card' }, [
    h('div', { class: 'card-head' }, [h('h2', { class: 'h2', text: '② 必要引擎' }), h('div', { class: 'spacer' })]),
    h('div', { class: 'hint', text: 'tela 本体（约 40 MB 单二进制）。装一次即可，之后只需指向它。' }),
    dirField,
    relLine,
    h('div', { style: { marginTop: '8px' } }, [btns]),
    h('div', { id: 'engine-transfers', style: { marginTop: '10px' } }),
  ]);
}

function sat(w) { return w.group ? Boolean(w.groupSatisfied) : Boolean(w.present); }
function missingRequiredOf(items) { return items.filter((w) => w.required && !sat(w)); }

function transferList(items) {
  if (!items || items.length === 0) return h('div', { class: 'empty', text: '没有进行中的传输。' });
  return h('div', {}, items.map((job) => {
    const total = Number(job.totalBytes) || 0;
    const received = Number(job.receivedBytes) || 0;
    const pct = total > 0 ? Math.min(100, Math.round((received / total) * 100)) : 0;
    const tone = job.status === 'failed' ? 'error' : job.status === 'done' ? 'ok' : 'brand';
    return h('div', { class: 'transfer' }, [
      h('div', { class: 'row-inline' }, [
        h('strong', { text: job.label ?? job.id }),
        h('span', { class: `badge ${tone}`, text: job.status }),
        h('span', { class: 'hint', text: `${fmtBytes(received)} / ${total ? fmtBytes(total) : '?'}${job.speedBps ? ` · ${fmtBytes(job.speedBps)}/s` : ''}` }),
      ]),
      h('div', { class: 'bar' }, [h('i', { style: { width: `${pct}%` } })]),
      job.error ? h('div', { class: 'hint warn', text: job.error }) : null,
      job.note ? h('div', { class: 'hint', text: job.note }) : null,
    ]);
  }));
}

function weightsTable(onlyRequired) {
  const all = S.weights ?? [];
  const rows = (onlyRequired ? all.filter((w) => w.required) : all);
  if (rows.length === 0) return h('div', { class: 'empty', text: '还没有扫描结果。' });

  const body = rows.map((w) => {
    const box = h('input', { type: 'checkbox', checked: S.selectedWeights.has(w.id) });
    box.addEventListener('change', () => {
      if (box.checked) S.selectedWeights.add(w.id); else S.selectedWeights.delete(w.id);
    });
    // 三态而不是两态：同组里另一项就位时，这一项仍是「没装」，只是不必装。
    // 用 sat() 判会把 FL2VA 这种没装的文件标成「就位」，所以这里按 present 判。
    const state = w.present
      ? h('span', { class: 'badge ok', text: '就位' })
      : (w.group && w.groupSatisfied
        ? h('span', { class: 'badge', text: '同类已就位，可不装' })
        : h('span', { class: 'badge warn', text: '缺失' }));
    return h('tr', {}, [
      h('td', {}, [box]),
      h('td', {}, [w.label ?? w.id, w.required ? h('span', { class: 'badge brand', text: '必需', style: { marginLeft: '6px' } }) : null]),
      h('td', { class: 'num' }, [fmtGB(w.sizeGb)]),
      h('td', {}, [state]),
      h('td', { class: 'hint', text: w.foundAt ?? w.note ?? '' }),
    ]);
  });

  return h('table', {}, [
    h('thead', {}, [h('tr', {}, [
      h('th', {}, ['']), h('th', {}, ['权重']), h('th', {}, ['大小']), h('th', {}, ['状态']), h('th', {}, ['说明']),
    ])]),
    h('tbody', {}, body),
  ]);
}

function weightsCard(inline) {
  const cfg = S.settings ?? {};
  const modelsField = fieldRow(
    { key: 'modelsDir', label: '权重根目录', desc: 'tela 自己的权重根，下载会写进这里。必须是绝对路径，目录结构为 <根>/vae、<根>/diffusion_models 等。' },
    cfg.modelsDir ?? '',
    (v) => setTop('modelsDir', v),
    false,
  );
  const comfyField = fieldRow(
    { key: 'comfyuiModelsDir', label: '复用 ComfyUI 模型', desc: '指向已有 ComfyUI 的 models 目录。填了之后，tela 会优先复用里面同名的 safetensors，省掉几十 GB 重复下载。' },
    cfg.comfyuiModelsDir ?? '',
    (v) => setTop('comfyuiModelsDir', v),
    false,
  );

  const missing = missingRequiredOf(S.weights ?? []);
  const btns = h('div', { class: 'row-inline' }, [
    h('button', {
      class: 'btn primary', type: 'button',
      on: {
        click: async () => {
          if (missing.length === 0) return toast('必需权重都已就位');
          try {
            await postJSON('/weights/download', { ids: missing.map((w) => w.id), modelsDir: S.settings?.modelsDir });
            toast(`已排队下载 ${missing.length} 项，进度看下方`);
            poll();
          } catch (error) { fail(error); }
        },
      },
    }, [`下载缺的必需项（${missing.length}）`]),
    h('button', {
      class: 'btn', type: 'button',
      on: {
        click: async () => {
          const ids = [...S.selectedWeights];
          if (ids.length === 0) return toast('先勾选要下载的项');
          try {
            await postJSON('/weights/download', { ids, modelsDir: S.settings?.modelsDir });
            toast(`已排队下载 ${ids.length} 项`);
            poll();
          } catch (error) { fail(error); }
        },
      },
    }, [`下载选中项（${S.selectedWeights.size}）`]),
    h('button', {
      class: 'btn', type: 'button',
      on: {
        click: async () => {
          try { await loadWeights(true); toast('已重新扫描'); }
          catch (error) { fail(error); }
        },
      },
    }, ['重新扫描']),
  ]);

  return h('div', { class: inline ? '' : 'card' }, [
    inline ? null : h('div', { class: 'card-head' }, [h('h2', { class: 'h2', text: '权重与模块' }), h('div', { class: 'spacer' })]),
    h('div', { class: 'hint', text: '必需的只有两项：视频 VAE 和任一主权重（DiT）。其余是可选模块，缺了不影响出片。' }),
    modelsField,
    comfyField,
    h('div', { style: { margin: '10px 0' } }, [btns]),
    weightsTable(Boolean(inline)),
    h('div', { id: 'weight-transfers', style: { marginTop: '10px' } }),
  ]);
}

/* ------------------------------------------------------- ③ 启动前 / 启动 / ④ */

function launchSection() {
  const meta = S.meta?.launch ?? {};
  const params = meta.params ?? [];
  const groups = meta.groups ?? [];
  const running = Boolean(S.server?.running);
  const latest = S.markers.checkpoints ?? [];

  const byGroup = new Map();
  for (const spec of params) {
    const g = spec.group ?? '其它';
    if (!byGroup.has(g)) byGroup.set(g, []);
    byGroup.get(g).push(spec);
  }
  const order = [...groups.filter((g) => byGroup.has(g)), ...[...byGroup.keys()].filter((g) => !groups.includes(g))];

  const nodes = [];
  if (running) {
    nodes.push(h('div', { class: 'hint warn', text: '服务正在运行：以下参数已锁定（它们决定权重加载与显存驻留方式，改了必须重启才生效）。要调就先点下面的「停止服务」。' }));
  }
  for (const group of order) {
    nodes.push(h('div', { class: 'group-head', text: group }));
    for (const spec of byGroup.get(group)) {
      let effective = spec;
      if (spec.key === 'checkpoint') {
        effective = { ...spec, options: ['', ...latest] };
      }
      nodes.push(fieldRow(effective, (S.settings.launch ?? {})[spec.key], (v) => setLaunch(spec.key, v), running));
    }
  }

  return h('div', { class: 'card' }, [
    h('div', { class: 'card-head' }, [
      h('h2', { class: 'h2', text: '④ 启动前参数（启动后写死）' }),
      h('div', { class: 'spacer' }),
      h('span', { class: 'badge', text: `${params.length} 项` }),
    ]),
    h('div', { class: 'hint', text: '这些是 tela serve 的启动参数，等价于命令行 flag。它们决定加载哪个权重、量化到多少位、显存怎么分配——一旦启动就固定，改任何一项都要重启服务。' }),
    h('div', { style: { marginTop: '10px' } }, nodes),
  ]);
}

function startBar() {
  const st = S.server ?? {};
  const running = Boolean(st.running);
  const portInput = h('input', {
    type: 'number', min: 1, max: 65535, style: { width: '90px' },
    disabled: running,
  });
  portInput.value = String(S.settings.launch?.port ?? 8765);
  portInput.addEventListener('change', () => setLaunch('port', Number(portInput.value)));

  const busyKey = running ? 'stop' : 'start';
  const btn = h('button', {
    class: `btn ${running ? 'danger' : 'primary'}`, type: 'button',
    on: {
      click: async () => {
        btn.disabled = true;
        const was = btn.textContent;
        btn.textContent = running ? '停止中…' : '启动中…（首次要加载权重，可能 1-3 分钟）';
        try {
          if (running) {
            await postJSON('/tela/stop');
            S.server = { ...S.server, running: false };
            toast('服务已停止');
          } else {
            const data = await postJSON('/tela/start');
            S.server = data.server ?? S.server;
            toast('服务已启动');
          }
          renderTab();
          poll();
        } catch (error) {
          fail(error);
        } finally {
          btn.disabled = false;
          btn.textContent = was;
        }
      },
    },
  }, [running ? '停止服务' : '启动服务']);

  const left = h('div', {}, [
    h('div', { class: 'row-inline' }, [
      h('span', { class: `badge ${running ? 'ok' : ''}`, text: running ? '运行中' : '未运行' }),
      running && st.pid ? h('span', { class: 'hint', text: `PID ${st.pid}` }) : null,
      running ? h('span', { class: 'hint', text: `已运行 ${fmtMs(st.uptimeMs)}` }) : null,
      st.baseUrl ? h('span', { class: 'hint mono', text: st.baseUrl }) : null,
    ]),
    st.lastError ? h('div', { class: 'hint warn', text: st.lastError }) : null,
  ]);

  const right = h('div', { class: 'row-inline' }, [
    running ? null : h('span', { class: 'hint', text: '端口' }),
    running ? null : portInput,
    btn,
  ]);

  return h('div', { class: 'divider', id: 'startbar' }, [
    h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '16px', flexWrap: 'wrap' } }, [
      h('div', {}, [
        h('div', { style: { fontSize: '12.5px', fontWeight: 600, marginBottom: '4px' } }, ['⑤ 启动 / 停止服务']),
        left,
      ]),
      right,
    ]),
  ]);
}

function renderSection() {
  const params = S.meta?.render?.params ?? [];
  const running = Boolean(S.server?.running);
  const nodes = [];
  if (!running) {
    nodes.push(h('div', { class: 'hint warn', text: '服务未运行。这些参数可以照常填，但要点上面的「启动服务」之后生成才会成功。' }));
  }
  for (const spec of params) {
    nodes.push(fieldRow(spec, (S.settings.render ?? {})[spec.key], (v) => setRender(spec.key, v), false));
  }
  return h('div', { class: 'card' }, [
    h('div', { class: 'card-head' }, [
      h('h2', { class: 'h2', text: '⑥ 启动后参数（每次生成可调）' }),
      h('div', { class: 'spacer' }),
      h('span', { class: 'badge', text: `${params.length} 项` }),
    ]),
    h('div', { class: 'hint', text: '这些是单次请求的字段，等价于 ComfyUI 节点上的控件：改完直接再点生成，不用重启、不重新加载权重。' }),
    h('div', { style: { marginTop: '10px' } }, nodes),
  ]);
}

/* ------------------------------------------------------ ⑥ 提示词与参考素材 */

function promptSection() {
  const promptArea = h('textarea', { rows: 4, placeholder: '描述你想要的画面、动作、镜头。参考图/视频的用途也在提示词里说清楚，例如「让图1的人物做图中的动作」。' });
  promptArea.value = S.prompt || S.settings.lastPrompt || '';
  promptArea.addEventListener('input', () => { S.prompt = promptArea.value; });

  const refsArea = h('textarea', { rows: 3, placeholder: '每行一个绝对路径。用下面的按钮选文件会自动填进来。' });
  refsArea.value = S.refs;
  refsArea.addEventListener('input', () => { S.refs = refsArea.value; });

  const fileInput = h('input', { type: 'file', multiple: true, style: { display: 'none' } });
  fileInput.addEventListener('change', async () => {
    const files = [...(fileInput.files ?? [])];
    if (files.length === 0) return;
    uploadLabel.textContent = `上传中… 0/${files.length}`;
    for (let i = 0; i < files.length; i += 1) {
      const file = files[i];
      try {
        const res = await fetch(`${API}/upload?name=${encodeURIComponent(file.name)}`, {
          method: 'POST',
          credentials: 'same-origin',
          body: file,
        });
        const data = await res.json();
        if (!res.ok || data.ok === false) throw new Error(data.error || `HTTP ${res.status}`);
        const lines = refsArea.value.split(/\r?\n/).filter((x) => x.trim() !== '');
        lines.push(data.path);
        refsArea.value = lines.join('\n');
        S.refs = refsArea.value;
      } catch (error) { fail(error); }
      uploadLabel.textContent = `上传中… ${i + 1}/${files.length}`;
    }
    uploadLabel.textContent = '添加文件…';
    fileInput.value = '';
  });

  const uploadLabel = h('button', {
    class: 'btn', type: 'button',
    on: { click: () => fileInput.click() },
  }, ['添加文件…']);

  const genBtn = h('button', {
    class: 'btn primary', type: 'button',
    on: {
      click: async () => {
        const prompt = (S.prompt || S.settings.lastPrompt || '').trim();
        if (prompt === '') return toast('提示词不能为空');
        if (!S.server?.running) return toast('先点上面的「启动服务」');
        genBtn.disabled = true;
        const was = genBtn.textContent;
        genBtn.textContent = '已提交…';
        try {
          const refs = refsArea.value.split(/\r?\n/).map((x) => x.trim()).filter((x) => x !== '');
          const data = await postJSON('/generate', { prompt, refs, render: S.settings.render });
          toast(`已提交任务 ${data.job?.id ?? ''}`);
          S.result = null;
          renderTab();
          poll();
        } catch (error) {
          fail(error);
        } finally {
          genBtn.disabled = false;
          genBtn.textContent = was;
        }
      },
    },
  }, ['生成']);

  return h('div', { class: 'card' }, [
    h('div', { class: 'group-head', text: '⑦ 提示词' }),
    promptArea,
    h('div', { class: 'group-head', text: '⑧ 参考图 / 参考视频' }),
    h('div', { class: 'row-inline', style: { marginBottom: '8px' } }, [uploadLabel, fileInput]),
    refsArea,
    h('div', { class: 'hint', text: '引擎只接受本机路径，所以上传的文件会先落到 data 目录下的 uploads，再把路径填进上面。也可以直接粘已有文件的绝对路径。' }),
    h('div', { class: 'row-inline', style: { marginTop: '12px' } }, [
      genBtn,
      h('span', { class: 'hint', text: `输出目录 ${S.meta?.outputsDir ?? ''}` }),
    ]),
  ]);
}

/* -------------------------------------------------------------------- 结果 */

function resultSection() {
  if (!S.result) return null;
  const src = `${API}/media?path=${encodeURIComponent(S.result.path)}`;
  const media = S.result.kind === 'video'
    ? h('video', { class: 'result-media', controls: true, src })
    : h('img', { class: 'result-media', src, alt: '生成结果' });
  return h('div', { class: 'card' }, [
    h('div', { class: 'card-head' }, [h('h2', { class: 'h2', text: '生成结果' }), h('div', { class: 'spacer' }), h('span', { class: 'hint mono', text: S.result.name ?? '' })]),
    media,
  ]);
}

function commandSection() {
  if (!S.command?.line) return null;
  const copy = h('button', {
    class: 'btn', type: 'button',
    on: {
      click: async () => {
        try { await navigator.clipboard.writeText(S.command.line); toast('已复制'); }
        catch { toast('复制失败，请手动选中'); }
      },
    },
  }, ['复制']);
  return h('div', { class: 'card' }, [
    h('div', { class: 'card-head' }, [h('h2', { class: 'h2', text: '等价的命令行' }), h('div', { class: 'spacer' }), copy]),
    h('div', { class: 'hint', text: '启动服务实际执行的就是这一行。排查「为什么这个参数没生效」时，直接拿它去终端跑最快。' }),
    h('pre', { class: 'code', text: S.command.line, style: { marginTop: '8px' } }),
  ]);
}

/* --------------------------------------------------------- 其它 tab 的页面 */

function outputsTab() {
  const rows = (S.outputs ?? []).map((file) => h('tr', {}, [
    h('td', { class: 'mono' }, [file.name]),
    h('td', { class: 'num' }, [fmtBytes(file.bytes)]),
    h('td', { class: 'num' }, [fmtTime(file.modified)]),
    h('td', {}, [
      h('div', { class: 'row-inline' }, [
        h('button', {
          class: 'btn ghost', type: 'button',
          on: { click: async () => { try { await navigator.clipboard.writeText(file.path); toast('路径已复制'); } catch { toast('复制失败'); } } },
        }, ['复制路径']),
        h('button', {
          class: 'btn ghost', type: 'button',
          on: {
            click: async () => {
              try { await postJSON('/outputs/delete', { path: file.path }); await loadOutputs(); renderTab(); }
              catch (error) { fail(error); }
            },
          },
        }, ['删除']),
      ]),
    ]),
  ]));

  return h('div', { class: 'card' }, [
    h('div', { class: 'card-head' }, [
      h('h2', { class: 'h2', text: '输出文件' }),
      h('div', { class: 'spacer' }),
      h('button', { class: 'btn', type: 'button', on: { click: async () => { await loadOutputs(); renderTab(); } } }, ['刷新']),
      h('button', { class: 'btn', type: 'button', on: { click: async () => { try { await postJSON('/open-output-dir'); } catch (error) { fail(error); } } } }, ['打开目录']),
    ]),
    h('div', { class: 'hint mono', text: S.meta?.outputsDir ?? '', style: { marginBottom: '10px' } }),
    rows.length === 0
      ? h('div', { class: 'empty', text: '还没有生成过文件。' })
      : h('table', {}, [
        h('thead', {}, [h('tr', {}, [h('th', {}, ['文件']), h('th', {}, ['大小']), h('th', {}, ['时间']), h('th', {}, ['操作'])])]),
        h('tbody', {}, rows),
      ]),
  ]);
}

function logsTab() {
  const jobs = (S.jobs ?? []).map((job) => h('tr', {}, [
    h('td', {}, [String(job.prompt ?? '').slice(0, 60)]),
    h('td', {}, [job.mode ?? 'video']),
    h('td', {}, [h('span', { class: `badge ${job.status === 'done' ? 'ok' : job.status === 'failed' ? 'error' : 'brand'}`, text: job.status })]),
    h('td', { class: 'num' }, [fmtTime(job.createdAt)]),
    h('td', { class: 'num' }, [job.finishedAt ? fmtMs(job.finishedAt - job.startedAt) : (job.progress ? `${job.progress}%` : '')]),
  ]));

  const logs = (S.server?.logs ?? []).join('\n');

  return h('div', {}, [
    h('div', { class: 'card' }, [
      h('div', { class: 'card-head' }, [h('h2', { class: 'h2', text: '引擎日志' }), h('div', { class: 'spacer' }), h('span', { class: 'hint mono', text: S.server?.logPath ?? '' })]),
      h('pre', { class: 'code scroll', text: logs || '（引擎未启动，暂无日志）' }),
    ]),
    h('div', { class: 'card' }, [
      h('div', { class: 'card-head' }, [h('h2', { class: 'h2', text: '最近任务' }), h('div', { class: 'spacer' })]),
      jobs.length === 0 ? h('div', { class: 'empty', text: '还没有任务。' }) : h('table', {}, [
        h('thead', {}, [h('tr', {}, [h('th', {}, ['提示词']), h('th', {}, ['类型']), h('th', {}, ['状态']), h('th', {}, ['开始']), h('th', {}, ['耗时'])])]),
        h('tbody', {}, jobs),
      ]),
    ]),
  ]);
}

/* -------------------------------------------------------------------- 渲染 */

function renderError() {
  const box = document.getElementById('error-box');
  if (!box) return;
  box.textContent = '';
  if (!S.error) return;
  box.append(h('div', { class: 'card error-card' }, [
    h('div', { class: 'row-inline' }, [
      h('strong', { text: '出错了' }),
      h('div', { class: 'spacer', style: { flex: '1 1 auto' } }),
      h('button', { class: 'btn ghost', type: 'button', on: { click: () => { S.error = ''; renderError(); } } }, ['关闭']),
    ]),
    h('div', { class: 'hint', text: S.error }),
  ]));
}

function renderTab() {
  syncTabs();
  const host = document.getElementById('tab-body');
  if (!host) return;
  host.textContent = '';

  if (S.tab === 'render') {
    // 顺序即用户要求：环境 → 引擎 → 权重/模块 → 启动前 → 启动 → 启动后 → 提示词 → 参考素材 → 结果
    host.append(buildEnvCard());
    host.append(engineCard());
    const wc = h('div', { class: 'card' }, [
      h('div', { class: 'card-head' }, [h('h2', { class: 'h2', text: '③ 权重与模块下载（可指定目录）' }), h('div', { class: 'spacer' })]),
      weightsCard(true),
    ]);
    host.append(wc);
    host.append(launchSection());
    host.append(startBar());
    host.append(renderSection());
    host.append(promptSection());
    const rs = resultSection();
    if (rs) host.append(rs);
    const cs = commandSection();
    if (cs) host.append(cs);
  } else if (S.tab === 'env') {
    host.append(buildEnvCard());
    host.append(engineCard());
  } else if (S.tab === 'weights') {
    host.append(h('div', { class: 'card' }, [weightsCard(false)]));
  } else if (S.tab === 'outputs') {
    host.append(outputsTab());
  } else if (S.tab === 'logs') {
    host.append(logsTab());
  }

  renderTransfers();
}

function renderTransfers() {
  const list = S.transfers ?? [];
  for (const id of ['engine-transfers', 'weight-transfers']) {
    const box = document.getElementById(id);
    if (!box) continue;
    box.textContent = '';
    if (list.length === 0) continue;
    box.append(transferList(list));
  }
}

/* -------------------------------------------------------------------- 轮询 */

async function poll() {
  clearTimeout(S.pollTimer);
  try {
    const data = await getJSON('/state');
    S.server = data.server ?? S.server;
    S.settings = data.settings ?? S.settings;
    S.jobs = data.jobs ?? S.jobs;
    S.transfers = data.transfers ?? [];
    S.command = data.command;

    // 任务完成 → 取第一个输出
    const done = (S.jobs ?? []).find((j) => j.status === 'done' && Array.isArray(j.outputs) && j.outputs.length > 0);
    if (done && !S.result) {
      S.result = done.outputs[0];
      toast('生成完成');
      loadOutputs();
      renderTab();
    }

    // 只在状态真的变了才重绘，否则每秒重绘会把输入框的重心抖掉
    const key = JSON.stringify([S.server.running, S.server.pid, S.server.uptimeMs > 0, S.transfers.map((x) => `${x.id}:${x.status}:${x.receivedBytes}`)]);
    if (key !== S.lastPollKey) {
      S.lastPollKey = key;
      if (S.tab === 'render' || S.tab === 'logs') renderTab();
      else renderTransfers();
    }
  } catch { /* 服务没起来时静默，下一轮再试 */ }
  S.pollTimer = setTimeout(poll, 2500);
}

/* --------------------------------------------------------------------- 载入 */

async function loadMeta() {
  const meta = await getJSON('/meta');
  S.meta = meta;
  S.settings = meta.settings ?? {};
  S.server = meta.server ?? {};
  return meta;
}

async function loadEnv() {
  try { S.env = await getJSON('/env'); } catch { /* 体检失败不阻塞页面 */ }
}

async function loadWeights(refresh) {
  try {
    const data = await getJSON(`/weights${refresh ? '?refresh=1' : ''}`);
    S.weights = data.weights ?? [];
  } catch { /* ignore */ }
}

async function loadModels() {
  try {
    const data = await getJSON('/models');
    if (data.ok) {
      S.markers.checkpoints = (data.checkpoints ?? []).map((c) => (typeof c === 'string' ? c : c.name)).filter(Boolean);
    }
  } catch { /* 引擎没装好时这里必然失败，不算错误 */ }
}

async function loadOutputs() {
  try { S.outputs = (await getJSON('/outputs')).files ?? []; } catch { /* ignore */ }
}

async function boot() {
  const app = document.getElementById('app');
  app.textContent = '';

  const panel = h('div', { class: 'panel' });
  panel.append(h('h1', { class: 'h1', text: 'TELA 工作台' }));
  panel.append(h('div', { class: 'sub' }, [
    'MiniMax-H3 引擎的图形前端。与 DSH 面板同源同 API，不启动 DSH 也能用。',
    h('br'),
    '本页由 ', h('code', { text: 'standalone/server.mjs' }),
    ' 提供，页面与接口同源，不额外开放任何跨域。',
  ]));
  panel.append(h('div', { id: 'error-box' }));
  panel.append(buildHeader());
  panel.append(h('div', { id: 'tab-body' }));
  app.append(panel);
  app.append(h('div', { id: 'toast' }));

  try {
    await loadMeta();
  } catch (error) {
    document.getElementById('tab-body').append(h('div', { class: 'card error-card' }, [
      h('strong', { text: '连不上后端' }),
      h('div', { class: 'hint', text: `${error?.message ?? error}。确认 server.mjs 还在跑，然后刷新本页。` }),
    ]));
    return;
  }

  // 首屏先给骨架，体检/扫描在后台填，避免白屏等几十秒
  renderTab();
  loadOutputs().then(() => { if (S.tab === 'outputs') renderTab(); });
  loadModels().then(() => renderTab());
  // Always scan with a doctor pass on boot: the local weight files are often
  // renamed (…_selfmade.safetensors), so name-only matching under-reports them.
  loadWeights(true).then(() => renderTab());
  loadEnv().then(() => renderTab());
  poll();
}

document.addEventListener('DOMContentLoaded', boot);
