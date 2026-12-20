import test from 'node:test';
import assert from 'node:assert/strict';
import fs, { writeFile, readFile, readdir, appendFile } from 'node:fs/promises';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';
import { viewerCrc32, readViewerArchive } from '../tools/lib/viewer-archive.mjs';
import { createViewerModelBaker, selectViewerModels, matchesViewerCondition } from '../tools/lib/viewer-model-bake.mjs';
import { importViewerResources as importFromProject } from '../tools/lib/viewer-resource-import.mjs';
import { createViewerResources } from '../src/viewer/resources.js';
import { readViewerResourceFile } from '../src/viewer/resourceFile.js';
import { temporaryDirectory } from './helpers/temporaryDirectory.js';
import { viewerImportCommand, viewerImportFixture } from './helpers/viewerImportFixture.js';
import { minecraftBlockRules } from '../src/adapters/minecraft/blockRulesData.js';

/** @param {[string,Buffer][]} files @param {boolean} [compressed] */
function zip(files, compressed = true) {
  const chunks = [], central = []; let offset = 0, directoryLength = 0;
  for (const [name, bytes] of files) {
    const filename = Buffer.from(name), body = compressed ? deflateRawSync(bytes) : bytes, header = Buffer.alloc(30), index = Buffer.alloc(46), crc = viewerCrc32(bytes);
    header.writeUInt32LE(0x04034b50); header.writeUInt16LE(20, 4); header.writeUInt16LE(compressed ? 8 : 0, 8); header.writeUInt32LE(crc, 14);
    header.writeUInt32LE(body.length, 18); header.writeUInt32LE(bytes.length, 22); header.writeUInt16LE(filename.length, 26);
    index.writeUInt32LE(0x02014b50); index.writeUInt16LE(20, 4); index.writeUInt16LE(20, 6); index.writeUInt16LE(compressed ? 8 : 0, 10);
    index.writeUInt32LE(crc, 16); index.writeUInt32LE(body.length, 20); index.writeUInt32LE(bytes.length, 24); index.writeUInt16LE(filename.length, 28); index.writeUInt32LE(offset, 42);
    chunks.push(header, filename, body); central.push(index, filename); offset += header.length + filename.length + body.length; directoryLength += index.length + filename.length;
  }
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(directoryLength, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...chunks, ...central, end]);
}
const faceNames = ['west','east','down','up','north','south'];
const cube = { elements: [{ from: [0,0,0], to: [16,16,16], faces: Object.fromEntries(faceNames.map(name => [name, { texture: '#all', cullface: name }])) }] };
const variants = (/** @type {string} */ model) => ({ variants: { '': { model } } });
/** @param {string} model @param {any} [extra] */
const selection = (model, extra = {}) => [{ random: /** @type {const} */ ('position'), variants: [{ model, x: 0, y: 0, uvlock: false, weight: 1, ...extra }] }];
/** @param {any} [options] */
function jar(options = {}) {
  const image = new PNG({ width: 2, height: 2 });
  image.data.set([255,0,0,255,0,255,0,255,0,0,255,255,255,255,0,255]);
  const json = {
    'version.json': { id: '1.21.1', protocol_version: 767, world_version: 3955, ...options.version },
    'assets/minecraft/blockstates/stone.json': variants('minecraft:block/stone'),
    'assets/minecraft/blockstates/weighted.json': { variants: { '': [{ model: 'block/stone' }, { model: 'block/stone', y: 90 }] } },
    'assets/minecraft/blockstates/tinted.json': variants('minecraft:block/tinted'),
    'assets/minecraft/models/block/cube.json': cube,
    'assets/minecraft/models/block/stone.json': { parent: 'block/cube', textures: { all: 'block/stone' } },
    'assets/minecraft/models/block/tinted.json': { textures: { all: 'block/stone' }, elements: [{ from: [0,0,0], to: [16,16,16], faces: { up: { texture: '#all', tintindex: 0 } } }] },
    ...options.json
  };
  const files = Object.entries(json).map(([name,value]) => /** @type {[string,Buffer]} */ ([name, Buffer.from(JSON.stringify(value))]));
  files.push(['assets/minecraft/textures/block/stone.png', options.png ?? PNG.sync.write(image)]);
  files.push(...Object.entries(options.assets ?? {}).map(([name,value]) => /** @type {[string,Buffer]} */ ([name, /** @type {Buffer} */ (value)])));
  return zip(files);
}
/** @type {import('../tools/lib/viewer-resource-import.mjs').BlockState[]} */
const states = [
  { stateId: 0, name: 'minecraft:air', properties: {}, isAir: true },
  { stateId: 1, name: 'minecraft:stone', properties: {}, isAir: false },
  { stateId: 2, name: 'minecraft:stone', properties: { example: 'same' }, isAir: false },
  { stateId: 3, name: 'minecraft:weighted', properties: {}, isAir: false },
  { stateId: 4, name: 'minecraft:tinted', properties: {}, isAir: false }
];

test('JAR读取核验CRC、压缩大小、目录重复及路径逃逸', () => {
  assert.equal(viewerCrc32(Buffer.from('123456789')), 0xcbf43926);
  for (const compressed of [false,true]) assert.equal(readViewerArchive(zip([['one',Buffer.from('data')]], compressed)).read('one').toString(), 'data');
  assert.throws(() => readViewerArchive(zip([['one',Buffer.from('1')],['one',Buffer.from('2')]])), /重复/);
  assert.throws(() => readViewerArchive(zip([['../escape',Buffer.from('1')]])), /名称/);
  const bad = zip([['one',Buffer.from('data')]], false); bad[33] ^= 1;
  assert.throws(() => readViewerArchive(bad).read('one'), /校验/);
  assert.throws(() => readViewerArchive(zip([['one',Buffer.alloc(100)]])).read('one', 50), /大小/);
});

test('variants与multipart按完整属性选择，组合OR/AND及否定条件保留', () => {
  assert.equal(selectViewerModels({ variants: { 'axis=x': { model: 'block/x', y: 90 }, 'axis=y': { model: 'block/y' } } }, { axis: 'x' })[0].variants[0].y, 90);
  const multipart = { multipart: [{ apply: { model: 'block/base' } }, { when: { OR: [{ east: 'true' }, { AND: [{ axis: 'x|z' }, { wet: '!true' }] }] }, apply: { model: 'block/side' } }] };
  assert.equal(selectViewerModels(multipart, { axis: 'z', east: 'false', wet: 'false' }).length, 2);
  assert.equal(matchesViewerCondition({ wet: '!true' }, { wet: 'true' }), false);
  assert.deepEqual(selectViewerModels({ variants: { '': [{ model: 'block/a' }, { model: 'block/b', weight: 3 }] } }, {})[0].variants.map(value => value.weight), [1,3]);
});

test('父模型和纹理引用完整解析，旋转后的法线、形状及UV有效', () => {
  const models = /** @type {Record<string,any>} */ ({
    'models/minecraft:block/base': cube,
    'models/minecraft:block/child': { parent: 'block/base', textures: { all: '#side', side: 'block/stone' } },
    'models/minecraft:block/rotated': { textures: { all: 'block/stone' }, elements: [{ ...cube.elements[0], from: [4,0,4], to: [12,16,12], rotation: { axis: 'y', angle: 45, origin: [8,8,8], rescale: true } }] }
  });
  const baker = createViewerModelBaker({ json: name => models[name], texture: () => ({ layer: 'solid' }) });
  const result = baker.bake(selection('minecraft:block/child', { y: 90, uvlock: true }), 'minecraft:stone');
  assert.equal(result.faces.length, 6); assert.equal(result.occlusionMask, 63); assert.equal(result.faces[0].texture, 'minecraft:block/stone');
  assert.deepEqual(result.faces[0].normal.map(value => Math.round(value) || 0), [0,0,-1]);
  assert.ok(result.faces.every(face => face.uv.every(value => value >= 0 && value <= 1)));
  const rotated = baker.bake(selection('minecraft:block/rotated'), 'minecraft:stone');
  assert.ok(rotated.faces.every(face => Math.abs(Math.hypot(...face.normal)-1) < 1e-8));
  assert.ok(rotated.faces.some(face => face.normal.filter(value => Math.abs(value) > 0.1).length === 2));
});

test('旋转菱形达到边界时仍保留未覆盖区域，不能充当整面遮挡', () => {
  const half = 8 / Math.sqrt(2);
  const baker = createViewerModelBaker({ texture: () => ({ layer: 'solid' }), json: () => ({
    elements: [{ from: [8-half,0,8-half], to: [8+half,16,8+half],
      rotation: { axis: 'y', angle: 45, origin: [8,8,8] }, faces: { up: { texture: 'block/stone' } } }]
  }) });
  const model = baker.bake(selection('minecraft:block/diamond'), 'minecraft:diamond');
  assert.equal(model.faces.length, 1); assert.equal(model.occlusionMask, 0);
});

test('父级和纹理循环拒绝，未注册的tint处理器采用原版白色', () => {
  const definitions = /** @type {Record<string,any>} */ ({
    'models/minecraft:block/a': { parent: 'block/b' }, 'models/minecraft:block/b': { parent: 'block/a' },
    'models/minecraft:block/texture': { ...cube, textures: { all: '#other', other: '#all' } },
    'models/minecraft:block/tint': { elements: [{ from: [0,0,0], to: [16,16,16], faces: { up: { texture: 'block/stone', tintindex: 0 } } }] }
  });
  const baker = createViewerModelBaker({ json: name => definitions[name], texture: () => ({ layer: 'solid' }) });
  for (const [name, code] of [['a','modelParentCycle'],['texture','textureReferenceCycle']]) {
    assert.throws(() => baker.bake(selection('minecraft:block/' + name), 'minecraft:stone'), error => /** @type {any} */ (error).code === code);
  }
  assert.deepEqual(baker.bake(selection('minecraft:block/tint'), 'minecraft:stone').faces[0].tint, [1,1,1]);
});

test('正式导入器和命令行在读取客户端前拒绝仓库根目录和内部缓存', async t => {
  const { input, source, importViewerResources } = await viewerImportFixture(t, 'craftbody-viewer-boundary-');
  const project = fileURLToPath(new URL('../', import.meta.url)), nested = join(project, 'var', 'viewer-cache');
  const denied = /观看素材缓存必须位于源码仓库外/;
  await assert.rejects(importFromProject({ clientJar: input, outputDirectory: project, states }), denied);
  await assert.rejects(importFromProject({ clientJar: input, outputDirectory: nested, states }), denied);
  await assert.rejects(importViewerResources({ clientJar: input, outputDirectory: join(source, 'cache'), states }), denied);
  const cli = fileURLToPath(new URL('../tools/import-viewer-resources.mjs', import.meta.url));
  await assert.rejects(promisify(execFile)(process.execPath, [cli, '--client-jar', input, '--output', nested]),
    { code: 1, stdout: '', stderr: denied });
});

test('观看缓存经过父目录别名时不先创建子目录，同级真实目录仍可导入',async t=>{
  const {input,output,importViewerResources}=await viewerImportFixture(t,'craftbody-viewer-directory-');
  await writeFile(input,jar());
  await fs.mkdir(output);
  const target=join(output,'real'),alias=join(output,'alias');
  await fs.mkdir(target);
  await fs.symlink(target,alias,process.platform==='win32'?'junction':'dir');
  await assert.rejects(importViewerResources({clientJar:input,outputDirectory:join(alias,'new'),states}),/链接跳转/);
  assert.deepEqual(await readdir(target),[]);
  const actual=await importViewerResources({clientJar:input,outputDirectory:join(target,'new'),states});
  assert.equal(actual.available,5);
  assert.deepEqual(await readdir(join(target,'new')),[actual.revision]);
});

test('外部客户端导入、共享模型、图集、版本化只读端口及重复导入闭合', async t => {
  const { input, output, importViewerResources } = await viewerImportFixture(t, 'craftbody-viewer-import-');
  await writeFile(input, jar());
  const imported = await importViewerResources({ clientJar: input, outputDirectory: output, states });
  assert.equal(imported.available, 5); assert.equal(imported.unavailable, 0); assert.equal(imported.uniqueModels, 4);
  assert.deepEqual(imported.details, []);
  const resources = await createViewerResources({ directory: imported.directory, botName: '角色A' }), signal = new AbortController().signal;
  const page = await resources.models({ signal }); assert.equal(page.revision, imported.revision); assert.equal(page.models.length, 4); assert.deepEqual(page.aliases, [{ stateId: 2, modelStateId: 1 }]);
  assert.ok(page.atlas.url.startsWith('/api/viewer/bots/' + encodeURIComponent('角色A') + '/resources/' + imported.revision));
  const atlas = await resources.resource({ revision: imported.revision, name: 'atlas.png', signal }), decoded = PNG.sync.read(Buffer.from(atlas.bytes));
  assert.equal(decoded.width, 2); assert.deepEqual([...decoded.data], [255,0,0,255,0,255,0,255,0,0,255,255,255,255,0,255]);
  await assert.rejects(resources.resource({ revision: '0'.repeat(64), name: 'atlas.png', signal }), /版本/);
  await assert.rejects(resources.models({ cursor: '../0', signal }), /分页/);
  const again = await importViewerResources({ clientJar: input, outputDirectory: output, states }); assert.equal(again.revision, imported.revision);
  assert.deepEqual(await readdir(output), [imported.revision]);
  const path = join(imported.directory, 'atlas.png'), original = await readFile(path); await writeFile(path, Buffer.concat([original, Buffer.from('bad')]));
  await assert.rejects(resources.resource({ revision: imported.revision, name: 'atlas.png', signal }), /匹配|大小/);
});

test('错误游戏版本拒绝，单帧动画保持静态且取消请求不读资源', async t => {
  const { input, output, importViewerResources } = await viewerImportFixture(t, 'craftbody-viewer-source-');
  await writeFile(input, jar({ version: { protocol_version: 768 } }));
  await assert.rejects(importViewerResources({ clientJar: input, outputDirectory: output, states }), /767/);
  await writeFile(input, jar({ json: { 'assets/minecraft/textures/block/stone.png.mcmeta': { animation: { frametime: 2 } } } }));
  const imported = await importViewerResources({ clientJar: input, outputDirectory: output, states });
  assert.equal(imported.available, 5); assert.ok(!imported.details.some(value => value.reason === 'animatedTextureRequiresTimeline'));
  const resources = await createViewerResources({ directory: imported.directory, botName: 'A' }), controller = new AbortController(); controller.abort();
  await assert.rejects(resources.models({ signal: controller.signal }), error => /** @type {any} */ (error).name === 'AbortError');
});

test('动画PNG保留自定义帧顺序、逐帧时间、插值和每帧像素', async t => {
  const { input, output, importViewerResources } = await viewerImportFixture(t, 'craftbody-viewer-animation-');
  const image = new PNG({width:4,height:2});
  for(let y=0;y<2;y++)for(let x=0;x<4;x++)image.data.set(x<2?[255,0,0,255]:[0,0,255,128],(y*4+x)*4);
  await writeFile(input,jar({png:PNG.sync.write(image),json:{'assets/minecraft/textures/block/stone.png.mcmeta':{animation:{width:2,height:2,frametime:2,frames:[{index:1,time:3},{index:0,time:1},1],interpolate:true}}}}));
  const result = await importViewerResources({clientJar:input,outputDirectory:output,states});
  const source = await createViewerResources({directory:result.directory,botName:'A'}), signal = new AbortController().signal;
  const page = await source.models({signal});
  assert.deepEqual(page.atlas.animations,[{texture:0,interpolate:true,frames:[{texture:0,durationTicks:3},{texture:1,durationTicks:1},{texture:0,durationTicks:2}]}]);
  const atlas = PNG.sync.read(Buffer.from((await source.resource({revision:result.revision,name:'atlas.png',signal})).bytes));
  assert.deepEqual([...atlas.data.slice(0,4)],[0,0,255,128]); assert.deepEqual([...atlas.data.slice(8,12)],[255,0,0,255]);
  assert.equal(page.models.find(entry=>entry.stateId===1)?.model.layer,'translucent');
});

test('方块着色保留草叶水动态来源及固定颜色，幼苗年龄和红石强度分别生效', () => {
  const baker = createViewerModelBaker({ json: () => ({ elements: [{ from: [0,0,0], to: [16,16,16],
    faces: { up: { texture: 'block/stone', tintindex: 0 } } }] }), texture: () => ({ layer: 'solid' }) });
  for (const [block, colorSource] of [['grass_block','grass'], ['oak_leaves','foliage'], ['water','water']]) {
    assert.equal(baker.bake(selection('minecraft:block/tint'), 'minecraft:' + block).faces[0].colorSource, colorSource);
  }
  for (const [block, color] of [['spruce_leaves',0x619961], ['birch_leaves',0x80a755], ['lily_pad',0x208030], ['attached_melon_stem',0xe0c71c]]) {
    assert.deepEqual(baker.bake(selection('minecraft:block/tint'), 'minecraft:' + block).faces[0].tint,
      [Number(color) >> 16 & 255, Number(color) >> 8 & 255, Number(color) & 255].map(value => value / 255));
  }
  for (let age = 0; age <= 7; age++) assert.deepEqual(baker.bake(selection('minecraft:block/tint'), 'minecraft:melon_stem', { age: String(age) }).faces[0].tint,
    [age * 32, 255 - age * 8, age * 4].map(value => value / 255));
  const redstoneColors = [4980736, 7340032, 7995392, 8650752, 9306112, 10027008, 10682368, 11337728,
    11993088, 12648448, 13369344, 14024704, 14680064, 15336960, 15997696, 16724480];
  for (const [power, color] of redstoneColors.entries()) {
    assert.deepEqual(baker.bake(selection('minecraft:block/tint'), 'minecraft:redstone_wire', { power: String(power) }).faces[0].tint,
      [color >> 16 & 255, color >> 8 & 255, color & 255].map(value => value / 255));
  }
  assert.throws(() => baker.bake(selection('minecraft:block/tint'), 'minecraft:melon_stem', { age: '8' }), error => /** @type {any} */ (error).code === 'invalidStemAge');
  assert.throws(() => baker.bake(selection('minecraft:block/tint'), 'minecraft:redstone_wire', { power: '16' }), error => /** @type {any} */ (error).code === 'invalidRedstonePower');
});

test('草叶色表完整导入并只按当前角色与版本读取，缺失或错误尺寸拒绝', async t => {
  const { input, output, importViewerResources } = await viewerImportFixture(t, 'craftbody-viewer-colormap-');
  const image = new PNG({ width: 256, height: 256 }); image.data.fill(255);
  image.data.set([0x12,0x34,0x56,255], 44338 * 4);
  const colors = PNG.sync.write(image), grassPath = 'assets/minecraft/textures/colormap/grass.png', foliagePath = 'assets/minecraft/textures/colormap/foliage.png';
  await writeFile(input, jar({ assets: { [grassPath]: colors, [foliagePath]: colors } }));
  const result = await importViewerResources({ clientJar: input, outputDirectory: output, states });
  const source = await createViewerResources({ directory: result.directory, botName: 'A' }), signal = new AbortController().signal;
  const page = await source.models({ signal }), prefix = '/api/viewer/bots/A/resources/' + result.revision + '/';
  assert.deepEqual(page.atlas.colormaps, { grass: prefix + 'grass.png', foliage: prefix + 'foliage.png' });
  const bytes = (await source.resource({ revision: result.revision, name: 'grass.png', signal })).bytes;
  assert.deepEqual([...PNG.sync.read(Buffer.from(bytes)).data.subarray(44338 * 4, 44338 * 4 + 4)], [0x12,0x34,0x56,255]);
  await assert.rejects(source.resource({ revision: 'old', name: 'grass.png', signal }), /版本/);
  await assert.rejects(source.resource({ revision: result.revision, name: '../grass.png', signal }), /名称/);
  await writeFile(input, jar({ assets: { [grassPath]: colors } }));
  await assert.rejects(importViewerResources({ clientJar: input, outputDirectory: output, states }), /不完整/);
  const small = PNG.sync.write(new PNG({ width: 2, height: 2 }));
  await writeFile(input, jar({ assets: { [grassPath]: small, [foliagePath]: colors } }));
  await assert.rejects(importViewerResources({ clientJar: input, outputDirectory: output, states }), /256/);
});

test('原版不作方向明暗的面、反向范围、裸纹理键与未知cullface均可烘焙', () => {
  const baker = createViewerModelBaker({ json: () => ({ textures: { all: 'block/stone' }, elements: [{ from: [16,16,16], to: [0,0,0],
    shade: false, faces: { west: { texture: 'all', cullface: 'bottom' } } }] }), texture: () => ({ layer: 'solid' }) });
  const model = baker.bake(selection('minecraft:block/inner'), 'minecraft:spawner');
  assert.equal(model.faces[0].shade, false); assert.equal(model.faces[0].cullFace, null);
  assert.equal(model.faces[0].texture, 'minecraft:block/stone');
  assert.deepEqual(model.faces[0].normal.map(value => value || 0), [-1,0,0]);
  assert.ok(model.faces[0].positions.filter((_, index) => index % 3 === 0).every(value => value === 1));
});

test('未注册的流体状态和缺少专用渲染的方块实体列为未支持，不可见方块保留空模型', async t => {
  const { input, output, importViewerResources } = await viewerImportFixture(t, 'craftbody-viewer-render-kind-');
  await writeFile(input, jar({ json: { 'assets/minecraft/blockstates/barrier.json': variants('minecraft:block/empty'), 'assets/minecraft/models/block/empty.json': {} } }));
  const catalog = [states[0], ...['water','chest','barrier'].map((name,index) => ({ stateId: index + 1, name: 'minecraft:' + name, properties: {}, isAir: false }))];
  const result = await importViewerResources({ clientJar: input, outputDirectory: output, states: catalog });
  assert.equal(result.available, 2); assert.equal(result.unavailable, 2);
  assert.deepEqual(result.details.map(value => value.reason), ['unknownFluidState', 'blockEntityRendererRequired']);
});

test('34个原版流体状态从合法客户端纹理导入，遮挡数据进入版本模型', async t => {
  const { input, output, importViewerResources } = await viewerImportFixture(t, 'craftbody-viewer-fluid-import-');
  const image=new PNG({width:16,height:16});image.data.fill(255);
  const asset=PNG.sync.write(image),names=['water_still','water_flow','water_overlay','lava_still','lava_flow'];
  await writeFile(input,jar({assets:Object.fromEntries(names.map(name=>['assets/minecraft/textures/block/'+name+'.png',asset]))}));
  const states=Array.from({length:minecraftBlockRules.stateCount},(_,id)=>minecraftBlockRules.stateById(id))
    .filter(state=>['minecraft:water','minecraft:lava','minecraft:bubble_column'].includes(state.name));
  const imported=await importViewerResources({clientJar:input,outputDirectory:output,states});
  assert.equal(imported.available,34);assert.equal(imported.unavailable,0);
  const source=await createViewerResources({directory:imported.directory,botName:'A'}),signal=new AbortController().signal;
  const page=await source.models({signal});
  assert.ok(page.models.every(entry=>entry.model.fluid&&entry.model.render&&entry.model.faces.length===0));
  assert.ok(page.models.some(entry=>entry.model.fluid?.kind==='water'));assert.ok(page.models.some(entry=>entry.model.fluid?.kind==='lava'));
});

test('相同修订已有空目录时，先核验内容且不以目录改名替换它',async t=>{
  const {input,output,importViewerResources}=await viewerImportFixture(t,'craftbody-viewer-empty-');
  await writeFile(input,jar());
  const load=()=>importViewerResources({clientJar:input,outputDirectory:output,states});
  const first=await load();
  const second=join(output,'different-cache');
  const directory=join(second,first.revision);
  await fs.mkdir(directory,{recursive:true});
  const stat=await fs.lstat(directory,{bigint:true});
  const actual=fs.rename;
  let writes=0;
  const watcher=t.mock.method(fs,'rename',/** @type {typeof fs.rename} */(async(from,to)=>{
    if(to===directory||to===first.directory)writes++;
    return actual(from,to);
  }));
  try{
    await assert.rejects(importViewerResources({clientJar:input,outputDirectory:second,states}));
    assert.deepEqual(await readdir(second),[first.revision]);
    assert.deepEqual(await readdir(directory),[]);
    assert.equal((await fs.lstat(directory,{bigint:true})).ino,stat.ino);
    assert.equal((await load()).directory,first.directory);
    assert.equal(writes,0);
  }finally{watcher.mock.restore();}
});

for(const mode of ['busy','busyAgain','denied','collision','absent']){
  test('目录改名期间区分短暂占用、真实冲突和错误来源 '+mode,async t=>{
    const {input,output,importViewerResources}=await viewerImportFixture(t,'craftbody-viewer-rename-');
    await writeFile(input,jar());
    const load=()=>importViewerResources({clientJar:input,outputDirectory:output,states});
    const original=fs.rename;
    const cause=Object.assign(new Error('目录无法改名'),{code:mode==='absent'?'EEXIST':'EPERM'});
    let calls=0,physicalBusy=0,published=0;
    const sources=new Set(),targets=new Set();
    const changed=t.mock.method(fs,'rename',/** @type {typeof fs.rename} */(async(from,to)=>{
      if(!String(from).startsWith(join(output,'.import-')))return original(from,to);
      calls++;sources.add(from);targets.add(to);
      if(mode==='busyAgain'&&calls===2)throw Object.assign(new Error('目录仍被占用'),{code:'EBUSY'});
      if((mode==='busy'||mode==='busyAgain')&&calls>1){
        // 原生改名也可能短暂占用。原样抛回导入器，只有实际返回的占用错误才计入额外重试。
        try{await original(from,to);published++;return;}
        catch(error){
          const code=/** @type {NodeJS.ErrnoException} */(error).code;
          if(code==='EPERM'||code==='EACCES'||code==='EBUSY')physicalBusy++;
          throw error;
        }
      }
      if(mode==='collision'){
        await fs.mkdir(to);
        await writeFile(join(String(to),'manifest.json'),'{}');
      }
      throw cause;
    }));
    try{
      if(mode==='busy'||mode==='busyAgain'){
        const result=await load();
        assert.equal(calls-physicalBusy,mode==='busy'?2:3);
        assert.equal(published,1);assert.deepEqual([...targets],[result.directory]);
        assert.deepEqual(await readdir(output),[result.revision]);
        assert.equal((await createViewerResources({directory:result.directory,botName:'A'})).revision,result.revision);
      }else if(mode==='collision'){
        await assert.rejects(load(),/已有同版本观看资源内容冲突/);
        assert.equal(calls,1);
        const entries=await readdir(output);
        assert.equal(entries.length,1);
        assert.equal(await readFile(join(output,entries[0],'manifest.json'),'utf8'),'{}');
      }else{
        await assert.rejects(load(),error=>error===cause);
        if(mode==='absent')assert.equal(calls,1);
        else assert.equal(calls,5);
        assert.deepEqual(await readdir(output),[]);
      }
      assert.ok(calls<=5);assert.equal(sources.size,1);assert.equal(targets.size,1);
    }finally{changed.mock.restore();}
  });
}

test('正常命令行入口采用固定全量状态目录，结果明确包含缺失状态数量', async t => {
  const directory = await temporaryDirectory(t, 'craftbody-viewer-cli-'), input = join(directory, 'client.jar');
  await writeFile(input, jar());
  const result = await promisify(execFile)(process.execPath, viewerImportCommand(directory), { cwd: directory, maxBuffer: 262144 });
  const summary = JSON.parse(result.stdout);
  assert.equal(summary.directory, join(directory, 'cache', summary.revision));
  assert.equal(summary.available, 4); assert.ok(summary.states > 10000); assert.equal(summary.available + summary.unavailable, summary.states);
  assert.equal((await createViewerResources({ directory: summary.directory, botName: 'A' })).revision, summary.revision);
});

test('资源文件通过同一有界句柄读取，超限及并发增长拒绝', async t => {
  const directory = await temporaryDirectory(t,'craftbody-viewer-file-'), path = join(directory,'source.bin');
  await writeFile(path,Buffer.alloc(8388608,1));
  await assert.rejects(readViewerResourceFile(path,1024),/大小/);
  const reading = assert.rejects(readViewerResourceFile(path,8388608),/大小|变化/);
  await appendFile(path,Buffer.alloc(1048576,2)); await reading;
  await writeFile(path,Buffer.from([1,2,3])); assert.deepEqual([...await readViewerResourceFile(path,3)],[1,2,3]);
});
