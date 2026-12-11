import * as THREE from './three.module.js';
import { createViewerMeshSection } from '../src/viewer/sectionMesh.js';
import { createViewerMeshPool, ViewerMeshPoolError } from '../src/viewer/meshPool.js';
import { createViewerAnimationMap } from '../src/viewer/textureAnimation.js';
import { compileViewerBiomes } from '../src/viewer/biomeColor.js';

/** @typedef {import('../src/viewer/viewerState.js').State} State */
/** @typedef {import('../src/contracts/viewer.js').ViewerBlockModel} Model */
/** @typedef {ReturnType<typeof import('../src/viewer/sectionMesh.js').meshViewerSection>} Mesh */

const vertexShader = `
  attribute vec3 color;
  attribute float textures;
  attribute float skyLight;
  attribute float blockLight;
  attribute float lightKnown;
  attribute float shade;
  uniform vec2 atlasGrid;
  uniform sampler2D animationFrames;
  varying vec2 tileUV;
  varying vec2 nextTileUV;
  varying float frameBlend;
  varying vec3 surfaceColor;
  void main() {
    vec2 sourceTile = vec2(mod(textures, atlasGrid.x), floor(textures / atlasGrid.x));
    vec3 animation = texture2D(animationFrames, (sourceTile + 0.5) / atlasGrid).rgb;
    vec2 tile = vec2(mod(animation.x, atlasGrid.x), floor(animation.x / atlasGrid.x));
    vec2 nextTile = vec2(mod(animation.y, atlasGrid.x), floor(animation.y / atlasGrid.x));
    tileUV = vec2((tile.x + uv.x) / atlasGrid.x, 1.0 - (tile.y + 1.0 - uv.y) / atlasGrid.y);
    nextTileUV = vec2((nextTile.x + uv.x) / atlasGrid.x, 1.0 - (nextTile.y + 1.0 - uv.y) / atlasGrid.y);
    frameBlend = animation.z;
    float knownSky = mod(lightKnown, 2.0);
    float knownBlock = floor(lightKnown / 2.0);
    float level = max(skyLight * knownSky, blockLight * knownBlock) / 15.0;
    float known = max(knownSky, knownBlock);
    float directionalShade = mix(1.0, 0.25 + 0.75 * max(0.0, dot(normal, normalize(vec3(0.25, 0.9, 0.35)))), shade);
    surfaceColor = color * max(0.12, mix(0.6, level, known)) * directionalShade;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;
const fragmentShader = `
  uniform sampler2D atlas;
  uniform float cutout;
  varying vec2 tileUV;
  varying vec2 nextTileUV;
  varying float frameBlend;
  varying vec3 surfaceColor;
  vec3 srgbToLinear(vec3 value) {
    return mix(value / 12.92, pow((value + 0.055) / 1.055, vec3(2.4)), step(vec3(0.04045), value));
  }
  void main() {
    vec4 texel = texture2D(atlas, tileUV);
    if (frameBlend > 0.0) texel.rgb = floor(mix(texel.rgb, texture2D(atlas, nextTileUV).rgb, frameBlend) * 255.0 + 0.0001) / 255.0;
    if (texel.a < cutout) discard;
    gl_FragColor = vec4(srgbToLinear(texel.rgb) * surfaceColor, texel.a);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

/** @param {{container:HTMLElement,models:ReadonlyMap<number,Model>,image:TexImageSource,columns:number,rows:number,animations?:readonly import('../src/contracts/viewer.js').ViewerTextureAnimation[],colormaps?:{grass?:Uint32Array|null,foliage?:Uint32Array|null},onIssue?:(message:string)=>void,createPool?:()=>ReturnType<typeof createViewerMeshPool>}} options */
export function createViewerRenderer({ container, models, image, columns, rows, animations = [], colormaps = {}, onIssue = () => {}, createPool = () => createViewerMeshPool() }) {
  const animation = createViewerAnimationMap(animations, columns * rows), startedAt = performance.now();
  const canvas = document.createElement('canvas'); canvas.className = 'viewer-canvas'; canvas.tabIndex = 0; canvas.setAttribute('aria-label', '角色第一视角');
  const hud = document.createElement('div'); hud.className = 'viewer-hud'; hud.setAttribute('aria-live', 'polite');
  const damage = document.createElement('div'); damage.className = 'viewer-damage';
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setClearColor(0x8fbbe3); renderer.outputColorSpace = THREE.SRGBColorSpace;
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(70, 1, 0.05, 256), texture = new THREE.Texture(image);
  texture.needsUpdate = true; texture.magFilter = THREE.NearestFilter; texture.minFilter = THREE.NearestFilter;
  texture.colorSpace = THREE.NoColorSpace; texture.generateMipmaps = false;
  const animationTexture = new THREE.DataTexture(animation.data, columns, rows, THREE.RGBAFormat, THREE.FloatType);
  animationTexture.needsUpdate = true;
  /** @param {'solid'|'cutout'|'translucent'} layer */
  const material = layer => new THREE.ShaderMaterial({ vertexShader, fragmentShader, uniforms: {
    atlas: { value: texture }, animationFrames: { value: animationTexture }, atlasGrid: { value: new THREE.Vector2(columns, rows) }, cutout: { value: layer === 'cutout' ? 0.5 : 0.01 }
  }, transparent: layer === 'translucent', depthWrite: layer !== 'translucent' });
  const materials = { solid: material('solid'), cutout: material('cutout'), translucent: material('translucent') };
  const markerGeometry = new THREE.OctahedronGeometry(0.12), markerMaterial = new THREE.MeshBasicMaterial({ color: 0xffd17b });
  /** @type {Map<string,{group:THREE.Group,source:object,bytes:number}>} */ const meshes = new Map();
  /** @type {Map<string,THREE.Mesh>} */ const entities = new Map();
  /** @type {Map<string,number>} */ const jobs = new Map();
  /** @type {Map<string,string>} */ const sectionIssues = new Map();
  /** @type {ReturnType<typeof createViewerMeshPool>} */ let pool;
  try { pool = createPool(); }
  catch (error) { for (const value of Object.values(materials)) value.dispose(); texture.dispose(); animationTexture.dispose(); markerGeometry.dispose(); markerMaterial.dispose(); renderer.dispose(); throw error; }
  const anchor = new THREE.Vector3();
  /** @type {{object:THREE.Points,material:THREE.PointsMaterial,created:number,expires:number,x:number,y:number,z:number,velocity:readonly number[]}[]} */ const particles = [];
  /** @type {State|null} */ let state = null;
  /** @type {ReturnType<typeof compileViewerBiomes>} */ let biomePalette = [];
  let closed = false, serial = 0, frame = 0, meshBytes = 0, damageUntil = 0, damageStrength = 0;
  let contextIssue = '', publishedIssue = '';
  function publishIssue() {
    const next = contextIssue || sectionIssues.values().next().value || '';
    if (next === publishedIssue) return;
    publishedIssue = next;
    onIssue(next);
  }
  /** @param {string} key @param {string} message */
  function setSectionIssue(key, message) {
    if (message) sectionIssues.set(key, message);
    else sectionIssues.delete(key);
    publishIssue();
  }
  function draw() {
    frame = 0; if (closed || !state?.camera) return;
    const now = performance.now();
    if (animation.update(Math.max(0, Math.floor((now - startedAt) / 50)))) animationTexture.needsUpdate = true;
    for (let index = particles.length - 1; index >= 0; index--) {
      const particle = particles[index];
      if (particle.expires <= now) { scene.remove(particle.object); particle.object.geometry.dispose(); particle.material.dispose(); particles.splice(index, 1); continue; }
      const seconds = (now - particle.created) / 1000;
      particle.object.position.set(particle.x - anchor.x + particle.velocity[0] * seconds, particle.y - anchor.y + particle.velocity[1] * seconds, particle.z - anchor.z + particle.velocity[2] * seconds);
      particle.material.opacity = (particle.expires - now) / (particle.expires - particle.created);
    }
    damage.style.opacity = String(damageUntil > now ? damageStrength * Math.min(1, (damageUntil - now) / 250) : 0);
    const width = Math.max(1, container.clientWidth), height = Math.max(1, container.clientHeight);
    if (canvas.width !== Math.floor(width * renderer.getPixelRatio()) || canvas.height !== Math.floor(height * renderer.getPixelRatio())) renderer.setSize(width, height, false);
    camera.aspect = width / height; camera.updateProjectionMatrix(); renderer.render(scene, camera);
    if (animations.length || particles.length || damageUntil > now) requestDraw();
  }
  function requestDraw() { if (!closed && !frame) frame = requestAnimationFrame(draw); }
  const resize = new ResizeObserver(requestDraw); resize.observe(container);
  const contextLost = (/** @type {Event} */ event) => { event.preventDefault(); contextIssue = '画面已中断，请重新打开观看。'; publishIssue(); };
  const contextRestored = () => { contextIssue = ''; publishIssue(); requestDraw(); };
  canvas.addEventListener('webglcontextlost', contextLost);
  canvas.addEventListener('webglcontextrestored', contextRestored);
  container.replaceChildren(canvas, hud, damage);
  /** @param {string} key */
  function remove(key) {
    const value = meshes.get(key); if (!value) return;
    scene.remove(value.group);
    for (const object of value.group.children) if (object instanceof THREE.Mesh) object.geometry.dispose();
    meshes.delete(key); meshBytes -= value.bytes;
  }
  /** @param {Mesh} mesh */
  function createGroup(mesh) {
    const group = new THREE.Group(); let bytes = 0;
    for (const name of /** @type {const} */ (['solid', 'cutout', 'translucent'])) {
      const value = mesh[name]; if (!value.indices.length) continue;
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.BufferAttribute(value.positions, 3));
      geometry.setAttribute('normal', new THREE.BufferAttribute(value.normals, 3));
      geometry.setAttribute('color', new THREE.BufferAttribute(value.colors, 3));
      geometry.setAttribute('uv', new THREE.BufferAttribute(value.uv, 2));
      for (const attribute of /** @type {const} */ (['textures', 'skyLight', 'blockLight', 'lightKnown', 'shade'])) geometry.setAttribute(attribute, new THREE.BufferAttribute(value[attribute], 1));
      geometry.setIndex(new THREE.BufferAttribute(value.indices, 1)); geometry.computeBoundingSphere();
      group.add(new THREE.Mesh(geometry, materials[name]));
      for (const array of Object.values(value)) bytes += array.byteLength;
    }
    group.position.set(mesh.origin.x - anchor.x, mesh.origin.y - anchor.y, mesh.origin.z - anchor.z);
    return { group, bytes };
  }
  /** @param {string} key */
  function rebuild(key) {
    const source = state?.sections.get(key); if (!source || !state) return;
    const identity = ++serial; jobs.set(key, identity);
    const input = createViewerMeshSection(source, state.sections, { seed: state.scope.hashedBiomeSeed ?? null,
      minY: state.scope.minY, height: state.scope.height, palette: biomePalette }, state.biomes), ids = new Set(input.blockStates);
    for (const boundary of Object.values(input.boundaries)) if (boundary) for (const id of boundary.blockStates) ids.add(id);
    if([...ids].some(id=>models.get(id)?.fluid))for (const id of input.blockHalo ?? []) if(id!==4294967295)ids.add(id);
    /** @type {[number,Model][]} */ const required = [];
    for (const id of ids) { const model = models.get(id); if (!model) { remove(key); setSectionIssue(key, '部分方块模型尚未载入。'); return; } required.push([id, model]); }
    void pool.run(key, input, required).then(mesh => {
      if (closed || jobs.get(key) !== identity || state?.sections.get(key) !== source) return;
      remove(key); const value = createGroup(mesh);
      if (meshBytes + value.bytes > 134217728) { for (const object of value.group.children) if (object instanceof THREE.Mesh) object.geometry.dispose(); setSectionIssue(key, '地形显示已达到缓存上限。'); return; }
      meshBytes += value.bytes; meshes.set(key, { ...value, source }); scene.add(value.group);
      setSectionIssue(key, mesh.unknownFluidBlocks ? '部分液面邻域尚未同步。' : '');
      requestDraw();
    }, error => { if (!closed && jobs.get(key) === identity && !(error instanceof ViewerMeshPoolError && ['replaced', 'cancelled', 'closed'].includes(error.code))) { remove(key); setSectionIssue(key, error?.code === 'missingBiomeColor' ? '部分地形的生物群系颜色尚未同步。' : '部分地形暂无法显示，请重新打开观看。'); } });
  }
  /** @param {State} next */
  function apply(next) {
    if (closed) return;
    const previous = state;
    const colorsChanged = previous?.biomePalette !== next.biomePalette || previous?.scope.hashedBiomeSeed !== next.scope.hashedBiomeSeed;
    if (colorsChanged) biomePalette = compileViewerBiomes(next.biomePalette, colormaps);
    state = next;
    const pose = next.camera;
    if (pose) {
      anchor.set(Math.floor(pose.x / 256) * 256, Math.floor(pose.y / 256) * 256, Math.floor(pose.z / 256) * 256);
      camera.position.set(pose.x - anchor.x, pose.y + pose.eyeHeight - anchor.y, pose.z - anchor.z);
      camera.rotation.set(-pose.pitch * Math.PI / 180, Math.PI - (pose.yaw % 360) * Math.PI / 180, 0, 'YXZ');
    }
    canvas.hidden = pose === null;
    hud.textContent = pose ? '坐标 ' + [pose.x, pose.y, pose.z].map(value => value.toFixed(2)).join(' · ') : '角色位置尚未同步。';
    if (next.inventory) {
      const selected = next.inventory.selectedSlot;
      hud.textContent += '\n快捷栏 ' + (selected === null ? '尚未同步' : selected + 1);
      const held = selected === null ? null : next.inventory.slots.find(slot => slot.slot === 36 + selected);
      if (held) hud.textContent += ' · ' + (held.status === 'resolved' ? (held.displayName ?? '已选择物品') + ' × ' + held.count : held.status === 'empty' ? '空' : held.status === 'unresolved' ? '物品尚无法识别' : '物品尚未同步');
    }
    if (next.entities.size) hud.textContent += '\n实体位置 ' + next.entities.size;
    /** @type {Set<string>} */ const dirty = new Set();
    if (colorsChanged) for (const key of next.sections.keys()) dirty.add(key);
    const changedBiomes = new Map([...next.biomes].filter(([key, value]) => previous?.biomes.get(key) !== value));
    for (const [key, value] of previous?.biomes ?? []) if (!next.biomes.has(key)) changedBiomes.set(key, value);
    for (const point of changedBiomes.values()) {
      for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
        dirty.add((point.x + dx) + ',' + (point.y + dy) + ',' + (point.z + dz));
      }
    }
    for (const [key, value] of next.sections) if (previous?.sections.get(key) !== value) {
      dirty.add(key);
      for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
        dirty.add((value.x + dx) + ',' + (value.y + dy) + ',' + (value.z + dz));
      }
    }
    for (const key of previous?.sections.keys() ?? []) if (!next.sections.has(key)) {
      const point = /** @type {NonNullable<ReturnType<State['sections']['get']>>} */ (previous?.sections.get(key));
      for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
        dirty.add((point.x + dx) + ',' + (point.y + dy) + ',' + (point.z + dz));
      }
    }
    for (const key of jobs.keys()) if (!next.sections.has(key)) { pool.cancel(key); jobs.delete(key); sectionIssues.delete(key); }
    publishIssue();
    for (const [key, value] of meshes) {
      if (!next.sections.has(key)) { pool.cancel(key); jobs.delete(key); remove(key); }
      else { const point = /** @type {NonNullable<ReturnType<State['sections']['get']>>} */ (next.sections.get(key)); value.group.position.set(point.x * 16 - anchor.x, point.y * 16 - anchor.y, point.z * 16 - anchor.z); }
    }
    for (const key of dirty) if (next.sections.has(key)) rebuild(key);
    for (const [ref, marker] of entities) if (!next.entities.has(ref)) { scene.remove(marker); entities.delete(ref); }
    for (const value of next.entities.values()) {
      let marker = entities.get(value.ref);
      if (!marker) { marker = new THREE.Mesh(markerGeometry, markerMaterial); entities.set(value.ref, marker); scene.add(marker); }
      marker.position.set(value.x - anchor.x, value.y + 0.2 - anchor.y, value.z - anchor.z);
    }
    requestDraw();
  }
  function clear() {
    state = null;
    for (const key of jobs.keys()) pool.cancel(key); jobs.clear();
    sectionIssues.clear(); publishIssue();
    for (const key of [...meshes.keys()]) remove(key);
    for (const marker of entities.values()) scene.remove(marker); entities.clear();
    for (const particle of particles.splice(0)) { scene.remove(particle.object); particle.object.geometry.dispose(); particle.material.dispose(); }
    damageUntil = 0; damageStrength = 0; damage.style.opacity = '0';
    hud.textContent = ''; canvas.hidden = true;
  }
  /** @param {readonly import('../src/contracts/viewer.js').ViewerEffect[]} effects */
  function showEffects(effects) {
    if (closed || !state) return;
    const now = performance.now();
    for (const effect of effects) {
      if (effect.remainingMs <= 0) continue;
      if (effect.name === 'damage' && effect.data.entityRef === null) { damageUntil = now + effect.remainingMs; damageStrength = effect.data.strength; continue; }
      if (particles.length >= 128) { const old = particles.shift(); if (old) { scene.remove(old.object); old.object.geometry.dispose(); old.material.dispose(); } }
      const count = effect.name === 'particle' ? effect.data.count : 1, positions = new Float32Array(count * 3);
      for (let index = 0; index < count; index++) { positions[index * 3] = Math.sin(index * 2.4) * 0.1; positions[index * 3 + 1] = Math.cos(index * 1.7) * 0.1; positions[index * 3 + 2] = Math.sin(index * 0.7) * 0.1; }
      const geometry = new THREE.BufferGeometry(); geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      const material = new THREE.PointsMaterial({ color: effect.name === 'particle' ? effect.data.color : 0xff3333, size: effect.name === 'particle' ? effect.data.size : 0.2, transparent: true, depthWrite: false });
      const object = new THREE.Points(geometry, material); scene.add(object);
      particles.push({ object, material, created: now, expires: now + effect.remainingMs, x: effect.x, y: effect.y, z: effect.z, velocity: effect.name === 'particle' ? effect.data.velocity : [0, 0, 0] });
    }
    requestDraw();
  }
  function dispose() {
    if (closed) return; clear(); closed = true; pool.close(); resize.disconnect(); cancelAnimationFrame(frame);
    canvas.removeEventListener('webglcontextlost', contextLost); canvas.removeEventListener('webglcontextrestored', contextRestored); markerGeometry.dispose(); markerMaterial.dispose();
    for (const value of Object.values(materials)) value.dispose(); texture.dispose(); animationTexture.dispose(); renderer.dispose(); renderer.forceContextLoss(); container.replaceChildren();
  }
  return Object.freeze({ apply, clear, effects: showEffects, dispose, inspect: () => Object.freeze({ closed, sections: meshes.size, entities: entities.size, particles: particles.length, meshBytes, drawCalls: renderer.info.render.calls, jobs: pool.inspect() }) });
}
