import assert from 'node:assert/strict';
import { createServer, Socket } from 'node:net';
import protocol from 'minecraft-protocol';

// 遗留的引用句柄在总期限到达时使探针失败；正常退出不必等待此计时器。
setTimeout(() => {
  process.stderr.write('公开 Client 本机握手探针超过总期限。\n');
  process.exit(1);
}, 10_000).unref();

import { createSocketConnector } from '../../../src/adapters/minecraft/socketConnector.js';
import { createMonotonicClock } from '../../../src/sessions/clock.js';
assert.equal(typeof protocol.Client, 'function', '候选包必须公开 Client。');
assert.equal(typeof protocol.createClient, 'function', '候选包必须公开 createClient。');
const minecraftVersion = '1.21.1';

const peers = new Set();
const packets = [];
const failures = [];
let resolveLogin;
let rejectLogin;
const login = new Promise((resolve, reject) => {
  resolveLogin = resolve;
  rejectLogin = reject;
});
// 连接装配失败也由统一等待结果报告，避免提前拒绝成为未处理错误。
void login.catch(() => {});

const server = createServer(socket => {
  peers.add(socket);
  socket.once('close', () => peers.delete(socket));
  const peer = new protocol.Client(true, minecraftVersion, undefined, true);
  peer.on('error', rejectLogin);
  peer.on('set_protocol', packet => {
    packets.push({ name: 'set_protocol', protocolVersion: packet.protocolVersion, nextState: packet.nextState });
    peer.state = protocol.states.LOGIN;
  });
  peer.on('login_start', packet => {
    packets.push({ name: 'login_start', username: packet.username });
    resolveLogin();
  });
  peer.setSocket(socket);
});
server.on('error', rejectLogin);

const clock = createMonotonicClock();
const controller = new AbortController();
let connector;
let client;
let deadline;
let result;
let clientReturned = false;
let actualSocket = false;
let boundAfterClientReturn = false;
let disconnects = 0;

try {
  await new Promise((resolve, reject) => {
    const onError = error => { server.off('listening', onListening); reject(error); };
    const onListening = () => { server.off('error', onError); resolve(); };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(0, '127.0.0.1');
  });
  const endpoint = server.address();
  assert.ok(endpoint && typeof endpoint === 'object', '本机监听端点不存在。');
  const context = {
    contextRef: 'public-client', sessionRef: 'public-client', clock,
    signal: controller.signal, deadlineMonoMs: clock.nowMonoMs() + 3000,
  };
  connector = createSocketConnector({
    context, host: '127.0.0.1', port: endpoint.port, cleanupTimeoutMs: 1000,
    isCurrent: () => true,
    onFailure: reason => { failures.push(reason); rejectLogin(new Error(reason)); },
    onDisconnected: () => { disconnects++; },
  });
  client = protocol.createClient({
    version: minecraftVersion, auth: 'offline', host: '127.0.0.1', port: endpoint.port,
    username: 'SocketAudit', hideErrors: true, profilesFolder: false,
    connect: target => connector.connect({
      setSocket: socket => {
        boundAfterClientReturn = clientReturned;
        actualSocket = socket instanceof Socket;
        assert.equal(target, client, '绑定对象必须为已返回的公开 Client。');
        target.setSocket(socket);
      },
    }),
  });
  clientReturned = true;
  client.on('error', rejectLogin);
  deadline = setTimeout(() => rejectLogin(new Error('本机协议握手超时。')), 3000);
  await login;
  clearTimeout(deadline);
  const closed = await connector.close(clock.nowMonoMs() + 1000);
  assert.equal(actualSocket, true, '协议客户端必须使用真实 Node Socket。');
  assert.equal(client instanceof protocol.Client, true, 'createClient 必须返回公开 Client 实例。');
  assert.equal(boundAfterClientReturn, true, 'Socket 必须在 createClient 返回后绑定。');
  assert.deepEqual(packets, [
    { name: 'set_protocol', protocolVersion: 767, nextState: 2 },
    { name: 'login_start', username: 'SocketAudit' },
  ]);
  assert.deepEqual(closed, { status: 'closed', reason: null, socketClosed: true });
  assert.equal(client.ended, true, '公开 Client 必须完成关闭。');
  assert.equal(disconnects, 1, '断开通知必须恰好一次。');
  assert.deepEqual(failures, []);
  result = { minecraftVersion, publicClient: client instanceof protocol.Client, actualSocket, boundAfterClientReturn, packets, clientEnded: client.ended, closed, inspect: connector.inspect(), disconnects };
} finally {
  clearTimeout(deadline);
  if (connector) await connector.close(clock.nowMonoMs() + 100);
  for (const socket of peers) socket.destroy();
  if (server.listening) await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  clock.dispose();
}

process.stdout.write(`${JSON.stringify(result)}\n`);
