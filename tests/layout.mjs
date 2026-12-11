/**
 * Structural render smoke test (no React, no browser).
 *
 * The client half only depends on a handful of React entry points, so a tiny
 * stand-in is enough to execute `Panel()` for real and inspect the element tree
 * it produces. That is exactly what we need to verify the one thing a syntax
 * check cannot: the six blocks appear in the user-mandated order, separated by
 * the start button.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import assert from 'node:assert';

const here = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(here, '..', 'client.js'), 'utf8');

/* ------------------------------------------------------------ react shim */

const calls = [];
let currentOwner = null;

function createElement(type, props, ...children) {
  return { type, props: props ?? {}, children: children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false) };
}

const React = {
  createElement,
  useState(init) { return [typeof init === 'function' ? init() : init, () => {}]; },
  useEffect() {},
  useCallback(fn) { return fn; },
  useMemo(fn) { return fn(); },
  useRef(v) { return { current: v }; },
  Fragment: Symbol('Fragment'),
};

/* --------------------------------------------------- module loader shim */

let factory = null;
globalThis.window = {
  __ModuleLoader__: { load({ factory: f }) { factory = f; } },
};

// Execute the client bundle in this realm; it registers its factory.
new Function('window', src)(globalThis.window);
assert.ok(factory, 'client registered a factory via window.__ModuleLoader__.load');

const mod = factory((name) => {
  if (name === 'react') return React;
  throw new Error(`unexpected require(${name})`);
});

/* ----------------------------------------------------- fake host context */

let renderMain = null;
const ctx = {
  effect(fn) { const off = fn(); return off; },
  inject(_deps, cb) { cb({ layout: undefined }); },
  locale: {
    register() { return () => {}; },
    bind() { return (k) => k; },
  },
  slots: {
    inject(name, fn) { fn(); return () => {}; },
    register(spec, render) {
      if (spec.name === 'main') renderMain = render;
      return () => {};
    },
  },
};

mod.apply(ctx);
assert.ok(renderMain, 'main slot was registered');

/* ------------------------------------------------ walk the element tree */

function walk(node, visit, path = '') {
  if (node === null || node === undefined) return;
  if (Array.isArray(node)) { node.forEach((n, i) => walk(n, visit, `${path}[${i}]`)); return; }
  if (typeof node !== 'object') return;
  visit(node, path);
  for (const [k, v] of Object.entries(node.props ?? {})) {
    if (k === 'children') continue;
    if (typeof v === 'function') calls.push(v);
  }
  walk(node.children, visit, path);
}

function texts(node, out = []) {
  if (node === null || node === undefined) return out;
  if (typeof node === 'string' || typeof node === 'number') { out.push(String(node)); return out; }
  if (Array.isArray(node)) { node.forEach((n) => texts(n, out)); return out; }
  texts(node.children, out);
  return out;
}

function findComponents(node, name, out = []) {
  if (node === null || node === undefined) return out;
  if (Array.isArray(node)) { node.forEach((n) => findComponents(n, name, out)); return out; }
  if (typeof node !== 'object') return out;
  const n = typeof node.type === 'function' ? (node.type.name || '') : '';
  if (n === name) out.push(node);
  findComponents(node.children, name, out);
  return out;
}

const tree = renderMain();
assert.ok(tree, 'main render returned an element');

/* The panel renders step ① last-registered, so render Panel's tree directly. */
const Panel = tree.type;
const state = Panel({ t: (k) => k });

// Panel looked up the render tab by default; its children are the six blocks.
const cards = findComponents(state, 'StepEnvironment');
assert.equal(cards.length, 1, 'workbench must render StepEnvironment exactly once');

const names = [];
walk(state, (node) => {
  const n = typeof node.type === 'function' ? (node.type.name || '') : '';
  if (['StepEnvironment', 'LaunchSection', 'StartBar', 'RenderSection'].includes(n)) names.push(n);
});

assert.deepEqual(
  names,
  ['StepEnvironment', 'LaunchSection', 'StartBar', 'RenderSection'],
  'order must be: environment -> before-start -> start button -> after-start',
);

// Prompt and references come after RenderSection, as their own blocks.
const flat = texts(state).join(' | ');
assert.ok(flat.includes('stepPrompt'), 'prompt block heading missing');
assert.ok(flat.includes('stepRefs'), 'reference-media block heading missing');

const promptIdx = flat.indexOf('stepPrompt');
const refsIdx = flat.indexOf('stepRefs');
const renderIdx = flat.indexOf('renderTitle');
assert.ok(renderIdx >= 0 && renderIdx < promptIdx, 'render settings must precede the prompt block');
assert.ok(promptIdx < refsIdx, 'prompt must precede reference media');

console.log('OK  order: StepEnvironment > LaunchSection > StartBar > RenderSection > prompt > refs');
console.log(`OK  components resolved: ${names.join(' > ')}`);

/* ------------------------------------------------ the panel must self-scroll */
// 宿主槽位是定高 flex 容器 + overflow:hidden。面板根节点若只用 minHeight:'100%'，
// 内容超高就被裁掉、滚轮也没反应（用户实测：屏幕外的启动参数够不着）。
// 这里锁死根节点的滚动契约，代码改回去测试就会红。
const root = state;
const style = root?.props?.style ?? {};
assert.equal(style.overflowY, 'auto', 'panel root must be the scroll container (overflowY:auto)');
assert.equal(style.height, '100%', 'panel root must claim the full slot height');
assert.equal(style.minHeight, 0, 'panel root needs minHeight:0 or flex refuses to shrink it');
assert.ok(
  style.overflowX === 'hidden',
  'panel root should not scroll sideways; wide tables would push the layout around',
);

console.log(`OK  tree nodes: ${(() => { let n = 0; walk(state, () => { n += 1; }); return n; })()}`);
console.log('OK  panel root scrolls itself (height:100% + minHeight:0 + overflowY:auto)');

/* ------------------------------- weight table: one manifest, two audiences */
// 用户实测：工作台栏和权重栏各有一张一模一样的权重表，重复。
// 现在的契约是：工作台只列「缺了跑不起来」的必需项（required:true），
// 完整清单（含 LoRA / INT8 oracle / FP16 VAE 这些可选增强）只在「权重」栏。
const fakeWeights = {
  weights: [
    { id: 'need-a', label: '必需项 A', required: true, present: false, dir: 'vae', path: 'vae/a.safetensors', sizeGb: 1 },
    { id: 'need-b', label: '必需项 B', required: true, present: true, dir: 'vae', path: 'vae/b.safetensors', sizeGb: 1 },
    { id: 'opt-c', label: '可选增强 C', required: false, present: false, dir: 'loras', path: 'loras/c.safetensors', sizeGb: 1 },
  ],
};

const envTree = cards[0].type(cards[0].props);
const workbenchTables = findComponents(envTree, 'WeightTable');
assert.equal(workbenchTables.length, 1, 'the workbench renders exactly one weight table');
assert.equal(
  workbenchTables[0].props.requiredOnly, true,
  'the workbench table must be filtered down to required items',
);

const requiredRows = workbenchTables[0].type({
  t: (k) => k, weights: fakeWeights, busy: false, requiredOnly: true,
  onDownload() {}, onRefreshWeights() {},
});
const requiredText = texts(requiredRows).join(' | ');
assert.ok(requiredText.includes('必需项 A'), 'required item A is missing from the workbench table');
assert.ok(requiredText.includes('必需项 B'), 'required item B is missing from the workbench table');
assert.ok(!requiredText.includes('可选增强 C'), 'optional item leaked into the workbench table');

// The same component, unfiltered, is what the Weights tab shows.
const fullRows = workbenchTables[0].type({
  t: (k) => k, weights: fakeWeights, busy: false,
  onDownload() {}, onRefreshWeights() {},
});
const fullText = texts(fullRows).join(' | ');
for (const label of ['必需项 A', '必需项 B', '可选增强 C']) {
  assert.ok(fullText.includes(label), `${label} is missing from the full weight table`);
}

// The workbench must say where the rest lives.
const envText = texts(envTree).join(' | ');
assert.ok(envText.includes('weightsMoreHint'), 'the workbench never points at the Weights tab');

console.log('OK  workbench weight table lists required items only; Weights tab lists the full manifest');
