/**
 * Host-side smoke test — no DSH, no engine, no GPU.
 *
 * Covers the layers where a mistake is silent rather than loud:
 *   1. the parameter catalogue stays consistent (every spec has the description
 *      text the panel renders, every launch spec maps to a flag, ids unique),
 *   2. `launchArgs` / `videoBody` / `imageBody` emit exactly the argv and JSON
 *      the engine expects — including the "leave it out" branch, which is easy
 *      to break and impossible to notice in the UI,
 *   3. settings merge replaces the top level but merges `launch` / `render`
 *      one level deep, so a partial patch never wipes a sibling field — and
 *      `reconcile` then drops keys the catalogue no longer has instead of
 *      forwarding a value the engine would reject,
 *   4. every lib module imports standalone (no accidental DSH-only import),
 *   5. the client half registers both halves it promises (main slot + locale).
 */
import assert from 'node:assert';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const failures = [];

function check(name, fn) {
  try { fn(); console.log(`  ok   ${name}`); }
  catch (error) { failures.push({ name, error }); console.log(`  FAIL ${name}: ${error.message}`); }
}

async function checkAsync(name, fn) {
  try { await fn(); console.log(`  ok   ${name}`); }
  catch (error) { failures.push({ name, error }); console.log(`  FAIL ${name}: ${error.message}`); }
}

/* -------------------------------------------------- 1. parameter catalogue */

const schema = await import('../lib/schema.js');

check('LAUNCH_PARAMS / RENDER_PARAMS are non-empty', () => {
  assert.ok(schema.LAUNCH_PARAMS.length >= 10, `only ${schema.LAUNCH_PARAMS.length} launch params`);
  assert.ok(schema.RENDER_PARAMS.length >= 8, `only ${schema.RENDER_PARAMS.length} render params`);
});

check('every spec carries key, label and desc', () => {
  for (const spec of [...schema.LAUNCH_PARAMS, ...schema.RENDER_PARAMS]) {
    assert.equal(typeof spec.key, 'string', `missing key: ${JSON.stringify(spec)}`);
    assert.ok(spec.key.length > 0, 'empty key');
    assert.equal(typeof spec.label, 'string', `${spec.key}: missing label`);
    assert.ok(spec.label.length > 0, `${spec.key}: empty label`);
    // The user asked for 描述文字 on every control, not just a label.
    assert.equal(typeof spec.desc, 'string', `${spec.key}: missing desc`);
    assert.ok(spec.desc.length > 20, `${spec.key}: desc too short to explain anything`);
  }
});

check('spec keys are unique inside each section', () => {
  for (const [name, list] of [['launch', schema.LAUNCH_PARAMS], ['render', schema.RENDER_PARAMS]]) {
    const keys = list.map((s) => s.key);
    const dupes = keys.filter((k, i) => keys.indexOf(k) !== i);
    assert.deepEqual(dupes, [], `${name} has duplicate keys: ${dupes.join(', ')}`);
  }
});

check('launch specs map to a flag, render specs to a field', () => {
  for (const spec of schema.LAUNCH_PARAMS) {
    assert.equal(typeof spec.flag, 'string', `${spec.key}: launch param without a flag`);
    assert.ok(spec.flag.startsWith('--'), `${spec.key}: flag ${spec.flag} is not a CLI flag`);
  }
  // `mode` is a panel switch, not a body field: it picks which endpoint to hit.
  for (const spec of schema.RENDER_PARAMS.filter((s) => s.key !== 'mode')) {
    assert.equal(typeof spec.field, 'string', `${spec.key}: render param without a body field`);
  }
});

check('select specs list their options and include the default', () => {
  for (const spec of [...schema.LAUNCH_PARAMS, ...schema.RENDER_PARAMS]) {
    if (spec.kind !== 'select') continue;
    assert.ok(Array.isArray(spec.options), `${spec.key}: select without options`);
    // `checkpoint` is the documented exception: its option list is data read
    // live from the engine probe (which .safetensors are actually on disk), so
    // the catalogue ships it empty on purpose and the panel fills it at runtime.
    if (spec.key === 'checkpoint') {
      assert.deepEqual(spec.options, [], 'checkpoint should not hardcode a model list');
      continue;
    }
    assert.ok(spec.options.length > 0, `${spec.key}: empty option list`);
    if (spec.def !== '' && spec.def !== undefined) {
      assert.ok(spec.options.includes(spec.def), `${spec.key}: default ${JSON.stringify(spec.def)} not among options`);
    }
  }
});

check('WEIGHT_ITEMS are complete and required roles exist', () => {
  assert.ok(schema.WEIGHT_ITEMS.length > 0, 'no weights');
  const ids = schema.WEIGHT_ITEMS.map((w) => w.id);
  assert.deepEqual(ids.filter((id, i) => ids.indexOf(id) !== i), [], 'duplicate weight ids');
  for (const item of schema.WEIGHT_ITEMS) {
    for (const field of ['id', 'repo', 'path', 'dir', 'label', 'role']) {
      assert.equal(typeof item[field], 'string', `${item.id}: missing ${field}`);
      assert.ok(item[field].length > 0, `${item.id}: empty ${field}`);
    }
    assert.equal(typeof item.sizeGb, 'number', `${item.id}: sizeGb is not a number`);
    assert.ok(item.sizeGb > 0, `${item.id}: sizeGb must be positive`);
    assert.ok(item.role in schema.WEIGHT_ROLES, `${item.id}: unknown role ${item.role}`);
  }
  // A pack that cannot resolve at least one VAE, one text encoder and one DiT
  // is not launchable, so the manifest must keep covering all three. DiT
  // checkpoints carry role 'dit'; the other three live under role 'base'.
  const roles = new Set(schema.WEIGHT_ITEMS.map((w) => w.role));
  for (const role of schema.REQUIRED_ROLES) assert.ok(roles.has(role), `no weight of required role ${role}`);
  const required = schema.WEIGHT_ITEMS.filter((w) => schema.REQUIRED_ROLES.has(w.role));
  const dirs = new Set(required.map((w) => w.dir));
  for (const dir of ['vae', 'text_encoders', 'diffusion_models']) {
    assert.ok(dirs.has(dir), `required weights never cover ${dir}/`);
  }
});

check('ENGINE_VARIANTS name real archives', () => {
  for (const variant of schema.ENGINE_VARIANTS) {
    assert.match(variant.id, /^cu\d+$/, `odd variant id ${variant.id}`);
    assert.match(variant.file, /^tela-windows-x86_64-cu\d+\.zip$/, `odd archive ${variant.file}`);
    assert.ok(variant.file.includes(variant.id), `${variant.id}: archive name does not match the variant`);
  }
});

/* ------------------------------------------------------- 2. argv and bodies */

check('launchArgs emits flags in a stable order and skips empties', () => {
  const args = schema.launchArgs({
    port: 8765, checkpoint: '', quantDit: 'int4', quantVaeVideoDec: '', quantText: 'auto',
    loras: ['', 'pika.safetensors:0.8:branch'], vramBudget: '', gpuLimit: '', spark: '',
    stepCache: 'reuse+tea', refCache: '', cudaGraph: 'off', crf: 16, pixFmt: 'yuv420p', apiKey: '',
  });
  assert.deepEqual(args, [
    '--port', '8765',
    '--quant', 'dit=int4',
    '--quant', 'text=auto',
    '--lora', 'pika.safetensors:0.8:branch',
    '--step-cache', 'reuse+tea',
    '--cuda-graph', 'off',
    '--crf', '16',
    '--pix-fmt', 'yuv420p',
  ], `unexpected argv: ${JSON.stringify(args)}`);
});

check('launchArgs drops every optional field when unset', () => {
  assert.deepEqual(schema.launchArgs({ port: 9000 }), ['--port', '9000']);
});

check('launchArgs forwards enum text flags verbatim (not just on/off)', () => {
  const args = schema.launchArgs({ spark: 'on', stepCache: 'reuse+taylor', refCache: 'dna', cudaGraph: 'auto' });
  assert.deepEqual(args, [
    '--spark', 'on',
    '--step-cache', 'reuse+taylor',
    '--ref-cache', 'dna',
    '--cuda-graph', 'auto',
  ], `enum values were dropped: ${JSON.stringify(args)}`);
});

check('launchArgs normalises legacy booleans and skips empty strings', () => {
  const args = schema.launchArgs({ spark: true, stepCache: false, refCache: '', cudaGraph: '   ' });
  assert.deepEqual(args, ['--spark', 'on', '--step-cache', 'off'], `bad normalisation: ${JSON.stringify(args)}`);
});

check('every step-cache option the catalogue offers is one the engine accepts', () => {
  // 引擎侧白名单见 native/src/plan/make.cpp 的 step-cache 分支；
  // 曾经把 stepCache 当布尔下发 'on'，导致 tela serve 直接 exit 1。
  const engineValues = new Set(['off', 'reuse', 'tea', 'taylor', 'reuse+tea', 'reuse+taylor']);
  const spec = schema.LAUNCH_PARAMS.find((p) => p.key === 'stepCache');
  assert.ok(spec, 'stepCache spec disappeared');
  for (const v of spec.options) {
    if (v === '') continue;
    assert.ok(engineValues.has(v), `stepCache option ${JSON.stringify(v)} is not an engine value`);
  }
  for (const v of engineValues) {
    assert.ok(spec.options.includes(v), `engine value ${v} is missing from the stepCache picker`);
  }
});

check('cuda-graph and ref-cache pickers stay inside the engine value sets', () => {
  const cuda = schema.LAUNCH_PARAMS.find((p) => p.key === 'cudaGraph');
  const ref = schema.LAUNCH_PARAMS.find((p) => p.key === 'refCache');
  for (const v of cuda.options) {
    if (v !== '') assert.ok(['off', 'on', 'auto'].includes(v), `cudaGraph option ${v} rejected by engine`);
  }
  for (const v of ref.options) {
    if (v !== '') assert.ok(['off', 'on', 'auto', 'dna'].includes(v), `refCache option ${v} rejected by engine`);
  }
});

check('videoBody fills the required fields and omits zero steps/cfg', () => {
  const body = schema.videoBody(
    { size: '736x1024', frames: 73, seed: 42, steps: 0, cfg: 0, audio: 'generate', crf: 0, pixFmt: '', promptNeg: '' },
    'a cat', [],
  );
  assert.deepEqual(body, { prompt: 'a cat', size: '736x1024', frames: 73, seed: 42, audio: 'generate' });
});

check('videoBody keeps steps/cfg/negatives and the reference list when given', () => {
  const body = schema.videoBody(
    { size: '1024x576', frames: 121, seed: 7, steps: 6, cfg: 1, audio: 'none', crf: 20, pixFmt: 'yuv444p', promptNeg: 'blurry' },
    'a dog', ['C:/a.png', 'C:/b.mp4'],
  );
  assert.deepEqual(body, {
    prompt: 'a dog', size: '1024x576', frames: 121, seed: 7, audio: 'none',
    steps: 6, cfg: 1, prompt_neg: 'blurry', crf: 20, pix_fmt: 'yuv444p',
    refs: ['C:/a.png', 'C:/b.mp4'],
  });
});

check('videoBody defaults frames so a missing value cannot reach the engine', () => {
  const body = schema.videoBody({ size: '768x448' }, 'x', []);
  assert.equal(body.frames, 73, 'frames must fall back to 73');
  assert.equal(body.seed, 0, 'seed must fall back to 0');
  assert.equal(body.audio, 'generate', 'audio must fall back to generate');
});

check('imageBody asks for b64 and only attaches an image when given one', () => {
  const plain = schema.imageBody({ size: '1024x1024', seed: 3, steps: 0, cfg: 0 }, 'a cat', undefined);
  assert.deepEqual(plain, { prompt: 'a cat', size: '1024x1024', seed: 3, response_format: 'b64_json' });
  const edited = schema.imageBody({ size: '1024x1024', seed: 3, steps: 8, cfg: 2 }, 'a cat', 'data:image/png;base64,AAA');
  assert.deepEqual(edited, {
    prompt: 'a cat', size: '1024x1024', seed: 3, response_format: 'b64_json',
    steps: 8, cfg: 2, image: 'data:image/png;base64,AAA',
  });
});

/* --------------------------------------------------------------- 3. store */

const store = await import('../lib/store.js');

check('mergeSettings merges launch/render one level deep', () => {
  const merged = store.mergeSettings(store.DEFAULT_SETTINGS, { launch: { port: 9999 }, render: { frames: 1 } });
  assert.equal(merged.launch.port, 9999, 'patched field did not apply');
  assert.equal(merged.launch.quantDit, store.DEFAULT_SETTINGS.launch.quantDit, 'sibling launch field was wiped');
  assert.equal(merged.render.frames, 1);
  assert.equal(merged.render.size, store.DEFAULT_SETTINGS.render.size, 'sibling render field was wiped');
});

check('mergeSettings replaces scalar settings instead of merging them', () => {
  const merged = store.mergeSettings({ engineDir: '/a', launch: {} }, { engineDir: '/b' });
  assert.equal(merged.engineDir, '/b');
  assert.deepEqual(merged.launch, {});
});

check('mergeSettings survives junk input', () => {
  for (const junk of [undefined, null, 42, 'nope', []]) {
    const merged = store.mergeSettings(store.DEFAULT_SETTINGS, junk);
    assert.deepEqual(merged, store.DEFAULT_SETTINGS, `junk ${JSON.stringify(junk)} corrupted settings`);
  }
});

check('reconcile drops keys the catalogue no longer has', () => {
  const out = store.reconcile({ port: 8765, goneKey: 'x' }, schema.LAUNCH_PARAMS);
  assert.ok(!('goneKey' in out), 'a removed parameter survived into the settings');
  assert.equal(out.port, 8765);
});

check('reconcile rewrites legacy booleans and off-catalogue selects', () => {
  const out = store.reconcile({ spark: true, stepCache: false, quantDit: 'int4' }, schema.LAUNCH_PARAMS);
  assert.equal(out.spark, 'on', 'true was not mapped onto the on/off flag it replaced');
  assert.equal(out.stepCache, 'off');
  assert.equal(out.quantDit, '', 'int4 is not a DiT format; it must fall back to auto');
});

check('reconcile leaves free selects alone', () => {
  // checkpoint is filled by the runtime probe, size accepts non-preset values.
  const out = store.reconcile({ checkpoint: 'x_int4.safetensors' }, schema.LAUNCH_PARAMS);
  assert.equal(out.checkpoint, 'x_int4.safetensors', 'a runtime-populated select was reset');
  const r = store.reconcile({ size: '768x448' }, schema.RENDER_PARAMS);
  assert.equal(r.size, '768x448', 'a valid custom resolution was reset to the default');
});

check('reconcile keeps every catalogue key populated', () => {
  const out = store.reconcile({}, schema.LAUNCH_PARAMS);
  for (const spec of schema.LAUNCH_PARAMS) {
    assert.ok(spec.key in out, `reconcile dropped ${spec.key} entirely`);
  }
});

check('defaults cover the launch flags the panel exposes', () => {
  const launchKeys = Object.keys(store.DEFAULT_SETTINGS.launch);
  for (const spec of schema.LAUNCH_PARAMS) {
    assert.ok(launchKeys.includes(spec.key), `defaults lack launch.${spec.key}`);
  }
  const renderKeys = Object.keys(store.DEFAULT_SETTINGS.render);
  for (const spec of schema.RENDER_PARAMS) {
    assert.ok(renderKeys.includes(spec.key), `defaults lack render.${spec.key}`);
  }
});

check('resolveDataDir honours an absolute override and otherwise falls back', () => {
  const absolute = store.resolveDataDir('D:\\custom\\tela');
  assert.ok(/custom[\\/]tela$/.test(absolute), `override ignored: ${absolute}`);
  const fallback = store.resolveDataDir('');
  assert.ok(fallback.includes('dsh-tela-minimaxh3-ctrl'), `unexpected fallback: ${fallback}`);
});

/* ------------------------------------------------- 4. modules import clean */

for (const name of ['store', 'schema', 'server', 'probe', 'download', 'routes', 'tools']) {
  await checkAsync(`lib/${name}.js imports standalone`, async () => {
    const mod = await import(`../lib/${name}.js`);
    assert.ok(Object.keys(mod).length > 0, `lib/${name}.js exports nothing`);
  });
}

await checkAsync('index.js declares its identity and injection', async () => {
  const mod = await import('../index.js');
  assert.equal(mod.name, 'dsh-tela-minimaxh3-ctrl');
  assert.equal(typeof mod.apply, 'function', 'apply is not a function');
  assert.ok(Array.isArray(mod.inject), 'inject is not a list');
  assert.ok(mod.inject.includes('tools'), 'the host half never asks for the tools service');
});

/* ------------------------------------------------------- 4b. standalone build */

await checkAsync('standalone/ is self-contained', async () => {
  const { readdirSync, readFileSync, statSync } = await import('node:fs');
  const { fileURLToPath } = await import('node:url');
  const { dirname, join } = await import('node:path');
  const here = dirname(fileURLToPath(import.meta.url));
  const dir = join(here, '..', 'standalone');

  // Every module server.mjs imports must exist inside the folder: a copy of this
  // directory has to run on a machine where the plugin itself is not installed.
  for (const name of ['schema', 'routes', 'store', 'runtime', 'probe', 'download', 'server']) {
    assert.ok(statSync(join(dir, 'lib', `${name}.js`)).isFile(), `standalone/lib/${name}.js is missing`);
  }
  for (const name of ['server.mjs', 'index.html', 'app.js', 'app.css', 'start.bat', 'icon.svg']) {
    assert.ok(statSync(join(dir, name)).isFile(), `standalone/${name} is missing`);
  }

  // No module inside standalone/ may reach out of the folder.
  const files = [join(dir, 'server.mjs'), ...readdirSync(join(dir, 'lib')).map((n) => join(dir, 'lib', n))];
  for (const file of files) {
    const source = readFileSync(file, 'utf8');
    const escape = [...source.matchAll(/from\s+['"](\.\.[^'"]*)['"]/g)].map((m) => m[1]);
    assert.deepEqual(escape, [], `${file} imports outside standalone/: ${escape.join(', ')}`);
  }

  // start.bat must stay pure ASCII: cmd.exe mangles multi-byte text in batch
  // files once the console codepage changes, and the file then fails to parse.
  const bat = readFileSync(join(dir, 'start.bat'));
  assert.equal(bat.filter((b) => b > 127).length, 0, 'start.bat contains non-ASCII bytes');

  // The copies must be byte-identical to lib/: a fix in lib/routes.js that never
  // reaches the web build is the one drift users would hit and never report.
  const { MODULES } = await import('../scripts/sync-standalone.mjs');
  const lib = join(here, '..', 'lib');
  for (const name of MODULES) {
    assert.ok(
      readFileSync(join(lib, name)).equals(readFileSync(join(dir, 'lib', name))),
      `standalone/lib/${name} differs from lib/${name} — run: node scripts/sync-standalone.mjs`,
    );
  }
});

/* ------------------------------------------------------- 4c. market tile */

await checkAsync('assets/icon-180.png is a 180x180 PNG', async () => {
  const { readFileSync } = await import('node:fs');
  const { fileURLToPath } = await import('node:url');
  const { dirname, join } = await import('node:path');
  const here = dirname(fileURLToPath(import.meta.url));
  const png = readFileSync(join(here, '..', 'assets', 'icon-180.png'));

  // The plugin market rejects vectors and wants a raster tile; PNG stores its
  // dimensions as two big-endian uint32 at byte 16 (IHDR). Checked here because
  // a regenerated icon is the one asset nothing else would notice.
  assert.equal(png.subarray(1, 4).toString('latin1'), 'PNG', 'not a PNG file');
  assert.equal(png.readUInt32BE(16), 180, 'icon width is not 180');
  assert.equal(png.readUInt32BE(20), 180, 'icon height is not 180');
});

/* ------------------------------------------------------- 5. client bundle */

/* ------------------------------------------------- 4d. tool output contract */

await checkAsync('every mounted tool declares output { schema, render }', async () => {
  const { mountTelaTools } = await import('../lib/tools.js');

  // Registration is the one layer where a mistake is invisible: DSH rejects a
  // tool whose `output` is a bare JSON Schema, the throw is swallowed by the
  // plugin's own try/catch, and all 14 tools simply never appear in a session.
  // That is exactly what happened on 0.3.0 — the parameter catalogue and the
  // execute() bodies were fine, nobody could see them.
  const registered = [];
  const ctx = {
    tools: { register: (def) => { registered.push(def); return () => {}; } },
    effect: (fn) => fn(),
  };
  mountTelaTools(ctx, { ready: Promise.resolve() });

  assert.equal(registered.length, 14, `expected 14 tools, got ${registered.length}`);

  for (const def of registered) {
    assert.ok(def.name?.startsWith('tela_'), `bad tool name: ${def.name}`);
    assert.ok(def.output, `${def.name} declares no output`);
    assert.equal(typeof def.output.schema, 'object', `${def.name}: output.schema is not an object`);
    assert.equal(typeof def.output.render, 'function', `${def.name}: output.render is not a function`);
    assert.equal(typeof def.execute, 'function', `${def.name}: execute is not a function`);
  }

  // render turns the return value into the text block the model reads; an
  // object must arrive as readable JSON, not "[object Object]".
  const first = registered[0];
  const blocks = first.output.render({}, { ok: true, nested: { a: 1 } });
  assert.ok(Array.isArray(blocks) && blocks.length > 0, `${first.name}: render returned no blocks`);
  assert.equal(blocks[0].type, 'text', `${first.name}: render block is not text`);
  assert.ok(blocks[0].text.includes('"nested"'), `${first.name}: render lost the object body`);
});

/* ------------------------------------------------------- 5. client bundle */

await checkAsync('client.js registers the main slot and both locales', async () => {
  const { readFileSync } = await import('node:fs');
  const { fileURLToPath } = await import('node:url');
  const { dirname, join } = await import('node:path');
  const here = dirname(fileURLToPath(import.meta.url));
  const source = readFileSync(join(here, '..', 'client.js'), 'utf8');

  // A plain require() of 'react' is the one import the client half may make.
  const required = [...source.matchAll(/require\(['"]([^'"]+)['"]\)/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(required)], ['react'], `unexpected requires: ${required.join(', ')}`);

  assert.ok(source.includes('__ModuleLoader__'), 'client never registers with the module loader');
  assert.ok(source.includes("register("), 'client never registers a slot');
  assert.ok(source.includes('dsh-tela-minimaxh3-ctrl'), 'client does not name its plugin id');
});

/* ----------------------------------------------------------------- verdict */

console.log('');
if (failures.length > 0) {
  console.error(`${failures.length} check(s) failed`);
  process.exit(1);
}
console.log('smoke: all checks passed');
