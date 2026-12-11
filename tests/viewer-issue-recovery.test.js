import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';

/** @param {string} name @param {Record<string,unknown>} ports @param {string} tail */
async function loadUi(name, ports, tail) {
  const source = await readFile(new URL('../web/' + name, import.meta.url), 'utf8');
  return runInNewContext(source.replace(/^import .*;\r?\n/gm, '').replace(/^export /gm, '') + '\n' + tail, ports);
}

class Vector {
  x = 0; y = 0; z = 0;
  /** @param {number} x @param {number} y @param {number} z */
  set(x, y, z) { this.x = x; this.y = y; this.z = z; }
}
class Scene {
  /** @type {unknown[]} */ children = [];
  /** @param {unknown} value */ add(value) { this.children.push(value); }
  /** @param {unknown} value */ remove(value) { this.children = this.children.filter(item => item !== value); }
}
class Group extends Scene { position = new Vector(); }
class Disposable { dispose() {} }
class Camera { position = new Vector(); rotation = new Vector(); }
class WebGL extends Disposable {
  info = { render: { calls: 0 } };
  setPixelRatio() {} setClearColor() {} forceContextLoss() {}
}

/** @type {readonly import('../src/contracts/viewer.js').ViewerBiome[]} */ const palette = [];
/** @param {number} x @param {number} revision */
const section = (x, revision) => ({ x, y: 0, z: 0, revision, blockStates: new Uint32Array(4096) });
/** @param {ReturnType<typeof section>[]} sections */
const state = sections => ({
  scope: { minY: 0, height: 16, hashedBiomeSeed: '0000000000000000' },
  camera: null, inventory: null, biomePalette: palette, biomes: new Map(), entities: new Map(),
  sections: new Map(sections.map(value => [value.x + ',0,0', value]))
});
/** @param {number} [unknownFluidBlocks] */
function mesh(unknownFluidBlocks = 0) {
  const layer = { indices: new Uint32Array() };
  return { origin: { x: 0, y: 0, z: 0 }, solid: layer, cutout: layer, translucent: layer, unknownFluidBlocks };
}

async function rendererFixture() {
  /** @type {{key:string,resolve:(value:any)=>void,reject:(error:unknown)=>void}[]} */ const pending = [];
  /** @type {string[]} */ const issues = [];
  /** @type {Map<string,(event:any)=>void>} */ const events = new Map();
  const pool = {
    run(/** @type {string} */ key) { return new Promise((resolve, reject) => pending.push({ key, resolve, reject })); },
    cancel() {}, close() {}, inspect: () => ({ pending: 0, active: 0, closed: false })
  };
  const createRenderer = await loadUi('viewer-renderer.js', {
    THREE: { WebGLRenderer: WebGL, Scene, PerspectiveCamera: Camera, Texture: Disposable, DataTexture: Disposable,
      ShaderMaterial: Disposable, OctahedronGeometry: Disposable, MeshBasicMaterial: Disposable, Vector2: class { constructor() {} }, Vector3: Vector, Group, Mesh: Disposable },
    document: { createElement: () => ({ style: {}, setAttribute() {},
      addEventListener(/** @type {string} */ name, /** @type {(event:any)=>void} */ listener) { events.set(name, listener); }, removeEventListener() {} }) },
    window: { devicePixelRatio: 1 }, performance: { now: () => 0 }, requestAnimationFrame: () => 1, cancelAnimationFrame() {},
    ResizeObserver: class { observe() {} disconnect() {} },
    createViewerAnimationMap: () => ({ data: new Uint8Array(), update: () => false }), compileViewerBiomes: () => [],
    createViewerMeshSection: (/** @type {object} */ source) => ({ ...source, boundaries: {} }),
    ViewerMeshPoolError: class extends Error {}
  }, 'createViewerRenderer');
  const renderer = createRenderer({ container: { replaceChildren() {} }, models: new Map([[0, {}]]), image: {}, columns: 1, rows: 1,
    createPool: () => pool, onIssue: (/** @type {string} */ issue) => issues.push(issue) });
  /** @param {string} key */
  function take(key) {
    const index = pending.findIndex(item => item.key === key);
    assert.ok(index >= 0, 'expected mesh request');
    return pending.splice(index, 1)[0];
  }
  const flush = async () => { await Promise.resolve(); await Promise.resolve(); };
  return { renderer, issues, events, take, flush };
}

test('区段着色失败在成功重建后清除，旧任务和clear不能留下过期提示', async () => {
  const f = await rendererFixture();
  try {
    f.renderer.apply(state([section(0, 1)]));
    f.take('0,0,0').reject({ code: 'missingBiomeColor' }); await f.flush();
    assert.equal(f.issues.at(-1), '部分地形的生物群系颜色尚未同步。');
    f.renderer.apply(state([section(0, 2)]));
    f.take('0,0,0').resolve(mesh()); await f.flush();
    assert.equal(f.issues.at(-1), '');
    f.renderer.apply(state([section(0, 3)])); const previous = f.take('0,0,0');
    f.renderer.apply(state([section(0, 4)]));
    previous.reject({ code: 'missingBiomeColor' }); await f.flush();
    assert.equal(f.issues.at(-1), '');
    f.take('0,0,0').resolve(mesh(1)); await f.flush();
    assert.equal(f.issues.at(-1), '部分液面邻域尚未同步。');
    f.renderer.clear();
    assert.equal(f.issues.at(-1), '');
  } finally { f.renderer.dispose(); }
});

test('多个未知区段分别收敛，卸载最后一个未知区段后恢复状态', async () => {
  const f = await rendererFixture(), first = section(0, 1), second = section(2, 1);
  try {
    f.renderer.apply(state([first, second]));
    f.take('0,0,0').reject({ code: 'missingBiomeColor' });
    f.take('2,0,0').reject({ code: 'missingBiomeColor' }); await f.flush();
    const repaired = section(0, 2);
    f.renderer.apply(state([repaired, second]));
    f.take('0,0,0').resolve(mesh()); await f.flush();
    assert.equal(f.issues.at(-1), '部分地形的生物群系颜色尚未同步。');
    f.renderer.apply(state([repaired]));
    assert.equal(f.issues.at(-1), '');
  } finally { f.renderer.dispose(); }
});

test('WebGL恢复后仍保留当前区段的未知提示', async () => {
  const f = await rendererFixture();
  try {
    f.renderer.apply(state([section(0, 1)]));
    f.take('0,0,0').reject({ code: 'missingBiomeColor' }); await f.flush();
    f.events.get('webglcontextlost')?.({ preventDefault() {} });
    assert.equal(f.issues.at(-1), '画面已中断，请重新打开观看。');
    f.events.get('webglcontextrestored')?.({});
    assert.equal(f.issues.at(-1), '部分地形的生物群系颜色尚未同步。');
  } finally { f.renderer.dispose(); }
});

test('观看面板清除区段提示后立即显示当前连接状态，旧回调不改写关闭状态', async () => {
  /** @type {any} */ let renderOptions;
  /** @type {any} */ let connectionOptions;
  const status = { textContent: '' };
  const createPanel = await loadUi('viewer.js', {
    AbortController, location: { origin: 'http://127.0.0.1' },
    createApi: () => ({ get() {}, close() {} }), message: String,
    loadAssets: async () => ({ models: new Map(), image: { close() {} }, atlas: { columns: 1, rows: 1 }, colormaps: {}, revision: 'test' }),
    createViewerRenderer: (/** @type {any} */ options) => { renderOptions = options; return { apply() {}, clear() {}, dispose() {}, inspect() {} }; },
    createViewerConnection: (/** @type {any} */ options) => {
      connectionOptions = options;
      return { start() { options.onState('live'); }, close() {} };
    }
  }, 'loadViewerAssets = loadAssets; createViewerPanel');
  const panel = createPanel({ container: {}, status, authorize: async () => '', onUnauthorized() {} });
  try {
    await panel.open('A');
    renderOptions.onIssue('部分地形的生物群系颜色尚未同步。');
    renderOptions.onIssue('');
    assert.equal(status.textContent, '角色画面已同步。');
    connectionOptions.onState('recovering');
    renderOptions.onIssue('部分液面邻域尚未同步。'); renderOptions.onIssue('');
    assert.equal(status.textContent, '观看连接中断，正在重新同步…');
    panel.close(); renderOptions.onIssue('迟到的提示');
    assert.equal(status.textContent, '观看已停止。');
  } finally { panel.dispose(); }
});
