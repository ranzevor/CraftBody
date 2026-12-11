import { createApi, message } from './shared.js';
import { validateViewerModel } from '../src/viewer/sectionMesh.js';
import { validateViewerAnimations } from '../src/viewer/textureAnimation.js';
import { createViewerConnection } from './viewer-client.js';
import { createViewerRenderer } from './viewer-renderer.js';

/** @typedef {import('../src/contracts/viewer.js').ViewerBlockModel} Model */
/** @typedef {import('../src/contracts/viewer.js').ViewerAtlas} Atlas */

/** @param {Atlas} atlas @param {string} origin @param {AbortSignal} signal @param {boolean} [flipY] */
async function readAtlas(atlas, origin, signal, flipY = true) {
  const url = new URL(atlas.url, origin);
  if (url.origin !== new URL(origin).origin || !url.pathname.startsWith('/api/viewer/') || url.username || url.password || url.hash) throw new Error('观看图集地址无效。');
  const response = await fetch(url, { credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal });
  if (!response.ok || response.headers.get('content-type')?.split(';')[0] !== 'image/png') throw new Error('观看图集无法读取。');
  const reader = response.body?.getReader(); if (!reader) throw new Error('观看图集为空。');
  /** @type {Uint8Array[]} */ const parts = []; let length = 0;
  try {
    for (;;) {
      const part = await reader.read(); if (part.done) break; length += part.value.length;
      if (length > 8388608) { await reader.cancel(); throw new Error('观看图集超过大小上限。'); }
      parts.push(part.value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(length); let offset = 0;
  for (const part of parts) { bytes.set(part, offset); offset += part.length; }
  if (length < 24 || [137,80,78,71,13,10,26,10].some((value, index) => bytes[index] !== value)) throw new Error('观看图集格式无效。');
  const view = new DataView(bytes.buffer), width = view.getUint32(16), height = view.getUint32(20);
  if (!width || !height || width * height > 16777216 || width % atlas.columns || height % atlas.rows) throw new Error('观看图集尺寸无效。');
  const image = await createImageBitmap(new Blob([bytes], { type: 'image/png' }), { imageOrientation: flipY ? 'flipY' : 'none', premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
  if (image.width !== width || image.height !== height) { image.close(); throw new Error('观看图集尺寸不一致。'); }
  return image;
}

/** @param {NonNullable<Atlas['colormaps']>|undefined} addresses @param {string} origin @param {AbortSignal} signal */
async function readColormaps(addresses, origin, signal) {
  if (!addresses) return { grass: null, foliage: null };
  const maps = await Promise.all(['grass','foliage'].map(async key => {
    const image = await readAtlas({ url: addresses[/** @type {'grass'|'foliage'} */ (key)], columns: 1, rows: 1 }, origin, signal, false);
    try {
      if (image.width !== 256 || image.height !== 256) throw new Error('生物群系色表尺寸无效。');
      const canvas = document.createElement('canvas'); canvas.width = 256; canvas.height = 256;
      const context = canvas.getContext('2d', { willReadFrequently: true });
      if (!context) throw new Error('生物群系色表无法读取。');
      context.drawImage(image,0,0);
      const pixels = context.getImageData(0,0,256,256).data, colors = new Uint32Array(65536);
      for (let y=0;y<256;y++) for (let x=0;x<256;x++) {
        const offset=(y*256+x)*4;
        colors[y*256+x]=pixels[offset]<<16|pixels[offset+1]<<8|pixels[offset+2];
      }
      return colors;
    } finally { image.close(); }
  }));
  return { grass: maps[0], foliage: maps[1] };
}

/** @param {{get:(path:string)=>Promise<any>,botName:string,origin:string,signal:AbortSignal,loadImage?:(atlas:Atlas,origin:string,signal:AbortSignal)=>Promise<ImageBitmap>}} options */
export async function loadViewerAssets({ get, botName, origin, signal, loadImage = readAtlas }) {
  const base = '/api/viewer/bots/' + encodeURIComponent(botName) + '/models';
  /** @type {Map<number,Model>} */ const models = new Map();
  /** @type {Set<string>} */ const cursors = new Set();
  /** @type {Atlas|null} */ let atlas = null;
  let revision = '', path = base, bytes = 0;
  for (let pageIndex = 0; pageIndex < 512; pageIndex++) {
    if (signal.aborted) throw new DOMException('观看已经关闭。', 'AbortError');
    const page = await get(path);
    if (signal.aborted) throw new DOMException('观看已经关闭。', 'AbortError');
    bytes += new TextEncoder().encode(JSON.stringify(page)).length;
    const aliases = page.aliases ?? [];
    if (bytes > 67108864 || typeof page.revision !== 'string' || !page.revision || page.revision.length > 128 ||
        !Array.isArray(page.models) || !Array.isArray(aliases) || !page.models.length && !aliases.length ||
        page.models.length + aliases.length > 128 || models.size + page.models.length + aliases.length > 32768) throw new Error('观看模型目录无效或超过上限。');
    if (pageIndex === 0) {
      revision = page.revision; const candidate = page.atlas;
      if (!candidate || Object.keys(candidate).some(key => !['url','columns','rows','animations','colormaps'].includes(key)) || typeof candidate.url !== 'string' ||
          !Number.isSafeInteger(candidate.columns) || candidate.columns < 1 || candidate.columns > 256 ||
          !Number.isSafeInteger(candidate.rows) || candidate.rows < 1 || candidate.rows > 256) throw new Error('观看图集描述无效。');
      const animations = candidate.animations === undefined ? undefined : validateViewerAnimations(candidate.animations, candidate.columns * candidate.rows);
      const resourcePrefix = '/api/viewer/bots/' + encodeURIComponent(botName) + '/resources/' + revision + '/';
      const colormaps = candidate.colormaps;
      if (colormaps !== undefined && (!colormaps || Object.keys(colormaps).length !== 2 || !['grass','foliage'].every(key =>
        typeof colormaps[key] === 'string' && colormaps[key].startsWith(resourcePrefix) &&
        /^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,127}$/.test(colormaps[key].slice(resourcePrefix.length))))) throw new Error('生物群系色表地址无效。');
      if (!candidate.url.startsWith(resourcePrefix) || !/^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,127}$/.test(candidate.url.slice(resourcePrefix.length))) throw new Error('观看图集不属于当前角色或素材版本。');
      atlas = Object.freeze({ url: candidate.url, columns: candidate.columns, rows: candidate.rows, ...(animations ? { animations } : {}), ...(colormaps ? { colormaps } : {}) });
    } else if (page.revision !== revision || page.atlas !== undefined && JSON.stringify(page.atlas) !== JSON.stringify(atlas)) throw new Error('观看素材已更新，请重新加载。');
    for (const entry of page.models) {
      if (!entry || !Number.isSafeInteger(entry.stateId) || entry.stateId < 0 || entry.stateId > 2147483647 || models.has(entry.stateId)) throw new Error('观看模型编号无效或重复。');
      const model = validateViewerModel(entry.model, /** @type {Atlas} */ (atlas).columns * /** @type {Atlas} */ (atlas).rows);
      models.set(entry.stateId, model);
    }
    for (const entry of aliases) {
      if (!entry || Object.keys(entry).length !== 2 || !Number.isSafeInteger(entry.stateId) || entry.stateId < 0 || entry.stateId > 2147483647 ||
          !Number.isSafeInteger(entry.modelStateId) || models.has(entry.stateId) || !models.has(entry.modelStateId)) throw new Error('观看模型引用无效。');
      models.set(entry.stateId, /** @type {Model} */ (models.get(entry.modelStateId)));
    }
    if (page.nextCursor === undefined || page.nextCursor === null) {
      const selectedAtlas = /** @type {Atlas} */ (atlas), address = new URL(selectedAtlas.url, origin);
      if (address.origin !== new URL(origin).origin || !address.pathname.startsWith('/api/viewer/bots/' + encodeURIComponent(botName) + '/resources/' + revision + '/')) throw new Error('观看图集不属于当前角色或素材版本。');
      const image = await loadImage(selectedAtlas, origin, signal);
      if (signal.aborted) { image.close(); throw new DOMException('观看已经关闭。', 'AbortError'); }
      try { return Object.freeze({ revision, models, atlas: selectedAtlas, image, colormaps: await readColormaps(selectedAtlas.colormaps,origin,signal) }); }
      catch(error) { image.close(); throw error; }
    }
    if (typeof page.nextCursor !== 'string' || !page.nextCursor || page.nextCursor.length > 200 || cursors.has(page.nextCursor)) throw new Error('观看模型分页无效。');
    cursors.add(page.nextCursor); path = base + '/after/' + encodeURIComponent(page.nextCursor);
  }
  throw new Error('观看模型分页超过上限。');
}

/** @param {{container:HTMLElement,status:HTMLElement,authorize:()=>Promise<string>,onUnauthorized:()=>void}} options */
export function createViewerPanel({ container, status, authorize, onUnauthorized }) {
  let generation = 0, disposed = false, issue = '';
  let connectionState = 'closed';
  const stateLabels = /** @type {Record<string,string>} */ ({ connecting: '正在连接角色画面…', recovering: '观看连接中断，正在重新同步…', live: '角色画面已同步。', resourcesChanged: '观看素材已更新，正在重新载入…', closed: '观看已停止。' });
  function renderStatus() { status.textContent = issue || stateLabels[connectionState] || ''; }
  /** @type {ReturnType<typeof createApi>|null} */ let api = null;
  /** @type {AbortController|null} */ let controller = null;
  /** @type {ReturnType<typeof createViewerRenderer>|null} */ let renderer = null;
  /** @type {ReturnType<typeof createViewerConnection>|null} */ let connection = null;
  /** @type {ImageBitmap|null} */ let image = null;
  function closeSession() {
    generation++; controller?.abort(); controller = null; api?.close(); api = null;
    connection?.close(); connection = null; renderer?.dispose(); renderer = null; image?.close(); image = null; issue = '';
  }
  /** @param {string} name */
  async function open(name) {
    if (disposed) return;
    closeSession(); const current = generation; controller = new AbortController(); api = createApi(onUnauthorized);
    const selectedApi = api, selectedSignal = controller.signal;
    status.textContent = '正在载入观看素材…';
    try {
      const assets = await loadViewerAssets({ get: selectedApi.get, botName: name, origin: location.origin, signal: selectedSignal });
      if (disposed || current !== generation) { assets.image.close(); return; }
      image = assets.image;
      renderer = createViewerRenderer({ container, models: assets.models, image, columns: assets.atlas.columns, rows: assets.atlas.rows,
        animations: assets.atlas.animations, colormaps: assets.colormaps,
        onIssue: value => { if (current === generation) { issue = value; renderStatus(); } } });
      const selectedRenderer = renderer;
      connection = createViewerConnection({ origin: location.origin, botName: name, resourceRevision: assets.revision, authorize,
        onSnapshot: value => { if (current === generation) { if (value) selectedRenderer.apply(value); else selectedRenderer.clear(); } },
        onEffects: values => { if (current === generation) selectedRenderer.effects(values); },
        onResourceChange: () => { if (current === generation) void open(name); },
        onState: value => {
          if (current !== generation) return;
          connectionState = value; renderStatus();
        }
      });
      connection.start();
    } catch (error) {
      if (current !== generation || disposed) return;
      closeSession(); status.textContent = message(error);
    }
  }
  return Object.freeze({ open, close() { closeSession(); status.textContent = '观看已停止。'; },
    dispose() { if (disposed) return; closeSession(); disposed = true; },
    inspect: () => ({ active: connection !== null, renderer: renderer?.inspect() ?? null }) });
}
