import { resolve, join } from 'node:path';
import { createHash } from 'node:crypto';
import { validateViewerModel } from './sectionMesh.js';
import { validateViewerAnimations } from './textureAnimation.js';
import { readViewerResourceFile } from './resourceFile.js';

/** @param {Uint8Array|string} bytes */
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
/** 已烘焙素材目录的单Bot只读端口。
 * @param {{directory:string,botName:string}} options */
export async function createViewerResources({ directory, botName }) {
  if (typeof botName !== 'string' || !botName || botName.length > 64 || /[\u0000-\u001f\u007f]/.test(botName)) throw new TypeError('观看角色名称无效。');
  const root = resolve(directory), manifestBytes = await readViewerResourceFile(join(root, 'manifest.json'), 2097152);
  const manifest = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(manifestBytes));
  const { revision, ...base } = manifest;
  if (manifest.schemaVersion !== 1 || manifest.kind !== 'clientViewerResources' || manifest.gameVersion !== '1.21.1' || manifest.protocol !== 767 || manifest.dataVersion !== 3955 ||
      ![1, 2, 3, 4, 5].includes(manifest.importerVersion) || !/^[a-f0-9]{64}$/.test(revision) || digest(JSON.stringify(base)) !== revision ||
      !/^[a-f0-9]{64}$/.test(manifest.sourceSha256) || !Number.isSafeInteger(manifest.pages) || manifest.pages < 1 || manifest.pages > 512 ||
      !Array.isArray(manifest.files) || manifest.atlas?.file !== 'atlas.png' ||
      !Number.isSafeInteger(manifest.atlas.columns) || manifest.atlas.columns < 1 || manifest.atlas.columns > 256 ||
      !Number.isSafeInteger(manifest.atlas.rows) || manifest.atlas.rows < 1 || manifest.atlas.rows > 256) throw new Error('观看素材清单或版本无效。');
  const animations = manifest.atlas.animations === undefined ? undefined : validateViewerAnimations(manifest.atlas.animations, manifest.atlas.columns * manifest.atlas.rows);
  const colormaps = manifest.atlas.colormaps;
  if (colormaps !== undefined && (manifest.importerVersion < 3 || !colormaps || Object.keys(colormaps).length !== 2 ||
      colormaps.grass !== 'grass.png' || colormaps.foliage !== 'foliage.png')) throw new Error('观看生物群系色表清单无效。');
  if (manifest.files.length !== manifest.pages + (colormaps ? 5 : 3)) throw new Error('观看素材文件数量无效。');
  const coverage = manifest.coverage;
  if (!coverage || !['states','available','unavailable','uniqueModels'].every(name => Number.isSafeInteger(coverage[name]) && coverage[name] >= 0 && coverage[name] <= 32768) ||
      coverage.available + coverage.unavailable !== coverage.states || coverage.available < 1 || coverage.uniqueModels > coverage.available) throw new Error('观看素材覆盖信息无效。');
  /** @type {Map<string,{file:string,bytes:number,sha256:string}>} */ const files = new Map();
  let total = 0;
  for (const entry of manifest.files) {
    if (!entry || !/^(?:atlas\.png|grass\.png|foliage\.png|coverage\.json|source-models\.json|models-(?:0|[1-9][0-9]*)\.json)$/.test(entry.file) || files.has(entry.file) ||
        !Number.isSafeInteger(entry.bytes) || entry.bytes < 1 || entry.bytes > (entry.file.endsWith('.png') ? 8388608 : entry.file.startsWith('models-') ? 262144 : 67108864) ||
        !/^[a-f0-9]{64}$/.test(entry.sha256)) throw new Error('观看素材条目无效。');
    files.set(entry.file, entry); total += entry.bytes;
  }
  if (total > 134217728 || !files.has('coverage.json') || !files.has('source-models.json') || !files.has('atlas.png') ||
      Boolean(colormaps) !== (files.has('grass.png') && files.has('foliage.png')) ||
      Array.from({ length: manifest.pages }, (_,index) => 'models-' + index + '.json').some(name => !files.has(name))) throw new Error('观看素材集合不完整或超过上限。');
  /** @param {string} name @param {AbortSignal} signal */
  async function read(name, signal) {
    signal.throwIfAborted(); const entry = files.get(name);
    if (!entry) throw new Error('观看资源不存在。');
    const bytes = await readViewerResourceFile(join(root, name), entry.bytes, { signal });
    if (bytes.length !== entry.bytes || digest(bytes) !== entry.sha256) throw new Error('观看资源内容与清单不匹配。');
    return bytes;
  }
  /** @param {{cursor?:string,signal:AbortSignal}} options @returns {Promise<import('../contracts/viewer.js').ViewerModelsPage>} */
  async function models({ cursor, signal }) {
    const index = cursor === undefined ? 0 : /^(?:0|[1-9][0-9]*)$/.test(cursor) ? Number(cursor) : -1;
    if (!Number.isSafeInteger(index) || index < 0 || index >= manifest.pages) throw new TypeError('观看模型分页无效。');
    const page = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(await read('models-' + index + '.json', signal)));
    if (!Array.isArray(page.models) || !Array.isArray(page.aliases) || page.models.length + page.aliases.length < 1 ||
        page.models.length + page.aliases.length > 128 || page.nextCursor !== (index + 1 === manifest.pages ? null : String(index + 1))) throw new Error('观看模型页无效。');
    const models = page.models.map((/** @type {any} */ entry) => {
      if (!entry || !Number.isSafeInteger(entry.stateId) || entry.stateId < 0 || entry.stateId > 2147483647) throw new Error('观看模型状态无效。');
      return Object.freeze({ stateId: entry.stateId, model: validateViewerModel(entry.model, manifest.atlas.columns * manifest.atlas.rows) });
    });
    const aliases = page.aliases.map((/** @type {any} */ entry) => {
      if (!entry || ![entry.stateId, entry.modelStateId].every(value => Number.isSafeInteger(value) && value >= 0 && value <= 2147483647)) throw new Error('观看模型引用无效。');
      return Object.freeze({ stateId: entry.stateId, modelStateId: entry.modelStateId });
    });
    const prefix = '/api/viewer/bots/' + encodeURIComponent(botName) + '/resources/' + revision + '/';
    return Object.freeze({ revision, models: Object.freeze(models), aliases: Object.freeze(aliases), atlas: Object.freeze({
      url: prefix + 'atlas.png', columns: manifest.atlas.columns, rows: manifest.atlas.rows,
      ...(animations ? { animations } : {}),
      ...(colormaps ? { colormaps: Object.freeze({ grass: prefix + colormaps.grass, foliage: prefix + colormaps.foliage }) } : {}) }), nextCursor: page.nextCursor });
  }
  /** @param {{revision:string,name:string,signal:AbortSignal}} options @returns {Promise<import('../contracts/viewer.js').ViewerResource>} */
  async function resource({ revision: requested, name, signal }) {
    if (requested !== revision || name !== 'atlas.png' && (!colormaps || !['grass.png', 'foliage.png'].includes(name))) throw new TypeError('观看资源版本或名称无效。');
    return Object.freeze({ mimeType: 'image/png', bytes: await read(name, signal) });
  }
  return Object.freeze({ models, resource, revision, coverage: Object.freeze({ ...coverage }) });
}
