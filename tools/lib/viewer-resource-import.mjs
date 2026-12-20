import fs, { writeFile, mkdtemp, rm, realpath, lstat } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { resolve, join, relative, sep, isAbsolute, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { PNG } from 'pngjs';
import { minecraftBlockRules } from '../../src/adapters/minecraft/blockRulesData.js';
import { minecraftBlockMotion } from '../../src/adapters/minecraft/blockMotionData.js';
import { minecraftBlockRender } from '../../src/adapters/minecraft/blockRenderData.js';
import { validateViewerModel } from '../../src/viewer/sectionMesh.js';
import { validateViewerAnimations } from '../../src/viewer/textureAnimation.js';
import { readViewerResourceFile } from '../../src/viewer/resourceFile.js';
import { directoryChain } from './output-directory.mjs';
import { readViewerArchive } from './viewer-archive.mjs';
import { createViewerModelBaker, selectViewerModels, ViewerAssetError } from './viewer-model-bake.mjs';

const projectRoot = fileURLToPath(new URL('../../', import.meta.url));
const fluidBlocks = new Set(['minecraft:water', 'minecraft:lava', 'minecraft:bubble_column']);
const entityRenderedBlocks = new Set(['minecraft:chest', 'minecraft:trapped_chest', 'minecraft:ender_chest', 'minecraft:moving_piston',
  'minecraft:end_portal', 'minecraft:end_gateway', 'minecraft:conduit', 'minecraft:decorated_pot', 'minecraft:shulker_box']);
/** @param {Uint8Array|string} bytes */
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
/** @typedef {Readonly<{stateId:number,name:string,properties:Readonly<Record<string,string>>,isAir:boolean}>} BlockState */

/** @param {string} root @param {string} temporary @param {import('node:fs').Stats} source */
async function verifyTemporary(root,temporary,source){
  const current=await lstat(temporary);
  if(!current.isDirectory()||current.isSymbolicLink()||current.dev!==source.dev||current.ino!==source.ino||
    dirname(temporary)!==root||relative(root,await realpath(root))!==''||
    relative(temporary,await realpath(temporary))!=='')throw new Error('观看缓存临时目录已改变。');
}

/** @param {string} target */
async function existingTarget(target){
  try{await lstat(target);return true;}
  catch(error){
    if(/** @type {NodeJS.ErrnoException} */(error).code==='ENOENT')return false;
    throw error;
  }
}

/** 同一缓存根下原子改名。目标已存在时必须走完整内容校验。短暂占用且目标不存在时只重试原目录。
 * @param {string} root @param {string} temporary @param {string} target @param {import('node:fs').Stats} source */
async function publishCache(root,temporary,target,source){
  const backoff=[25,50,100,200];
  for(let attempt=0;;attempt++){
    await verifyTemporary(root,temporary,source);
    // POSIX 可以用 rename 替换已有的空目录。发布前和并发冲突后都检查目标。
    if(await existingTarget(target))return false;
    try{
      await fs.rename(temporary,target);
      return true;
    }catch(error){
      const code=/** @type {NodeJS.ErrnoException} */(error).code??'';
      const busy=['EPERM','EACCES','EBUSY'].includes(code);
      if(!busy&&code!=='EEXIST'&&code!=='ENOTEMPTY')throw error;
      if(await existingTarget(target))return false;
      if(!busy||attempt>=backoff.length)throw error;
      await delay(backoff[attempt]);
    }
  }
}

/** 将合法持有的固定版本客户端素材烘焙到仓库外。未支持状态按具体资源记录，已读取的来源JSON保存在缓存中。
 * @param {{clientJar:string,outputDirectory:string,states?:readonly BlockState[]}} options */
export async function importViewerResources({ clientJar, outputDirectory, states }) {
  const output = resolve(outputDirectory), relativeOutput = relative(projectRoot, output);
  if (!relativeOutput || relativeOutput !== '..' && !relativeOutput.startsWith('..' + sep) && !isAbsolute(relativeOutput)) throw new Error('观看素材缓存必须位于源码仓库外。');
  const input = await lstat(clientJar);
  if (!input.isFile() || input.isSymbolicLink() || input.size > 134217728) throw new Error('客户端JAR必须是有界普通文件。');
  const bytes = await readViewerResourceFile(clientJar, 134217728, { singleLink: false }), sourceSha256 = digest(bytes), archive = readViewerArchive(bytes);
  const version = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(archive.read('version.json', 65536)));
  if (version.id !== '1.21.1' || version.protocol_version !== 767 || version.world_version !== 3955) throw new Error('客户端必须为Java 1.21.1、protocol 767、DataVersion 3955。');
  /** @type {Map<string,unknown>} */ const jsonSources = new Map();
  /** @type {Map<string,{image:PNG,layer:'solid'|'cutout'|'translucent',frameWidth:number,frameHeight:number,frames:{index:number,durationTicks:number}[],interpolate:boolean}>} */ const textures = new Map();
  /** @param {string} key */
  function json(key) {
    if (jsonSources.has(key)) return jsonSources.get(key);
    const split = key.indexOf('/'), kind = key.slice(0, split), location = key.slice(split + 1), [namespace, name] = location.split(':');
    const path = 'assets/' + namespace + '/' + kind + '/' + name + '.json';
    if (!archive.has(path)) throw new ViewerAssetError('missingAsset', path);
    const value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(archive.read(path)));
    jsonSources.set(key, value); return value;
  }
  /** @param {string} location */
  function texture(location) {
    const existing = textures.get(location); if (existing) return existing;
    const [namespace, name] = location.split(':'), path = 'assets/' + namespace + '/textures/' + name + '.png';
    if (!archive.has(path)) throw new ViewerAssetError('missingTexture', path);
    let animation = /** @type {any} */ (null);
    if (archive.has(path + '.mcmeta')) {
      const metadata = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(archive.read(path + '.mcmeta', 65536)));
      jsonSources.set('metadata/' + location, metadata);
      animation = metadata.animation ?? null;
    }
    const data = archive.read(path), width = data.length >= 24 ? data.readUInt32BE(16) : 0, height = data.length >= 24 ? data.readUInt32BE(20) : 0;
    if (!width || !height || width > 4096 || height > 4096 || width * height > 16777216 ||
        [137,80,78,71,13,10,26,10].some((value,index) => data[index] !== value)) throw new ViewerAssetError('unsupportedTextureDimensions', path);
    if (animation !== null && (typeof animation !== 'object' || Array.isArray(animation))) throw new ViewerAssetError('invalidTextureAnimation', path);
    const frameWidth = animation ? animation.width ?? (animation.height === undefined ? Math.min(width,height) : width) : width;
    const frameHeight = animation ? animation.height ?? (animation.width === undefined ? Math.min(width,height) : height) : height;
    const frameTime = animation?.frametime ?? 1, interpolate = animation?.interpolate ?? false;
    if (![frameWidth,frameHeight].every(value => Number.isSafeInteger(value) && value >= 1 && value <= 256) ||
        width % frameWidth || height % frameHeight || !Number.isSafeInteger(frameTime) || frameTime < 1 || frameTime > 2147483647 || typeof interpolate !== 'boolean') throw new ViewerAssetError('invalidTextureFrameSize', path);
    const count = width / frameWidth * (height / frameHeight);
    if (count > 1024 || animation?.frames !== undefined && !Array.isArray(animation.frames)) throw new ViewerAssetError('invalidTextureFrames', path);
    const sequence = animation?.frames?.length ? animation.frames : Array.from({ length: count }, (_,index) => index);
    if (sequence.length > 1024) throw new ViewerAssetError('textureFrameBudget', path);
    const frames = sequence.map((/** @type {any} */ value) => {
      const index = typeof value === 'number' ? value : value?.index, durationTicks = typeof value === 'number' ? frameTime : value?.time ?? frameTime;
      if (!Number.isSafeInteger(index) || index < 0 || index >= count || !Number.isSafeInteger(durationTicks) || durationTicks < 1 || durationTicks > 2147483647) throw new ViewerAssetError('invalidTextureFrame', path);
      return { index, durationTicks };
    });
    const image = PNG.sync.read(data, { checkCRC: true });
    let layer = /** @type {'solid'|'cutout'|'translucent'} */ ('solid');
    for (const frame of new Set(frames.map((/** @type {{index:number}} */ frame) => frame.index))) {
      const left = frame % (width / frameWidth) * frameWidth, top = Math.floor(frame / (width / frameWidth)) * frameHeight;
      for (let y = 0; y < frameHeight; y++) for (let x = 0; x < frameWidth; x++) {
        const alpha = image.data[((top+y)*width+left+x)*4+3];
        if (alpha > 0 && alpha < 255) layer = 'translucent';
        else if (alpha === 0 && layer === 'solid') layer = 'cutout';
      }
    }
    const selected = { image, layer, frameWidth, frameHeight, frames, interpolate }; textures.set(location, selected); return selected;
  }
  const baker = createViewerModelBaker({ json, texture });
  const catalog = states ?? Array.from({ length: minecraftBlockRules.stateCount }, (_, stateId) => minecraftBlockRules.stateById(stateId));
  if (!catalog.length || catalog.length > 32768 || new Set(catalog.map(state => state.stateId)).size !== catalog.length ||
      catalog.some(state => !Number.isSafeInteger(state.stateId) || state.stateId < 0 || state.stateId > 2147483647 || typeof state.name !== 'string' ||
        typeof state.isAir !== 'boolean' || !state.properties || Object.values(state.properties).some(value => typeof value !== 'string'))) throw new Error('观看状态目录无效。');
  /** @type {{stateId:number,model:import('./viewer-model-bake.mjs').Model}[]} */ const drafts = [];
  /** @type {Map<string,{blockName:string,reason:string,resource:string,stateIds:number[]}>} */ const unavailable = new Map();
  for (const state of [...catalog].sort((left,right) => left.stateId-right.stateId)) {
    try {
      if (entityRenderedBlocks.has(state.name) || state.name !== 'minecraft:piston_head' &&
          /_(?:bed|sign|banner|skull|head|shulker_box)$/.test(state.name)) throw new ViewerAssetError('blockEntityRendererRequired', state.name);
      const model = state.isAir || fluidBlocks.has(state.name) ? { faces: [], occlusionMask: 0, cullGroup: null, layer: /** @type {const} */ ('solid') } :
        baker.bake(selectViewerModels(json('blockstates/' + state.name), state.properties), state.name, state.properties);
      if (state.stateId < minecraftBlockMotion.stateCount) {
        model.render = minecraftBlockRender(state.stateId);
        const fluid = minecraftBlockMotion.stateById(state.stateId).fluid;
        if (fluid) {
          const stillTexture = 'minecraft:block/' + fluid.kind + '_still', flowTexture = 'minecraft:block/' + fluid.kind + '_flow';
          const overlayTexture = fluid.kind === 'water' ? 'minecraft:block/water_overlay' : null;
          for (const name of [stillTexture,flowTexture,overlayTexture]) if (name) texture(name);
          model.fluid = { kind:fluid.kind,amount:fluid.amount,falling:fluid.falling,ownHeight:fluid.ownHeight,stillTexture,flowTexture,overlayTexture };
        } else if (fluidBlocks.has(state.name)) throw new ViewerAssetError('unknownFluidState',state.name);
      } else if (fluidBlocks.has(state.name)) throw new ViewerAssetError('unknownFluidState',state.name);
      drafts.push({ stateId: state.stateId, model });
    } catch (error) {
      if (!(error instanceof ViewerAssetError)) throw error;
      const key = state.name + '\n' + error.code + '\n' + error.resource;
      let group = unavailable.get(key);
      if (!group) { group = { blockName: state.name, reason: error.code, resource: error.resource, stateIds: [] }; unavailable.set(key, group); }
      group.stateIds.push(state.stateId);
    }
  }
  if (!drafts.length) throw new Error('客户端中没有当前观看器可烘焙的状态。');
  /** @param {import('./viewer-model-bake.mjs').Model} model @returns {string[]} */
  const modelTextures = model => [...model.faces.map(face => face.texture),
    ...(model.fluid ? [model.fluid.stillTexture,model.fluid.flowTexture,...(model.fluid.overlayTexture ? [model.fluid.overlayTexture] : [])] : []),
    ...(model.parts ?? []).flatMap(part => part.variants.flatMap(variant => modelTextures(variant.model)))];
  const names = [...new Set(drafts.flatMap(entry => modelTextures(entry.model)))].sort();
  const edge = Math.max(1, ...names.flatMap(name => { const value = /** @type {NonNullable<ReturnType<typeof textures.get>>} */ (textures.get(name)); return [value.frameWidth,value.frameHeight]; }));
  const tiles = names.flatMap(name => [...new Set(/** @type {NonNullable<ReturnType<typeof textures.get>>} */ (textures.get(name)).frames.map(frame => frame.index))].map(frame => ({name,frame})));
  const columns = Math.max(1, Math.ceil(Math.sqrt(tiles.length))), rows = Math.max(1, Math.ceil(tiles.length / columns));
  if (edge * edge * columns * rows > 16777216 || columns > 256 || rows > 256) throw new Error('观看图集像素量超过上限。');
  const atlas = new PNG({ width: columns * edge, height: rows * edge });
  /** @type {Map<string,number>} */ const textureIds = new Map();
  /** @type {Map<string,Map<number,number>>} */ const frameIds = new Map();
  for (let index = 0; index < tiles.length; index++) {
    const {name,frame} = tiles[index], value = /** @type {NonNullable<ReturnType<typeof textures.get>>} */ (textures.get(name)), source = value.image;
    let ids = frameIds.get(name); if (!ids) { ids = new Map(); frameIds.set(name,ids); } ids.set(frame,index);
    if (!textureIds.has(name)) textureIds.set(name,index);
    const left = frame % (source.width/value.frameWidth) * value.frameWidth, top = Math.floor(frame/(source.width/value.frameWidth)) * value.frameHeight;
    for (let y = 0; y < edge; y++) for (let x = 0; x < edge; x++) {
      const from = ((top+Math.floor(y*value.frameHeight/edge))*source.width+left+Math.floor(x*value.frameWidth/edge))*4;
      const to = ((Math.floor(index / columns) * edge + y) * atlas.width + index % columns * edge + x) * 4;
      source.data.copy(atlas.data, to, from, from + 4);
    }
  }
  const atlasBytes = PNG.sync.write(atlas, { colorType: 6 });
  if (atlasBytes.length > 8388608) throw new Error('观看图集文件超过上限。');
  const animations = names.filter(name => /** @type {NonNullable<ReturnType<typeof textures.get>>} */ (textures.get(name)).frames.length > 1).map(name => {
    const value = /** @type {NonNullable<ReturnType<typeof textures.get>>} */ (textures.get(name));
    return { texture: /** @type {number} */ (textureIds.get(name)), interpolate: value.interpolate,
      frames: value.frames.map(frame => ({ texture: /** @type {number} */ (frameIds.get(name)?.get(frame.index)), durationTicks: frame.durationTicks })) };
  });
  const atlasMetadata = { file: 'atlas.png', columns, rows, ...(animations.length ? { animations } : {}) };
  validateViewerAnimations(animations, columns * rows);
  /** @type {Map<string,Buffer>} */ const files = new Map([['atlas.png', atlasBytes]]);
  const colorPaths = ['grass', 'foliage'].map(name => 'assets/minecraft/textures/colormap/' + name + '.png');
  if (colorPaths.some(path => archive.has(path))) {
    if (!colorPaths.every(path => archive.has(path))) throw new Error('客户端草与叶色表不完整。');
    for (const [index, path] of colorPaths.entries()) {
      const bytes = archive.read(path, 8388608);
      if (bytes.length < 24 || [137,80,78,71,13,10,26,10].some((byte,offset) => bytes[offset] !== byte) ||
          bytes.readUInt32BE(16) !== 256 || bytes.readUInt32BE(20) !== 256) throw new Error('客户端生物群系色表必须为256×256 PNG。');
      PNG.sync.read(bytes, { checkCRC: true });
      files.set(index === 0 ? 'grass.png' : 'foliage.png', bytes);
    }
    /** @type {any} */ (atlasMetadata).colormaps = { grass: 'grass.png', foliage: 'foliage.png' };
  }
  const metadataBytes = Buffer.byteLength(JSON.stringify(atlasMetadata)) + 1024, pageBudget = 262144 - metadataBytes;
  if (pageBudget < 32768) throw new Error('观看动画目录超过单页上限。');
  /** @type {Map<string,number>} */ const shared = new Map();
  /** @type {({stateId:number,model:import('../../src/contracts/viewer.js').ViewerBlockModel}|{stateId:number,modelStateId:number})[]} */ const entries = [];
  /** @param {import('./viewer-model-bake.mjs').Model} model @returns {import('../../src/contracts/viewer.js').ViewerBlockModel} */
  const resolveTextures = model => ({ occlusionMask: model.occlusionMask, cullGroup: model.cullGroup, layer: model.layer,
    faces: model.faces.map(face => ({ ...face, texture: /** @type {number} */ (textureIds.get(face.texture)) })),
    ...(model.render ? {render:model.render} : {}),
    ...(model.fluid ? {fluid:{...model.fluid,stillTexture:/** @type {number} */(textureIds.get(model.fluid.stillTexture)),
      flowTexture:/** @type {number} */(textureIds.get(model.fluid.flowTexture)),overlayTexture:model.fluid.overlayTexture===null?null:/** @type {number} */(textureIds.get(model.fluid.overlayTexture)),
      uvShrink:Math.fround(4/Math.max(atlas.width,atlas.height))}} : {}),
    ...(model.parts ? { parts: model.parts.map(part => ({ random: part.random, variants: part.variants.map(variant => ({ weight: variant.weight, model: resolveTextures(variant.model) })) })) } : {}) });
  for (const entry of drafts) {
    const model = validateViewerModel(resolveTextures(entry.model));
    const key = digest(JSON.stringify(model)), previous = shared.get(key);
    if (previous === undefined) { shared.set(key, entry.stateId); entries.push({ stateId: entry.stateId, model }); }
    else entries.push({ stateId: entry.stateId, modelStateId: previous });
  }
  let batch = /** @type {typeof entries} */ ([]), pageIndex = 0;
  /** @param {typeof entries} batch @param {number} index @param {boolean} last */
  const page = (batch, index, last) => Buffer.from(JSON.stringify({ models: batch.filter(value => 'model' in value),
    aliases: batch.filter(value => 'modelStateId' in value), nextCursor: last ? null : String(index + 1) }));
  for (const entry of entries) {
    if (batch.length && (batch.length >= 128 || page([...batch, entry], pageIndex, false).length > pageBudget)) {
      files.set('models-' + pageIndex + '.json', page(batch, pageIndex, false)); pageIndex++; batch = [];
    }
    batch.push(entry);
  }
  files.set('models-' + pageIndex + '.json', page(batch, pageIndex, true));
  if (pageIndex >= 512 || [...files].filter(([name]) => name.startsWith('models-')).reduce((sum,[,bytes]) => sum + bytes.length + metadataBytes,0) > 67108864) throw new Error('观看模型分页超过上限。');
  const coverage = { states: catalog.length, available: drafts.length, unavailable: catalog.length - drafts.length, uniqueModels: shared.size, details: [...unavailable.values()] };
  files.set('coverage.json', Buffer.from(JSON.stringify(coverage)));
  files.set('source-models.json', Buffer.from(JSON.stringify(Object.fromEntries([...jsonSources].sort(([left],[right]) => left.localeCompare(right))))));
  if ([...files].some(([name,bytes]) => bytes.length > (name.endsWith('.png') ? 8388608 : name.startsWith('models-') ? 262144 : 67108864)) ||
      [...files.values()].reduce((sum,bytes) => sum+bytes.length,0) > 134217728) throw new Error('观看资源集合超过加载上限。');
  const base = { schemaVersion: 1, kind: 'clientViewerResources', gameVersion: '1.21.1', protocol: 767, dataVersion: 3955, importerVersion: 5,
    sourceSha256, atlas: atlasMetadata, pages: pageIndex + 1,
    coverage: { states: coverage.states, available: coverage.available, unavailable: coverage.unavailable, uniqueModels: coverage.uniqueModels },
    files: [...files].map(([file,bytes]) => ({ file, bytes: bytes.length, sha256: digest(bytes) })) };
  const revision = digest(JSON.stringify(base)), manifest = Buffer.from(JSON.stringify({ ...base, revision }, null, 2) + '\n');
  await directoryChain(output, true);
  const temporary = await mkdtemp(join(output, '.import-')), target = join(output, revision);
  const source=await lstat(temporary);
  let published=false;
  try {
    for (const [name,data] of files) await writeFile(join(temporary, name), data, { flag: 'wx' });
    await writeFile(join(temporary, 'manifest.json'), manifest, { flag: 'wx' });
    published=await publishCache(output,temporary,target,source);
    if(!published){
      const existing = await lstat(target);
      if (!existing.isDirectory() || existing.isSymbolicLink() || relative(target, await realpath(target)) !== '') throw new Error('已有观看资源目录不能使用链接。');
      if (!(await readViewerResourceFile(join(target, 'manifest.json'), manifest.length)).equals(manifest)) throw new Error('已有同版本观看资源内容冲突。');
      for (const [name,data] of files) {
        const named = await lstat(join(target,name));
        if (!named.isFile() || named.isSymbolicLink() || named.nlink !== 1 || !(await readViewerResourceFile(join(target, name), data.length)).equals(data)) throw new Error('已有观看资源校验失败。');
      }
    }
  } finally {
    if(!published){
      await verifyTemporary(output,temporary,source);
      await rm(temporary,{recursive:true,force:true,maxRetries:3,retryDelay:50});
    }
  }
  return Object.freeze({ directory: target, revision, ...coverage, pages: pageIndex + 1 });
}
