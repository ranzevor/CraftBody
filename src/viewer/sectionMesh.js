import { viewerMeshLimits } from '../contracts/viewer.js';
import { selectViewerModelParts } from './modelSelection.js';
import { createViewerBiomeSampler } from './biomeColor.js';
import { viewerFluidFaces } from './fluidSurface.js';

/** @typedef {import('../contracts/viewer.js').ViewerMeshSection} Section */
/** @typedef {import('../contracts/viewer.js').ViewerBlockModel} Model */
/** @typedef {import('../contracts/viewer.js').ViewerModelFace} Face */
/** @typedef {import('../contracts/viewer.js').ViewerFaceDirection} Direction */
/** @typedef {{face:Face,x:number,y:number,z:number,sky:number|null,block:number|null}} Quad */

const directions = Object.freeze({
  west: { x: -1, y: 0, z: 0, opposite: 1 }, east: { x: 1, y: 0, z: 0, opposite: 0 },
  down: { x: 0, y: -1, z: 0, opposite: 3 }, up: { x: 0, y: 1, z: 0, opposite: 2 },
  north: { x: 0, y: 0, z: -1, opposite: 5 }, south: { x: 0, y: 0, z: 1, opposite: 4 }
});
const layers = /** @type {const} */ (['solid', 'cutout', 'translucent']);

export class ViewerMeshError extends Error {
  /** @param {string} code @param {string} message */
  constructor(code, message) { super(message); this.name = 'ViewerMeshError'; this.code = code; }
}
/** @param {string} code @param {string} message @returns {never} */
function fail(code, message) { throw new ViewerMeshError(code, message); }
/** @param {unknown} value @param {number} length @param {number} minimum @param {number} maximum */
function vector(value, length, minimum, maximum) {
  if (!Array.isArray(value) || value.length !== length) fail('invalidModel', '模型向量长度无效。');
  return Object.freeze(Array.from(value, item => {
    if (typeof item !== 'number' || !Number.isFinite(item) || item < minimum || item > maximum) fail('invalidModel', '模型向量包含无效数值。');
    return item;
  }));
}
/** @param {unknown} value @param {number} length @param {'states'|'light'} kind */
function buffer(value, length, kind) {
  const prototype = kind === 'states' ? Uint32Array.prototype : Uint8Array.prototype;
  if (!ArrayBuffer.isView(value) || Object.getPrototypeOf(value) !== prototype ||
      /** @type {Uint32Array|Uint8Array} */ (value).length !== length ||
      typeof SharedArrayBuffer !== 'undefined' && value.buffer instanceof SharedArrayBuffer) fail('invalidSection', '区段数组类型、长度或所有权无效。');
}
/** @param {Section} section */
function validateSection(section) {
  if (!section || typeof section !== 'object') fail('invalidSection', '缺少网格区段。');
  for (const axis of /** @type {const} */ (['x', 'y', 'z'])) {
    const limit = axis === 'y' ? 128 : 2097152;
    if (!Number.isSafeInteger(section[axis]) || section[axis] < -limit || section[axis] >= limit) fail('invalidSection', '区段位置超出版本范围。');
  }
  buffer(section.blockStates, 4096, 'states');
  for (const light of [section.skyLight, section.blockLight]) if (light !== null) buffer(light, 2048, 'light');
  if (!section.boundaries || Object.keys(section.boundaries).length !== 6) fail('invalidSection', '区段需要六个明确的相邻边界。');
  for (const name of /** @type {Direction[]} */ (Object.keys(directions))) {
    if (!Object.hasOwn(section.boundaries, name)) fail('invalidSection', '区段相邻边界不完整。');
    const boundary = section.boundaries[name];
    if (boundary === null) continue;
    buffer(boundary.blockStates, 256, 'states');
    for (const light of [boundary.skyLight, boundary.blockLight]) if (light !== null) buffer(light, 128, 'light');
  }
  if (section.blockHalo !== undefined) buffer(section.blockHalo, 5832, 'states');
}
/** @param {Model} raw @param {number} [textureCount] @returns {Model} */
export function validateViewerModel(raw, textureCount = 65536) {
  if (!Number.isSafeInteger(textureCount) || textureCount < 1 || textureCount > 65536) fail('invalidModel', '模型图集范围无效。');
  if (!raw || typeof raw !== 'object' || !layers.includes(raw.layer) || !Number.isSafeInteger(raw.occlusionMask) ||
      raw.occlusionMask < 0 || raw.occlusionMask > 63 || raw.cullGroup !== null && (typeof raw.cullGroup !== 'string' || !raw.cullGroup || raw.cullGroup.length > 128) ||
      !Array.isArray(raw.faces) || raw.faces.length > viewerMeshLimits.maxModelFaces) fail('invalidModel', '模型面、遮挡或材质范围无效。');
  const faces = raw.faces.map(face => {
    if (!face || !Number.isSafeInteger(face.texture) || face.texture < 0 || face.texture >= textureCount ||
        face.cullFace !== null && !Object.hasOwn(directions, face.cullFace)) fail('invalidModel', '模型纹理或剔除方向无效。');
    const normal = vector(face.normal, 3, -1, 1);
    if (Math.abs(normal.reduce((sum, value) => sum + value * value, 0) - 1) > 0.0001) fail('invalidModel', '模型法线必须是单位向量。');
    if (face.colorSource !== undefined && !['grass','foliage','water'].includes(face.colorSource)) fail('invalidModel', '模型着色来源无效。');
    if (face.shade !== undefined && typeof face.shade !== 'boolean') fail('invalidModel', '模型方向明暗属性无效。');
    return Object.freeze({ positions: vector(face.positions, 12, -32, 32), uv: vector(face.uv, 8, -32, 32),
      normal, tint: vector(face.tint, 3, 0, 1), texture: face.texture, cullFace: face.cullFace,
      ...(face.colorSource === undefined ? {} : { colorSource: face.colorSource }), ...(face.shade === undefined ? {} : { shade: face.shade }) });
  });
  if (raw.parts !== undefined && (!Array.isArray(raw.parts) || raw.parts.length > 32)) fail('invalidModel', '模型随机组数量无效。');
  const parts = (/** @type {readonly import('../contracts/viewer.js').ViewerModelPart[]|undefined} */ (raw.parts))?.map(part => {
    if (!part || !['position', 'multipart'].includes(part.random) || !Array.isArray(part.variants) || !part.variants.length || part.variants.length > 64) fail('invalidModel', '模型随机组无效。');
    let weight = 0;
    const variants = (/** @type {readonly Readonly<{weight:number,model:Model}>[]} */ (part.variants)).map(variant => {
      if (!Number.isSafeInteger(variant.weight) || variant.weight < 1 || variant.model?.parts !== undefined) fail('invalidModel', '模型权重或嵌套无效。');
      weight += variant.weight;
      if (weight > 2147483647) fail('invalidModel', '模型总权重超过范围。');
      return Object.freeze({ weight: variant.weight, model: validateViewerModel(variant.model, textureCount) });
    });
    return Object.freeze({ random: part.random, variants: Object.freeze(variants) });
  });
  if (parts && (parts.length > 32 || faces.length + parts.reduce((sum,part) => sum + Math.max(...part.variants.map(variant => variant.model.faces.length)),0) > viewerMeshLimits.maxModelFaces ||
      parts.reduce((sum,part) => sum+part.variants.reduce((sum,variant) => sum+variant.model.faces.length,0),0) > 2048)) fail('invalidModel', '模型随机组超过面数预算。');
  const render = raw.render;
  if (render && ([render.solid,render.blocksMotion,render.waterOverlay].some(value => typeof value !== 'boolean') ||
      !Array.isArray(render.occlusion) || render.occlusion.length > 32 || render.occlusion.some(box => !Array.isArray(box) || box.length !== 6 ||
        box.some(value => !Number.isFinite(value) || value < -32 || value > 32) || box.slice(0,3).some((value,index) => value >= box[index+3])))) fail('invalidModel', '模型流体遮挡数据无效。');
  const fluid = raw.fluid;
  if (fluid && (!render || !['water','lava'].includes(fluid.kind) || !Number.isInteger(fluid.amount) || fluid.amount < 1 || fluid.amount > 8 ||
      typeof fluid.falling !== 'boolean' || fluid.ownHeight !== Math.fround(fluid.amount/9) ||
      fluid.uvShrink !== undefined && (!Number.isFinite(fluid.uvShrink) || fluid.uvShrink < 0 || fluid.uvShrink > 1) ||
      [fluid.stillTexture,fluid.flowTexture,...(fluid.overlayTexture === null ? [] : [fluid.overlayTexture])].some(value => !Number.isSafeInteger(value) || value < 0 || value >= textureCount))) fail('invalidModel', '模型流体状态无效。');
  return Object.freeze({ faces: Object.freeze(faces), occlusionMask: raw.occlusionMask, cullGroup: raw.cullGroup, layer: raw.layer,
    ...(parts ? { parts: Object.freeze(parts) } : {}),
    ...(render ? {render:Object.freeze({...render,occlusion:Object.freeze(render.occlusion.map(box=>Object.freeze([...box])))})} : {}),
    ...(fluid ? {fluid:Object.freeze({...fluid})} : {}) });
}
/** @param {Uint8Array|null} values @param {number} index */
function lightAt(values, index) { return values === null ? null : values[index >> 1] >> ((index & 1) * 4) & 15; }
/** @param {Section} section @param {number} x @param {number} y @param {number} z @param {Direction|null} face */
function neighbour(section, x, y, z, face) {
  const direction = face === null ? { x: 0, y: 0, z: 0 } : directions[face];
  const nextX = x + direction.x, nextY = y + direction.y, nextZ = z + direction.z;
  if (nextX >= 0 && nextX < 16 && nextY >= 0 && nextY < 16 && nextZ >= 0 && nextZ < 16) {
    const index = nextY * 256 + nextZ * 16 + nextX;
    return { state: section.blockStates[index], sky: lightAt(section.skyLight, index), block: lightAt(section.blockLight, index) };
  }
  const boundary = section.boundaries[/** @type {Direction} */ (face)];
  if (boundary === null) return null;
  const index = direction.x ? y * 16 + z : direction.y ? z * 16 + x : y * 16 + x;
  return { state: boundary.blockStates[index], sky: lightAt(boundary.skyLight, index), block: lightAt(boundary.blockLight, index) };
}
/** @param {readonly Quad[]} quads */
function geometry(quads) {
  const vertices = quads.length * 4;
  const positions = new Float32Array(vertices * 3), normals = new Float32Array(vertices * 3), colors = new Float32Array(vertices * 3);
  const uv = new Float32Array(vertices * 2), textures = new Uint16Array(vertices), skyLight = new Uint8Array(vertices), blockLight = new Uint8Array(vertices);
  const lightKnown = new Uint8Array(vertices), shade = new Uint8Array(vertices), indices = new Uint32Array(quads.length * 6);
  for (let quadIndex = 0; quadIndex < quads.length; quadIndex++) {
    const { face, x, y, z, sky, block } = quads[quadIndex], start = quadIndex * 4;
    for (let vertex = 0; vertex < 4; vertex++) {
      const offset = (start + vertex) * 3;
      positions[offset] = x + face.positions[vertex * 3]; positions[offset + 1] = y + face.positions[vertex * 3 + 1]; positions[offset + 2] = z + face.positions[vertex * 3 + 2];
      normals.set(face.normal, offset); colors.set(face.tint, offset); uv.set(face.uv.slice(vertex * 2, vertex * 2 + 2), (start + vertex) * 2);
      textures[start + vertex] = face.texture; skyLight[start + vertex] = sky ?? 0; blockLight[start + vertex] = block ?? 0;
      lightKnown[start + vertex] = (sky === null ? 0 : 1) | (block === null ? 0 : 2);
      shade[start + vertex] = face.shade === false ? 0 : 1;
    }
    indices.set([start, start + 1, start + 2, start, start + 2, start + 3], quadIndex * 6);
  }
  return Object.freeze({ positions, normals, colors, uv, textures, skyLight, blockLight, lightKnown, shade, indices });
}

/** 根据已烘焙模型生成区段局部网格。未加载邻区保留当前方块表面，未知模型明确失败。
 * @param {Section} section @param {ReadonlyMap<number,Model>} models @param {{maxFaces?:number}} [options] */
export function meshViewerSection(section, models, { maxFaces = viewerMeshLimits.maxMeshFaces } = {}) {
  validateSection(section);
  const sampleBiome = createViewerBiomeSampler(section.biomeContext);
  if (!Number.isSafeInteger(maxFaces) || maxFaces < 1 || maxFaces > viewerMeshLimits.maxMeshFaces) fail('meshCapacity', '网格面数预算无效。');
  /** @type {Map<number,Model>} */ const checked = new Map();
  /** @param {number} state */
  function model(state) {
    let value = checked.get(state);
    if (value) return value;
    const raw = Map.prototype.get.call(models, state);
    if (!raw) fail('missingModel', '当前方块缺少已烘焙的版本模型。');
    value = validateViewerModel(raw); checked.set(state, value); return value;
  }
  /** @type {Map<string,readonly Model[]>} */ const selected = new Map();
  /** @param {number} state @param {number} x @param {number} y @param {number} z */
  function chosen(state, x, y, z) {
    const source = model(state);
    if (!source.parts?.length) return [source];
    const key = state + ':' + x + ',' + y + ',' + z;
    let result = selected.get(key);
    if (!result) { result = selectViewerModelParts(source, section.x * 16 + x, section.y * 16 + y, section.z * 16 + z); selected.set(key, result); }
    return result;
  }
  /** @type {Record<Model['layer'],Quad[]>} */ const quads = { solid: [], cutout: [], translucent: [] };
  let faces = 0, unknownLightFaces = 0, unknownFluidBlocks = 0;
  /** @param {Face} face @param {Model['layer']} layer @param {number} x @param {number} y @param {number} z @param {number|null} sky @param {number|null} block */
  function addQuad(face,layer,x,y,z,sky,block) {
    if (++faces > maxFaces) fail('meshCapacity', '当前区段网格超过面数预算。');
    if (sky === null || block === null) unknownLightFaces++;
    const biomeColor = face.colorSource ? sampleBiome(face.colorSource, section.x * 16 + x, section.y * 16 + y, section.z * 16 + z) : null;
    if (face.colorSource && !biomeColor) fail('missingBiomeColor', '当前区段缺少生物群系着色数据。');
    quads[layer].push({face:biomeColor?{...face,tint:face.tint.map((value,index)=>value*biomeColor[index])}:face,x,y,z,sky,block});
  }
  /** @param {number} x @param {number} y @param {number} z */
  function fluidRead(x,y,z) {
    if(x>=0&&x<16&&y>=0&&y<16&&z>=0&&z<16)return model(section.blockStates[y*256+z*16+x]);
    const state=section.blockHalo?.[(y+1)*324+(z+1)*18+x+1];
    if(state===undefined||state===4294967295)throw new ViewerMeshError('missingFluidBoundary','流体邻域尚未同步。');
    return model(state);
  }
  /** @param {number|null} first @param {number|null} second */
  const maximumLight=(first,second)=>first===15||second===15?15:first===null||second===null?null:Math.max(first,second);
  for (let index = 0; index < 4096; index++) {
    const x = index & 15, y = index >> 8, z = index >> 4 & 15;
    for (const own of chosen(section.blockStates[index], x, y, z)) for (const face of own.faces) {
      const adjacent = neighbour(section, x, y, z, face.cullFace);
      if (face.cullFace !== null && adjacent !== null) {
        const direction = directions[face.cullFace];
        const others = chosen(adjacent.state, x + direction.x, y + direction.y, z + direction.z);
        if (others.some(other => (other.occlusionMask & (1 << direction.opposite)) || own.cullGroup !== null && own.cullGroup === other.cullGroup)) continue;
      }
      const sky = adjacent?.sky ?? null, block = adjacent?.block ?? null;
      addQuad(face,own.layer,x,y,z,sky,block);
    }
    const own=model(section.blockStates[index]);
    if(!own.fluid)continue;
    try {
      const surfaces=viewerFluidFaces({model:own,read:fluidRead,x,y,z});
      for(const surface of surfaces){
        const lower=neighbour(section,x,y,z,surface.light==='below'?'down':null);
        const upper=neighbour(section,x,y,z,surface.light==='below'?null:'up');
        addQuad(surface.face,surface.layer,x,y,z,maximumLight(lower?.sky??null,upper?.sky??null),maximumLight(lower?.block??null,upper?.block??null));
      }
    } catch(error) {
      if(error instanceof ViewerMeshError&&error.code==='missingFluidBoundary')unknownFluidBlocks++;
      else throw error;
    }
  }
  return Object.freeze({ origin: Object.freeze({ x: section.x * 16, y: section.y * 16, z: section.z * 16 }), faces, unknownLightFaces, unknownFluidBlocks,
    solid: geometry(quads.solid), cutout: geometry(quads.cutout), translucent: geometry(quads.translucent) });
}

/** @param {Readonly<{x:number,y:number,z:number,blockStates:Uint32Array,skyLight:Uint8Array|null,blockLight:Uint8Array|null}>} own
 * @param {ReadonlyMap<string,Readonly<{blockStates:Uint32Array,skyLight:Uint8Array|null,blockLight:Uint8Array|null,biomeIds?:Uint32Array|null}>>} sections
 * @param {Omit<NonNullable<Section['biomeContext']>,'sections'>} [biomes]
 * @param {ReadonlyMap<string,Readonly<{biomeIds?:Uint32Array|null}>>} [biomeSections]
 * @returns {Section} */
export function createViewerMeshSection(own, sections, biomes, biomeSections) {
  /** @type {Record<Direction,import('../contracts/viewer.js').ViewerSectionBoundary|null>} */
  const boundaries = { west: null, east: null, down: null, up: null, north: null, south: null };
  for (const name of /** @type {Direction[]} */ (Object.keys(directions))) {
    const direction = directions[name];
    const adjacent = sections.get((own.x + direction.x) + ',' + (own.y + direction.y) + ',' + (own.z + direction.z));
    if (!adjacent) continue;
    const blockStates = new Uint32Array(256), skyLight = adjacent.skyLight === null ? null : new Uint8Array(128),
      blockLight = adjacent.blockLight === null ? null : new Uint8Array(128);
    for (let offset = 0; offset < 256; offset++) {
      const low = offset & 15, high = offset >> 4;
      const x = direction.x ? direction.x < 0 ? 15 : 0 : low;
      const y = direction.y ? direction.y < 0 ? 15 : 0 : high;
      const z = direction.z ? direction.z < 0 ? 15 : 0 : direction.x ? low : high;
      const index = y * 256 + z * 16 + x;
      blockStates[offset] = adjacent.blockStates[index];
      if (skyLight) skyLight[offset >> 1] |= /** @type {number} */ (lightAt(adjacent.skyLight, index)) << ((offset & 1) * 4);
      if (blockLight) blockLight[offset >> 1] |= /** @type {number} */ (lightAt(adjacent.blockLight, index)) << ((offset & 1) * 4);
    }
    boundaries[name] = Object.freeze({ blockStates, skyLight, blockLight });
  }
  const nearby = new Map();
  if (biomes) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
    const key = (own.x + dx) + ',' + (own.y + dy) + ',' + (own.z + dz);
    const values = (biomeSections?.get(key) ?? sections.get(key))?.biomeIds;
    if (values) nearby.set(key, values.slice());
  }
  const blockHalo=new Uint32Array(5832).fill(4294967295);
  for(let y=-1;y<=16;y++)for(let z=-1;z<=16;z++)for(let x=-1;x<=16;x++){
    const dx=Math.floor(x/16),dy=Math.floor(y/16),dz=Math.floor(z/16),worldY=own.y*16+y;
    const source=dx===0&&dy===0&&dz===0?own:sections.get((own.x+dx)+','+(own.y+dy)+','+(own.z+dz));
    const state=source?.blockStates[(y-dy*16)*256+(z-dz*16)*16+x-dx*16];
    if(state!==undefined)blockHalo[(y+1)*324+(z+1)*18+x+1]=state;
    else if(biomes&&(worldY<biomes.minY||worldY>=biomes.minY+biomes.height))blockHalo[(y+1)*324+(z+1)*18+x+1]=0;
  }
  return Object.freeze({ ...own, boundaries, blockHalo, ...(biomes ? { biomeContext: Object.freeze({ ...biomes, sections: nearby }) } : {}) });
}
