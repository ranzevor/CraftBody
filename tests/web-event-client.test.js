import test from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { createPlayerEventClient } from '../web/shared.js';
import { httpFixture, until } from './helpers/httpApplication.js';

const csrfToken = 'a'.repeat(43);
const flush = async () => { for (let index = 0; index < 20; index++) await Promise.resolve(); };
/** @param {string} [name] @param {string} [cursor] */
function snapshot(name = 'A', cursor = 'snapshot-cursor') {
  return { schemaVersion: 1, type: 'snapshot', cursor, snapshot: {
    roles: [{ name, roleRef: 'role-' + name, state: 'ready' }],
    operations: [{ roleRef: 'role-' + name, operations: [], complete: true, nextCursor: null }]
  } };
}
/** @param {string} [name] @param {string} [cursor] */
function action(name = 'A', cursor = 'action-cursor') {
  return { schemaVersion: 1, type: 'event', event: { type: 'ACTION_STARTED', cursor,
    data: { role: { name, roleRef: 'role-' + name }, operation: { ref: 'operation', state: 'running' } } } };
}
/** @param {any} [options] */
function fixture(options = {}) {
  /** @type {any[]} */ const sockets = [];
  /** @type {any[]} */ const snapshots = [];
  /** @type {any[]} */ const events = [];
  /** @type {string[]} */ const states = [];
  /** @type {Map<number,{callback:()=>void,delay:number}>} */ const timers = new Map();
  let timerId = 0;
  const client = createPlayerEventClient({ origin: options.origin ?? 'http://127.0.0.1:1234',
    authorize: options.authorize ?? (async () => csrfToken), onSnapshot: value => snapshots.push(value),
    onEvent: value => events.push(value), onState: value => states.push(value),
    schedule: (callback, delay) => { const id = ++timerId; timers.set(id, { callback, delay }); return id; },
    cancel: id => { timers.delete(/** @type {number} */ (id)); },
    socketFactory: (url, protocol) => {
      /** @type {any} */ const socket = { url, protocol, readyState: 0, sent: [], closes: 0,
        onopen: null, onmessage: null, onclose: null, onerror: null,
        open() { this.readyState = 1; this.onopen?.({}); },
        send(/** @type {string} */ text) { this.sent.push(JSON.parse(text)); },
        message(/** @type {any} */ value) { this.onmessage?.({ data: typeof value === 'string' ? value : JSON.stringify(value) }); },
        end(/** @type {string} */ reason = '', code = 1006) { this.readyState = 3; this.onclose?.({ reason, code }); },
        close() { this.closes++; this.readyState = 3; }
      };
      sockets.push(socket); return socket;
    }
  });
  return { client, sockets, snapshots, events, states, timers,
    async retry() {
      const next = [...timers].find(([, timer]) => timer.delay !== 10000);
      assert.ok(next, 'expected reconnect timer'); timers.delete(next[0]); next[1].callback(); await flush();
    }
  };
}

test('事件客户端使用同源 WSS、单次订阅和角色快照，游标只放在消息中', async t => {
  const f = fixture({ origin: 'https://craft.example' }); t.after(f.client.close);
  f.client.select('A'); await flush(); const socket = f.sockets[0]; socket.open();
  assert.equal(socket.url, 'wss://craft.example/api/events'); assert.equal(socket.protocol, 'craftbody.events.v1');
  assert.deepEqual(socket.sent, [{ schemaVersion: 1, type: 'subscribe', csrfToken, botName: 'A' }]);
  socket.message(snapshot()); assert.equal(f.snapshots.length, 1); assert.equal(f.states.at(-1), 'live');
  assert.equal(f.timers.size, 0); assert.ok(!socket.url.includes(csrfToken));
});

test('当前角色的可见通知按游标消费一次，角色不匹配或坐标缺失时拒绝显示',async t=>{
  for(const mode of ['wrong','missing']){
    const f=fixture();t.after(f.client.close);f.client.select('A');await flush();
    const socket=f.sockets[0];socket.open();socket.message(snapshot());
    const notice={watch:'blocks',name:'minecraft:dirt',position:{x:1,y:2,z:3},dimension:'minecraft:overworld'};
    const data={role:{name:'A',roleRef:'role-A'},notice};
    const event={schemaVersion:1,type:'event',event:{type:'WORLD_NOTICE',cursor:'notice-A',data}};
    socket.message(event);socket.message(event);
    assert.equal(f.events.length,1);assert.deepEqual(f.events[0].data, data);
    const invalid=mode==='wrong'?{...data,role:{name:'B',roleRef:'role-B'}}:{...data,notice:{...notice,position:null}};
    socket.message({...event,event:{...event.event,cursor:'notice-B',data:invalid}});
    assert.equal(f.events.length,1);
    assert.equal(f.states.at(-1),'recovering');
  }
});

test('断线以最后已应用游标续接，重复消息不重复消费', async t => {
  const f = fixture(); t.after(f.client.close); f.client.select('A'); await flush();
  const first = f.sockets[0]; first.open(); first.message(snapshot()); first.message(action()); first.message(action());
  assert.equal(f.events.length, 1); first.end(); assert.equal(f.states.at(-1), 'recovering'); await f.retry();
  const second = f.sockets[1]; second.open(); assert.equal(second.sent[0].cursor, 'action-cursor');
  second.message({ schemaVersion: 1, type: 'resumed', cursor: 'resumed-cursor' });
  second.message(action('A', 'next-action')); assert.equal(f.events.length, 2); assert.equal(f.snapshots.length, 1);
});

test('过期游标应用恢复快照后建立新订阅，后续事件仍能到达', async t => {
  const f = fixture(); t.after(f.client.close); f.client.select('A'); await flush();
  const first = f.sockets[0]; first.open(); first.message(snapshot()); first.end(); await f.retry();
  const second = f.sockets[1]; second.open(); second.message({ ...snapshot('A', 'recovery-cursor'), type: 'recovery', reason: 'cursorExpired' });
  assert.equal(f.snapshots.length, 2); second.end('snapshotRequired', 1000); await f.retry();
  const third = f.sockets[2]; third.open(); assert.ok(!Object.hasOwn(third.sent[0], 'cursor'));
  third.message(snapshot('A', 'fresh-cursor')); third.message(action()); assert.equal(f.events.length, 1);
});

test('角色切换关闭旧连接并丢弃迟到回调，角色间不复用游标', async t => {
  const f = fixture(); t.after(f.client.close); f.client.select('A'); await flush();
  const first = f.sockets[0]; first.open(); first.message(snapshot()); const late = first.onmessage;
  f.client.select('B'); assert.equal(first.closes, 1); await flush(); const second = f.sockets[1]; second.open();
  assert.equal(second.sent[0].botName, 'B'); assert.ok(!Object.hasOwn(second.sent[0], 'cursor'));
  late({ data: JSON.stringify(action()) }); assert.equal(f.events.length, 0);
  second.message(snapshot('B')); second.message(action('B')); assert.equal(f.events.length, 1);
  assert.equal(f.events[0].data.role.name, 'B');
});

test('错误角色、乱序消息和非法消息触发重新快照，合法邻例继续消费', async t => {
  for (const invalid of [action(), '{', { schemaVersion: 2, type: 'snapshot' }, snapshot('B')]) {
    const f = fixture(); t.after(f.client.close); f.client.select('A'); await flush(); f.sockets[0].open();
    f.sockets[0].message(invalid); assert.equal(f.events.length, 0); assert.equal(f.snapshots.length, 0);
    await f.retry(); const next = f.sockets[1]; next.open(); assert.ok(!Object.hasOwn(next.sent[0], 'cursor'));
    next.message(snapshot()); next.message(action()); assert.equal(f.events.length, 1);
  }
  const f = fixture(); t.after(f.client.close); f.client.select('A'); await flush(); f.sockets[0].open(); f.sockets[0].message(snapshot());
  f.sockets[0].message(action('B')); assert.equal(f.events.length, 0); assert.equal(f.states.at(-1), 'recovering');
});

test('关闭清除连接与计时器，待完成的身份读取不能再打开连接', async () => {
  const f = fixture(); f.client.select('A'); await flush(); f.sockets[0].open(); f.sockets[0].message(snapshot());
  f.sockets[0].end(); assert.equal(f.timers.size, 1); f.client.close(); f.client.close(); assert.equal(f.timers.size, 0);
  let finish = /** @type {(value:string)=>void} */ (() => {});
  const pending = fixture({ authorize: () => new Promise(resolve => { finish = resolve; }) });
  pending.client.select('A'); pending.client.close(); finish(csrfToken); await flush(); assert.equal(pending.sockets.length, 0);
});

test('真实 HTTP 和 WS 中客户端接收当前角色快照、动作开始和实际终态', async t => {
  const f = await httpFixture({ bearer: true }); t.after(f.close); const login = await f.login();
  /** @type {any[]} */ const snapshots = [];
  /** @type {any[]} */ const events = [];
  const client = createPlayerEventClient({ origin: f.server.origin, authorize: async () => login.csrf,
    onSnapshot: value => snapshots.push(value), onEvent: value => events.push(value),
    socketFactory: (url, protocol) => /** @type {any} */ (new WebSocket(url, protocol, {
      headers: { origin: f.server.origin, cookie: login.cookie }, perMessageDeflate: false
    }))
  });
  t.after(client.close); client.select('A'); await until(() => snapshots.length === 1);
  const result = await f.request('/api/player/call', { body: { requestId: 'browser-events-wait', name: 'wait_for',
    arguments: { intent: 'duration', durationMs: 10 } }, headers: login.headers });
  assert.equal(result.status, 200); await until(() => events.some(event => event.type === 'ACTION_STARTED'));
  f.clock.advanceTo(10); await until(() => events.some(event => event.type === 'ACTION_SETTLED'));
  const terminal = events.find(event => event.type === 'ACTION_SETTLED'); assert.equal(terminal.data.operation.state, 'completed');
  assert.equal(terminal.data.role.name, 'A'); assert.equal(snapshots[0].roles.length, 1);
});
