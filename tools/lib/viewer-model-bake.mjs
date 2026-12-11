/** @typedef {import('../../src/contracts/viewer.js').ViewerFaceDirection} Direction */
/** @typedef {Omit<import('../../src/contracts/viewer.js').ViewerModelFace,'texture'> & {texture:string}} Face */
/** @typedef {{faces:Face[],occlusionMask:number,cullGroup:string|null,layer:'solid'|'cutout'|'translucent',parts?:{random:'position'|'multipart',variants:{weight:number,model:Model}[]}[],render?:import('../../src/contracts/viewer.js').ViewerBlockRender,fluid?:Omit<import('../../src/contracts/viewer.js').ViewerFluidModel,'stillTexture'|'flowTexture'|'overlayTexture'> & {stillTexture:string,flowTexture:string,overlayTexture:string|null}}} Model */
/** @typedef {{model:string,x:number,y:number,uvlock:boolean,weight:number}} Variant */
/** @typedef {{random:'position'|'multipart',variants:Variant[]}} SelectedPart */

const axes = /** @type {const} */ (['x', 'y', 'z']);
const directions = /** @type {const} */ (['west', 'east', 'down', 'up', 'north', 'south']);
const normals = { west: [-1, 0, 0], east: [1, 0, 0], down: [0, -1, 0], up: [0, 1, 0], north: [0, 0, -1], south: [0, 0, 1] };
const grassBlocks = new Set(['grass_block','short_grass','tall_grass','fern','large_fern','potted_fern','sugar_cane','pink_petals']);
/** @param {string} blockName @param {Readonly<Record<string,string>>} properties */
function blockTint(blockName, properties) {
  const name = blockName.replace(/^minecraft:/,'');
  let color;
  if (name === 'spruce_leaves') color = 0x619961;
  else if (name === 'birch_leaves') color = 0x80a755;
  else if (name === 'lily_pad') color = 0x208030;
  else if (name === 'attached_melon_stem' || name === 'attached_pumpkin_stem') color = 0xe0c71c;
  else if (name === 'melon_stem' || name === 'pumpkin_stem') {
    const age = Number(properties.age);
    if (!Number.isInteger(age) || age < 0 || age > 7) fail('invalidStemAge',blockName);
    color = age*32 << 16 | (255-age*8) << 8 | age*4;
  } else if (name === 'redstone_wire') {
    const power = Number(properties.power);
    if (!Number.isInteger(power) || power < 0 || power > 15) fail('invalidRedstonePower',blockName);
    const amount = Math.fround(power/15), square = Math.fround(amount*amount);
    const red = Math.fround(Math.fround(amount*Math.fround(0.6))+Math.fround(amount>0?0.4:0.3));
    const green = Math.max(0,Math.fround(Math.fround(square*Math.fround(0.7))-0.5));
    const blue = Math.max(0,Math.fround(Math.fround(square*Math.fround(0.6))-Math.fround(0.7)));
    color = Math.floor(Math.fround(red*255)) << 16 | Math.floor(Math.fround(green*255)) << 8 | Math.floor(Math.fround(blue*255));
  } else {
    const source = grassBlocks.has(name) ? 'grass' : name.endsWith('_leaves') || name === 'vine' ? 'foliage' :
      ['water','bubble_column','water_cauldron'].includes(name) ? 'water' : null;
    if (!source) return { tint: [1,1,1] };
    return { tint: [1,1,1], colorSource: /** @type {'grass'|'foliage'|'water'} */ (source) };
  }
  return { tint: [color>>16&255,color>>8&255,color&255].map(value=>value/255) };
}
export class ViewerAssetError extends Error {
  /** @param {string} code @param {string} resource */
  constructor(code, resource) { super(code + ' ' + resource); this.name = 'ViewerAssetError'; this.code = code; this.resource = resource; }
}
/** @param {string} code @param {string} resource @returns {never} */
function fail(code, resource) { throw new ViewerAssetError(code, resource); }
/** @param {unknown} value @param {string} resource */
function object(value, resource) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail('invalidObject', resource);
  return /** @type {Record<string,any>} */ (value);
}
/** @param {unknown} value */
export function viewerResourceLocation(value) {
  if (typeof value !== 'string') fail('invalidResourceLocation', String(value));
  const qualified = value.includes(':') ? value : 'minecraft:' + value;
  if (!/^[a-z0-9_.-]+:[a-z0-9_./-]+$/.test(qualified) || qualified.split(':')[1].split('/').some(part => !part || part === '.' || part === '..')) fail('invalidResourceLocation', qualified);
  return qualified;
}
/** @param {unknown} input @param {Readonly<Record<string,string>>} properties @returns {boolean} */
export function matchesViewerCondition(input, properties) {
  const value = object(input, 'multipart');
  if (Object.keys(value).length === 1 && (value.OR || value.AND)) {
    const key = value.OR ? 'OR' : 'AND', entries = value[key];
    if (!Array.isArray(entries) || !entries.length || entries.length > 128) fail('invalidMultipartCondition', key);
    return key === 'OR' ? entries.some(entry => matchesViewerCondition(entry, properties)) : entries.every(entry => matchesViewerCondition(entry, properties));
  }
  return Object.entries(value).every(([key, terms]) => {
    if (!Object.hasOwn(properties, key) || typeof terms !== 'string' || !terms) fail('invalidMultipartProperty', key);
    const negate = terms.startsWith('!'), choices = (negate ? terms.slice(1) : terms).split('|');
    if (choices.some(choice => !choice)) fail('invalidMultipartProperty', key);
    return choices.includes(properties[key]) !== negate;
  });
}
/** @param {unknown} input @param {Readonly<Record<string,string>>} properties */
export function selectViewerModels(input, properties) {
  const state = object(input, 'blockstate');
  /** @param {unknown} input */
  function choices(input) {
    const options = Array.isArray(input) ? input : [input];
    if (!options.length || options.length > 64) fail('invalidModelChoices', 'blockstate');
    let total = 0;
    return options.map(input => {
      const entry = object(input, 'variant'), weight = entry.weight ?? 1;
      if (!Number.isSafeInteger(weight) || weight <= 0 || (total += weight) > 2147483647) fail('invalidWeight', entry.model);
      const x = entry.x ?? 0, y = entry.y ?? 0;
      if (![x, y].every(angle => Number.isInteger(angle) && angle >= 0 && angle <= 270 && angle % 90 === 0) ||
          entry.uvlock !== undefined && typeof entry.uvlock !== 'boolean') fail('invalidModelTransform', entry.model);
      return { model: viewerResourceLocation(entry.model), x, y, uvlock: entry.uvlock === true, weight };
    });
  }
  if (state.variants !== undefined && state.multipart === undefined) {
    const matched = Object.entries(object(state.variants, 'variants')).filter(([key]) => !key || key.split(',').every(term => {
      const [name, value, extra] = term.split('=');
      if (!name || !value || extra !== undefined || !Object.hasOwn(properties, name)) fail('invalidVariantSelector', key);
      return properties[name] === value;
    }));
    if (matched.length !== 1) fail('variantSelectionNotUnique', JSON.stringify(properties));
    return [{ random: /** @type {const} */ ('position'), variants: choices(matched[0][1]) }];
  }
  if (Array.isArray(state.multipart) && state.variants === undefined && state.multipart.length <= 128) {
    return state.multipart.filter(part => part.when === undefined || matchesViewerCondition(part.when, properties)).map(part => ({ random: /** @type {const} */ ('multipart'), variants: choices(part.apply) }));
  }
  fail('invalidBlockstate', 'variants/multipart');
}
/** @param {number[]} value @param {number} angle @param {'x'|'y'|'z'} axis */
function rotate(value, angle, axis) {
  const radians = angle * Math.PI / 180, cosine = Math.cos(radians), sine = Math.sin(radians), result = [...value];
  const index = axes.indexOf(axis), first = (index + 1) % 3, second = (index + 2) % 3;
  result[first] = value[first] * cosine - value[second] * sine; result[second] = value[first] * sine + value[second] * cosine;
  return result.map(value => Math.abs(value) < 1e-12 ? 0 : value);
}
/** @param {number[]} from @param {number[]} to @param {Direction} face */
function vertices(from, to, face) {
  const [x, y, z] = from, [a, b, c] = to;
  return { west: [[x,y,z],[x,y,c],[x,b,c],[x,b,z]], east: [[a,y,c],[a,y,z],[a,b,z],[a,b,c]],
    down: [[x,y,c],[x,y,z],[a,y,z],[a,y,c]], up: [[x,b,z],[x,b,c],[a,b,c],[a,b,z]],
    north: [[a,y,z],[x,y,z],[x,b,z],[a,b,z]], south: [[x,y,c],[a,y,c],[a,b,c],[x,b,c]] }[face];
}
/** @param {number[]} from @param {number[]} to @param {Direction} face */
function defaultUv(from, to, face) {
  return { down: [from[0], 16-to[2], to[0], 16-from[2]], up: [from[0],from[2],to[0],to[2]],
    north: [16-to[0],16-to[1],16-from[0],16-from[1]], south: [from[0],16-to[1],to[0],16-from[1]],
    west: [from[2],16-to[1],to[2],16-from[1]], east: [16-to[2],16-to[1],16-from[2],16-from[1]] }[face];
}
/** @param {number[]} left @param {number[]} right */
const dot = (left, right) => left.reduce((sum, value, index) => sum + value * right[index], 0);
/** @param {number[]} value @returns {Direction} */
function faceDirection(value) { return /** @type {Direction} */ (directions.reduce((best, face) => dot(normals[face], value) > dot(normals[best], value) ? face : best, directions[0])); }

/** @param {{json:(name:string)=>unknown,texture:(name:string)=>{layer:'solid'|'cutout'|'translucent'}}} resources */
export function createViewerModelBaker(resources) {
  /** @type {Map<string,Record<string,any>>} */ const cache = new Map();
  /** @param {string} name @param {string[]} [parents] @returns {Record<string,any>} */
  function model(name, parents = []) {
    const known = cache.get(name); if (known) return known;
    if (parents.length >= 32 || parents.includes(name)) fail('modelParentCycle', name);
    if (name.includes(':builtin/')) fail('specialModelRendererRequired', name);
    const value = object(resources.json('models/' + name), name);
    const parent = value.parent === undefined ? {} : model(viewerResourceLocation(value.parent), [...parents, name]);
    /** @type {Record<string,any>} */ const resolved = { ...parent, ...value, textures: { ...parent.textures, ...value.textures } };
    delete resolved.parent; cache.set(name, resolved); return resolved;
  }
  /** @param {string} name @param {Record<string,any>} definition */
  function texture(name, definition) {
    if (typeof name !== 'string' || !name) fail('missingTextureReference', String(name));
    if (!name.startsWith('#') && Object.hasOwn(definition.textures ?? {}, name)) name = '#' + name;
    const seen = new Set();
    while (name.startsWith('#')) {
      if (seen.has(name) || seen.size >= 32) fail('textureReferenceCycle', name);
      seen.add(name); name = definition.textures?.[name.slice(1)];
      if (typeof name !== 'string') fail('missingTextureReference', [...seen].join(' -> '));
    }
    return viewerResourceLocation(name);
  }
  /** @param {readonly Variant[]} variants @param {string} blockName @param {Readonly<Record<string,string>>} properties @returns {Model} */
  function bakeFixed(variants, blockName, properties) {
    /** @type {Face[]} */ const faces = [];
    let layer = /** @type {Model['layer']} */ ('solid');
    for (const variant of variants) {
      const definition = model(variant.model), elements = definition.elements ?? [];
      if (!Array.isArray(elements) || elements.length > 128) fail('invalidModelElements', variant.model);
      for (const element of elements) {
        if (element.shade !== undefined && typeof element.shade !== 'boolean') fail('invalidElementShade', variant.model);
        const from = element.from, to = element.to;
        if (![from,to].every(point => Array.isArray(point) && point.length === 3 && point.every(value => typeof value === 'number' && Number.isFinite(value) && value >= -16 && value <= 32))) fail('invalidElementBounds', variant.model);
        const rotation = element.rotation;
        if (rotation && (!axes.includes(rotation.axis) || ![-45,-22.5,0,22.5,45].includes(rotation.angle) ||
            !Array.isArray(rotation.origin) || rotation.origin.length !== 3 || rotation.origin.some((/** @type {unknown} */ value) => typeof value !== 'number' || !Number.isFinite(value)) ||
            rotation.rescale !== undefined && typeof rotation.rescale !== 'boolean')) fail('invalidElementRotation', variant.model);
        for (const [key, raw] of Object.entries(object(element.faces, variant.model))) {
          if (!directions.includes(/** @type {Direction} */ (key))) fail('invalidFaceDirection', variant.model);
          const direction = /** @type {Direction} */ (key), face = object(raw, variant.model);
          const tint = face.tintindex === undefined || face.tintindex === -1 ? { tint: [1,1,1] } : blockTint(blockName,properties);
          const uv = face.uv ?? defaultUv(from, to, direction), turn = face.rotation ?? 0;
          if (!Array.isArray(uv) || uv.length !== 4 || uv.some(value => typeof value !== 'number' || !Number.isFinite(value)) ||
              ![0,90,180,270].includes(turn)) fail('invalidFaceUv', variant.model);
          let points = vertices(from, to, direction).map(point => {
            let value = [...point];
            if (rotation) {
              value = rotate(value.map((component,index) => component-rotation.origin[index]), rotation.angle, rotation.axis);
              if (rotation.rescale) value = value.map((component,index) => axes[index] === rotation.axis ? component : component / Math.cos(rotation.angle*Math.PI/180));
              value = value.map((component,index) => component + rotation.origin[index]);
            }
            return rotate(rotate(value.map(component => component/16-0.5), -variant.x, 'x'), -variant.y, 'y').map(component => component+0.5);
          });
          const first = points[1].map((value,index) => value-points[0][index]), second = points[3].map((value,index) => value-points[0][index]);
          const cross = [first[1]*second[2]-first[2]*second[1],first[2]*second[0]-first[0]*second[2],first[0]*second[1]-first[1]*second[0]];
          const length = Math.hypot(...cross); if (length < 1e-10) continue;
          const normal = cross.map(component => component/length);
          const originalUv = [[uv[0]/16,1-uv[3]/16],[uv[2]/16,1-uv[3]/16],[uv[2]/16,1-uv[1]/16],[uv[0]/16,1-uv[1]/16]];
          let mappedUv = originalUv.map((_,index) => originalUv[(index+turn/90)%4]);
          if (variant.uvlock && (variant.x || variant.y)) {
            const transformed = rotate(rotate(normals[direction],-variant.x,'x'),-variant.y,'y'), target = faceDirection(transformed);
            const sourceBasis = vertices([0,0,0],[1,1,1],direction), targetBasis = vertices([0,0,0],[1,1,1],target);
            const basis = [1,3].map(index => rotate(rotate(sourceBasis[index].map((value,axis) => value-sourceBasis[0][axis]),-variant.x,'x'),-variant.y,'y'));
            const targetAxes = [1,3].map(index => targetBasis[index].map((value,axis) => value-targetBasis[0][axis]));
            mappedUv = mappedUv.map(([u,v]) => targetAxes.map(axis => 0.5 + dot(basis[0],axis)*(u-0.5) + dot(basis[1],axis)*(v-0.5)));
          }
          const selectedTexture = texture(face.texture, definition), textureLayer = resources.texture(selectedTexture).layer;
          if (textureLayer === 'translucent' || textureLayer === 'cutout' && layer === 'solid') layer = textureLayer;
          let cullFace = /** @type {Direction|null} */ (null);
          if (face.cullface !== undefined) {
            if (typeof face.cullface !== 'string') fail('invalidCullFace', variant.model);
            if (directions.includes(/** @type {Direction} */ (face.cullface)) && !rotation?.angle) cullFace = faceDirection(rotate(rotate(normals[/** @type {Direction} */ (face.cullface)],-variant.x,'x'),-variant.y,'y'));
          }
          faces.push({ positions: points.flat(), uv: mappedUv.flat(), normal, texture: selectedTexture, ...tint, cullFace,
            ...(element.shade === false ? { shade: false } : {}) });
          if (faces.length > 128) fail('modelFaceBudget', variant.model);
        }
      }
    }
    let mask = 0;
    for (const face of faces) {
      const direction = faceDirection([...face.normal]), index = directions.indexOf(direction), axis = Math.floor(index/2), boundary = index%2;
      if (face.positions.every((value,offset) => offset%3 !== axis || Math.abs(value-boundary) < 1e-8) &&
          [0,1,2].filter(value => value !== axis).every(axis => {
            const values = face.positions.filter((_,index) => index%3 === axis);
            return values.every(value => Math.abs(value) < 1e-8 || Math.abs(value-1) < 1e-8) &&
              Math.abs(Math.min(...values)) < 1e-8 && Math.abs(Math.max(...values)-1) < 1e-8;
          }) && new Set(Array.from({ length: 4 }, (_,vertex) => face.positions.slice(vertex*3,vertex*3+3).map(value => Math.round(value)).join(','))).size === 4) mask |= 1 << index;
    }
    return { faces, occlusionMask: layer === 'solid' ? mask : 0, cullGroup: mask === 63 && blockName.endsWith('glass') ? blockName : null, layer };
  }
  /** @param {readonly SelectedPart[]} parts @param {string} blockName @param {Readonly<Record<string,string>>} [properties] @returns {Model} */
  function bake(parts, blockName, properties = {}) {
    const root = bakeFixed(parts.filter(part => part.variants.length === 1).map(part => part.variants[0]), blockName, properties);
    const groups = parts.filter(part => part.variants.length > 1).map(part => ({ random: part.random,
      variants: part.variants.map(variant => ({ weight: variant.weight, model: bakeFixed([variant], blockName, properties) })) }));
    return groups.length ? { ...root, cullGroup: null, parts: groups } : root;
  }
  return Object.freeze({ bake });
}
