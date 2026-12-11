import { validateViewerModel } from '../../viewer/sectionMesh.js';
import { validateViewerAnimations } from '../../viewer/textureAnimation.js';
import { HttpBoundaryError } from './requestPolicy.js';

const resourceKey = /^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,127}$/;
/** @param {string} target */
export function resolveViewerRoute(target) {
  const match = /^\/api\/viewer\/bots\/([^/]+)\/(?:models(?:\/after\/([A-Za-z0-9_.-]{1,200}))?|resources\/([A-Za-z0-9_.-]{1,128})\/([A-Za-z0-9_.-]{1,128}))$/.exec(target);
  if (!match) return null;
  let botName;
  try { botName = decodeURIComponent(match[1]); } catch { throw new HttpBoundaryError(400, 'invalidParameters', '角色名称无效。'); }
  if (!botName || botName.length > 64 || /[\u0000-\u001f\u007f]/.test(botName)) throw new HttpBoundaryError(400, 'invalidParameters', '角色名称无效。');
  if (match[3] && (!resourceKey.test(match[3]) || !resourceKey.test(match[4]))) return null;
  return match[3] ? { kind: 'resource', botName, revision: match[3], name: match[4] } : { kind: 'models', botName, cursor: match[2] };
}

/** @param {import('../../contracts/viewer.js').ViewerModelsPage} value @param {string} botName */
export function viewerModelsResponse(value, botName) {
  const page = value, keys = Object.keys(page), aliases = page.aliases ?? [];
  if (keys.some(key => !['revision', 'models', 'aliases', 'atlas', 'nextCursor'].includes(key)) || !['revision', 'models', 'atlas', 'nextCursor'].every(key => keys.includes(key)) ||
      typeof page.revision !== 'string' || !resourceKey.test(page.revision) || !Array.isArray(page.models) ||
      !Array.isArray(aliases) || !page.models.length && !aliases.length || page.models.length + aliases.length > 128 || page.nextCursor !== null &&
      (typeof page.nextCursor !== 'string' || !/^[A-Za-z0-9_.-]{1,200}$/.test(page.nextCursor))) throw new Error('观看模型目录无效。');
  const atlas = page.atlas;
  if (!atlas || Object.keys(atlas).some(key => !['url','columns','rows','animations','colormaps'].includes(key)) || typeof atlas.url !== 'string' ||
      !Number.isSafeInteger(atlas.columns) || atlas.columns < 1 || atlas.columns > 256 ||
      !Number.isSafeInteger(atlas.rows) || atlas.rows < 1 || atlas.rows > 256) throw new Error('观看图集描述无效。');
  const prefix = '/api/viewer/bots/' + encodeURIComponent(botName) + '/resources/' + page.revision + '/';
  if (!atlas.url.startsWith(prefix) || !resourceKey.test(atlas.url.slice(prefix.length))) throw new Error('观看图集不属于当前角色或素材版本。');
  const animations = atlas.animations === undefined ? undefined : validateViewerAnimations(atlas.animations, atlas.columns * atlas.rows);
  const colormaps = atlas.colormaps;
  if (colormaps !== undefined && (!colormaps || Object.keys(colormaps).length !== 2 || !['grass','foliage'].every(key => {
    const url = colormaps[/** @type {'grass'|'foliage'} */ (key)];
    return typeof url === 'string' && url.startsWith(prefix) && resourceKey.test(url.slice(prefix.length));
  }))) throw new Error('观看色表不属于当前角色或素材版本。');
  const known = new Set();
  const models = page.models.map(entry => {
    if (!entry || Object.keys(entry).length !== 2 || !Number.isSafeInteger(entry.stateId) || entry.stateId < 0 ||
        entry.stateId > 2147483647 || known.has(entry.stateId)) throw new Error('观看模型编号无效。');
    const model = validateViewerModel(entry.model, atlas.columns * atlas.rows);
    known.add(entry.stateId);
    return Object.freeze({ stateId: entry.stateId, model });
  });
  const references = aliases.map(entry => {
    if (!entry || Object.keys(entry).length !== 2 || !Number.isSafeInteger(entry.stateId) || entry.stateId < 0 || entry.stateId > 2147483647 ||
        !Number.isSafeInteger(entry.modelStateId) || entry.modelStateId < 0 || entry.modelStateId > 2147483647 || known.has(entry.stateId)) throw new Error('观看模型引用无效。');
    known.add(entry.stateId); return Object.freeze({ stateId: entry.stateId, modelStateId: entry.modelStateId });
  });
  const result = Object.freeze({ revision: page.revision, models, ...(page.aliases ? { aliases: references } : {}),
    atlas: Object.freeze({ url: atlas.url, columns: atlas.columns, rows: atlas.rows, ...(animations ? { animations } : {}),
      ...(colormaps ? { colormaps: Object.freeze({ ...colormaps }) } : {}) }), nextCursor: page.nextCursor });
  if (Buffer.byteLength(JSON.stringify(result)) > 262144) throw new Error('观看模型页超过大小上限。');
  return result;
}

/** @param {import('../../contracts/viewer.js').ViewerResource} value */
export function viewerResourceResponse(value) {
  if (!value || Object.keys(value).length !== 2 || value.mimeType !== 'image/png' || !(value.bytes instanceof Uint8Array) ||
      value.bytes.length < 24 || value.bytes.length > 8388608) throw new Error('观看资源类型或大小无效。');
  const bytes = Buffer.from(value.bytes);
  if ([137, 80, 78, 71, 13, 10, 26, 10].some((byte, index) => bytes[index] !== byte)) throw new Error('观看资源格式无效。');
  const width = bytes.readUInt32BE(16), height = bytes.readUInt32BE(20);
  if (!width || !height || width * height > 16777216) throw new Error('观看资源尺寸无效。');
  return bytes;
}
