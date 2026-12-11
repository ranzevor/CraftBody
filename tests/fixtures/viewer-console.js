import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { randomUUID } from 'node:crypto';
import { WebSocketServer, WebSocket } from 'ws';
import { buildWeb } from '../../tools/build-web.mjs';
import { loadWebAssets } from '../../src/adapters/http/webAssets.js';
import { parseViewerClientMessage } from '../../src/contracts/viewer.js';

const directory = await mkdtemp(join(tmpdir(), 'craftbody-viewer-browser-'));
const csrfToken = 'v'.repeat(43), resourceRevision = 'fixture-resources-v1';
const positions = [
  ['west', [-1,0,0], [0,0,0,0,0,1,0,1,1,0,1,0]], ['east', [1,0,0], [1,0,1,1,0,0,1,1,0,1,1,1]],
  ['down', [0,-1,0], [0,0,1,0,0,0,1,0,0,1,0,1]], ['up', [0,1,0], [0,1,0,0,1,1,1,1,1,1,1,0]],
  ['north', [0,0,-1], [1,0,0,0,0,0,0,1,0,1,1,0]], ['south', [0,0,1], [0,0,1,1,0,1,1,1,1,0,1,1]]
];
/** @param {number} texture */
const cube = texture => ({ layer: 'solid', occlusionMask: 63, cullGroup: null, faces: positions.map(([cullFace, normal, points]) =>
  ({ cullFace, normal, positions: points, texture, uv: [0,0,1,0,1,1,0,1], tint: [1,1,1] })) });
const models = [{ stateId: 0, model: { layer: 'solid', occlusionMask: 0, cullGroup: null, faces: [] } }, { stateId: 1, model: cube(0) }, { stateId: 2, model: cube(1) },
  { stateId: 4, model: { layer: 'solid', occlusionMask: 0, cullGroup: null, faces: [], parts: [{ random: 'position', variants: [{ weight: 1, model: cube(0) }, { weight: 3, model: cube(1) }] }] } }];
for (const [stateId, colorSource] of [[5, 'grass'], [6, 'foliage'], [7, 'water']]) {
  const model = cube(2); models.push({ stateId: /** @type {number} */ (stateId), model: {
    ...model, faces: model.faces.map(face => ({ ...face, colorSource }))
  } });
}
const biomePalette = [
  { id: 0, temperature: 0.8, downfall: 0.4, grassColor: null, foliageColor: null, waterColor: 0x3366ee, grassColorModifier: 'none' },
  { id: 1, temperature: 0.7, downfall: 0.8, grassColor: null, foliageColor: 0xbb3399, waterColor: 0x33ccaa, grassColorModifier: 'none' }
];
const animations = [{ texture: 1, frames: [{ texture: 1, durationTicks: 6 }, { texture: 0, durationTicks: 6 }], interpolate: true }];
/** @param {Buffer} data */
function crc32(data) {
  let value = 0xffffffff;
  for (const byte of data) { value ^= byte; for (let bit = 0; bit < 8; bit++) value = value >>> 1 ^ (value & 1 ? 0xedb88320 : 0); }
  return (value ^ 0xffffffff) >>> 0;
}
/** @param {string} name @param {Buffer} data */
function pngChunk(name, data) {
  const type = Buffer.from(name), header = Buffer.alloc(4), checksum = Buffer.alloc(4); header.writeUInt32BE(data.length); checksum.writeUInt32BE(crc32(Buffer.concat([type, data])));
  return Buffer.concat([header, type, data, checksum]);
}
const pngHeader = Buffer.alloc(13); pngHeader.writeUInt32BE(48); pngHeader.writeUInt32BE(16, 4); pngHeader[8] = 8; pngHeader[9] = 6;
const pixels = Buffer.alloc(16 * (48 * 4 + 1));
for (let y = 0; y < 16; y++) for (let x = 0; x < 48; x++) {
  const offset = y * 193 + 1 + x * 4, color = x < 16 ? [60, 170, 75] : x < 32 ? [220, 70, 50] : [255,255,255];
  pixels[offset] = color[0]; pixels[offset + 1] = color[1]; pixels[offset + 2] = color[2]; pixels[offset + 3] = 255;
}
const atlas = Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]), pngChunk('IHDR', pngHeader), pngChunk('IDAT', deflateSync(pixels)), pngChunk('IEND', Buffer.alloc(0))]);
/** @param {'grass'|'foliage'} kind */
function colormap(kind) {
  const header = Buffer.from(pngHeader); header.writeUInt32BE(256); header.writeUInt32BE(256, 4);
  const pixels = Buffer.alloc(256 * 1025);
  for (let y = 0; y < 256; y++) for (let x = 0; x < 256; x++) {
    const offset = y * 1025 + 1 + x * 4;
    const color = kind === 'grass' ? (y * 256 + x === 28748 ? [40,110,230] : [70,190,45]) : [25,145,85];
    pixels.set([...color, 255], offset);
  }
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]), pngChunk('IHDR', header), pngChunk('IDAT', deflateSync(pixels)), pngChunk('IEND', Buffer.alloc(0))]);
}
const colormaps = { grass: colormap('grass'), foliage: colormap('foliage') };
const section = { x: 0, y: 4, z: 0, revision: 1, blockStates: Array(4096).fill(0), skyLight: Array(2048).fill(255), blockLight: Array(2048).fill(0), biomeIds: Array(64).fill(0) };
for (let z = 0; z < 16; z++) for (let x = 0; x < 16; x++) section.blockStates[z * 16 + x] = 5;
for (let y = 1; y <= 3; y++) section.blockStates[y * 256 + 10 * 16 + 8] = 2;
section.blockStates[256 + 10 * 16 + 6] = 4;
section.blockStates[256 + 9 * 16 + 5] = 6;
section.blockStates[256 + 9 * 16 + 11] = 7;
/** @type {(typeof section)[]} */ const neighbours = [];
for (let y = 3; y <= 5; y++) for (let z = -1; z <= 1; z++) for (let x = -1; x <= 1; x++) {
  if (x === 0 && y === 4 && z === 0) continue;
  neighbours.push({ ...section, x, y, z, blockStates: Array(4096).fill(0), biomeIds: Array(64).fill(0) });
}
let scope = { sessionRef: 'fixture-A', epoch: 1, dimensionEpoch: 1, dimensionRef: 'minecraft:overworld', minY: -64, height: 384, hashedBiomeSeed: '0000000000000000' };
let entities = [{ ref: 'fixture-entity', type: 'fixture:marker', x: 9.5, y: 65.5, z: 8.5, yaw: 0, pitch: 0 }];
const camera = { x: 8.5, y: 65, z: 4.5, yaw: 0, pitch: 12, eyeHeight: 1.62 };
const inventory = { selectedSlot: 0, slots: [{ slot: 36, status: 'resolved', item: 'minecraft:stone', count: 8, displayName: '测试石料', damage: null, maxDamage: null }] };
/** @type {Map<WebSocket,{streamRef:string,sequence:number}>} */ const clients = new Map();
let opens = 0;
/** @param {WebSocket} socket @param {string} type @param {object} data */
function send(socket, type, data) {
  const client = clients.get(socket);
  if (client && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ schemaVersion: 1, streamRef: client.streamRef, sequence: ++client.sequence, type, ...data }));
}
/** @param {WebSocket} socket */
function snapshot(socket) {
  const snapshotRef = randomUUID();
  send(socket, 'snapshotStart', { snapshotRef, resourceRevision, scope, camera, inventory, biomePalette });
  send(socket, 'snapshotSection', { snapshotRef, section });
  for (const section of neighbours) send(socket, 'snapshotSection', { snapshotRef, section });
  send(socket, 'snapshotEntities', { snapshotRef, entities });
  send(socket, 'snapshotEnd', { snapshotRef });
}
const viewer = new WebSocketServer({ noServer: true, perMessageDeflate: false, maxPayload: 1024 });
viewer.on('connection', socket => {
  let subscribed = false;
  socket.on('message', bytes => {
    try {
      const message = parseViewerClientMessage(bytes.toString());
      if (message.type === 'subscribe') {
        if (subscribed || message.botName !== 'A' || message.csrfToken !== csrfToken) { socket.close(1008); return; }
        subscribed = true; clients.set(socket, { streamRef: randomUUID(), sequence: 0 }); opens++; snapshot(socket);
      }
    } catch { socket.close(1008); }
  });
  socket.on('close', () => clients.delete(socket));
});
const html = '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>Viewer 合成场景</title><link rel="icon" href="/favicon.svg"><link rel="stylesheet" href="/assets/styles.css"><main class="shell"><h1>Viewer 合成场景</h1><div class="toolbar"><button id="open">开始观看</button><button id="close">停止观看</button><button data-stage="block">更新方块</button><button data-stage="entity">移除实体</button><button data-stage="dimension">切换维度</button><button data-stage="gap">制造缺口</button><button data-stage="particle">触发粒子</button><button data-stage="damage">触发受伤</button><button data-stage="biome">切换生物群系</button><button data-stage="biomeNeighbour">更新邻区颜色</button></div><p id="status" role="status"></p><div id="viewport" class="viewer-viewport"></div><pre id="result"></pre></main><script type="module" src="/fixture.js"></script></html>';
const script = `import {createViewerPanel} from '/assets/viewer.js';
const panel=createViewerPanel({container:document.querySelector('#viewport'),status:document.querySelector('#status'),authorize:async()=>${JSON.stringify(csrfToken)},onUnauthorized:()=>{throw Error('unexpected unauthorized');}});
document.querySelector('#open').onclick=()=>panel.open('A');document.querySelector('#close').onclick=()=>panel.close();
for(const button of document.querySelectorAll('[data-stage]'))button.onclick=()=>fetch('/fixture/'+button.dataset.stage,{method:'POST'});
const timer=setInterval(()=>{document.querySelector('#result').textContent=JSON.stringify(panel.inspect());},100);
window.addEventListener('pagehide',()=>{clearInterval(timer);panel.dispose();},{once:true});window.viewerFixture=panel;`;
/** @type {ReturnType<typeof createServer>} */ let server;
try {
  const built = await buildWeb({ outputDirectory: directory }), loaded = await loadWebAssets(built.directory, built.sourceSha256);
  server = createServer((request, response) => {
    const path = request.url ?? '/';
    response.setHeader('content-security-policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'");
    response.setHeader('cache-control', 'no-store');
    const json = (/** @type {unknown} */ value) => { response.setHeader('content-type', 'application/json'); response.end(JSON.stringify(value)); };
    if (path === '/') { response.setHeader('content-type', 'text/html'); response.end(html); return; }
    if (path === '/fixture.js') { response.setHeader('content-type', 'text/javascript'); response.end(script); return; }
    if (path === '/api/viewer/bots/A/models') { json({ ok: true, revision: resourceRevision, models, aliases: [{ stateId: 3, modelStateId: 2 }], atlas: { url: '/api/viewer/bots/A/resources/' + resourceRevision + '/atlas.png', columns: 3, rows: 1, animations,
      colormaps: { grass: '/api/viewer/bots/A/resources/' + resourceRevision + '/grass.png', foliage: '/api/viewer/bots/A/resources/' + resourceRevision + '/foliage.png' } } }); return; }
    if (path === '/api/viewer/bots/A/resources/' + resourceRevision + '/atlas.png') { response.setHeader('content-type', 'image/png'); response.end(atlas); return; }
    if (path === '/api/viewer/bots/A/resources/' + resourceRevision + '/grass.png' || path === '/api/viewer/bots/A/resources/' + resourceRevision + '/foliage.png') {
      response.setHeader('content-type', 'image/png'); response.end(path.endsWith('/grass.png') ? colormaps.grass : colormaps.foliage); return;
    }
    if (path === '/fixture/stats') { json({ clients: clients.size, opens, dimensionEpoch: scope.dimensionEpoch }); return; }
    if (request.method === 'POST' && path.startsWith('/fixture/')) {
      const stage = path.slice('/fixture/'.length);
      if (stage === 'block') { section.blockStates[256 + 9 * 16 + 7] = 3; section.revision++; for (const socket of clients.keys()) send(socket, 'update', { scope, sections: [section] }); }
      else if (stage === 'biome') { section.biomeIds.fill(1); section.revision++; for (const socket of clients.keys()) send(socket, 'update', { scope, sections: [section] }); }
      else if (stage === 'biomeNeighbour') {
        const neighbour = neighbours.find(value => value.x === 1 && value.y === 4 && value.z === 0);
        if (neighbour) { neighbour.biomeIds.fill(1); neighbour.revision++; for (const socket of clients.keys()) send(socket, 'update', { scope, sections: [neighbour] }); }
      }
      else if (stage === 'entity') { entities = []; for (const socket of clients.keys()) send(socket, 'update', { scope, removedEntities: ['fixture-entity'] }); }
      else if (stage === 'dimension') { scope = { ...scope, dimensionEpoch: scope.dimensionEpoch + 1, dimensionRef: 'minecraft:the_nether', minY: 0, height: 256 }; for (const socket of clients.keys()) snapshot(socket); }
      else if (stage === 'gap') { for (const [socket, client] of clients) { client.sequence++; send(socket, 'update', { scope, camera }); } }
      else if (stage === 'particle' || stage === 'damage') {
        const effect = { name: stage, x: 8.5, y: 66.5, z: 7.5, remainingMs: 1500,
          data: stage === 'particle' ? { color: 16776960, size: 0.15, count: 12, velocity: [0, 0.2, 0] } : { entityRef: null, strength: 0.6 } };
        for (const socket of clients.keys()) send(socket, 'effects', { scope, effects: [effect] });
      }
      else { response.statusCode = 404; json({ ok: false }); return; }
      json({ ok: true }); return;
    }
    const asset = loaded.assets.get(path);
    if (asset) { response.setHeader('content-type', asset.type); response.end(asset.bytes); return; }
    response.statusCode = 404; json({ ok: false, error: { code: 'notFound', message: '没有此测试入口。' } });
  });
  server.on('upgrade', (request, socket, head) => {
    if (request.url !== '/api/viewer' || request.headers['sec-websocket-protocol'] !== 'craftbody.viewer.v1') { socket.destroy(); return; }
    viewer.handleUpgrade(request, socket, head, connection => viewer.emit('connection', connection, request));
  });
  await new Promise(/** @param {(value?:void)=>void} resolve */ resolve => server.listen(0, '127.0.0.1', resolve));
  const address = /** @type {import('node:net').AddressInfo} */ (server.address());
  process.stdout.write(JSON.stringify({ kind: 'syntheticViewerBrowserFixture', origin: 'http://127.0.0.1:' + address.port, sourceSha256: built.sourceSha256, gameConnection: false }) + '\n');
} catch (error) { await rm(directory, { recursive: true, force: true }); throw error; }
let closing = false;
async function close() {
  if (closing) return; closing = true;
  for (const socket of clients.keys()) socket.terminate();
  await new Promise(resolve => viewer.close(resolve)); server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
  await rm(directory, { recursive: true, force: true }); process.stdin.pause(); process.stdout.write('{"closed":true}\n');
}
process.stdin.setEncoding('utf8'); process.stdin.on('data', text => { if (text.toString().trim() === 'stop') void close(); }); process.stdin.once('end', () => { void close(); });
process.once('SIGINT', () => { void close(); }); process.once('SIGTERM', () => { void close(); }); process.stdin.resume();
