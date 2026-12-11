import test from 'node:test';
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { createWireEncoder } from '../src/adapters/minecraft/wireEncoder.js';
import { WireWriteError } from '../src/adapters/minecraft/wireWriter.js';
import { WireReadError } from '../src/adapters/minecraft/wireCursor.js';

/** @param {any} root @param {Record<string,any>} [types] */
function encoder(root, types = {}) { return createWireEncoder({ types, root }); }
/** @param {()=>unknown} run @param {string|string[]|null} [code] */
function rejected(run, code = null) {
  assert.throws(run, error => error instanceof WireWriteError && (code === null || (Array.isArray(code) ? code.includes(error.code) : error.code === code)));
}
/** @param {Buffer} actual @param {string} expected */
function bytes(actual, expected) { assert.deepEqual(actual, Buffer.from(expected, 'hex')); }

const stringType = ['pstring', { countType: 'varint' }];
const slotType = ['container', [
  { name: 'itemCount', type: 'varint' },
  { anon: true, type: ['switch', { compareTo: 'itemCount', fields: { 0: 'void' }, default: ['container', [
    { name: 'itemId', type: 'varint' }, { name: 'componentCount', type: 'varint' },
    { name: 'components', type: ['array', { count: 'componentCount', type: 'u8' }] },
  ]] }] },
]];

test('编译复制字段、mapper与switch描述符，后续源改写不能漂移既有编码', () => {
  const mapper = ['mapper', { type: 'varint', mappings: { '0x01': 'wide', 2: 'small' } }];
  const branch = ['switch', { compareTo: 'kind', fields: { wide: 'u16', small: 'u8' }, default: 'void' }];
  const root = ['container', [{ name: 'kind', type: mapper }, { name: 'payload', type: branch }, { name: 'tail', type: 'u8' }]];
  /** @type {Record<string,any>} */ const types = { packet: root };
  const source = structuredClone(types);
  const port = encoder('packet', types);
  assert.deepEqual(types, source);
  assert.ok(Object.isFrozen(port));
  bytes(port.encode({ kind: 'wide', payload: 258, tail: 9 }), '01010209');
  types.packet[1][0].name = 'changed';
  types.packet[1][0].type[1].mappings['0x01'] = 'changed';
  types.packet[1][1].type[1].fields.wide = 'void';
  types.packet = 'void';
  bytes(port.encode({ kind: 'wide', payload: 258, tail: 9 }), '01010209');
  assert.throws(() => encoder('missingNative'), error => error instanceof WireReadError && error.code === 'invalidSchema');
});

test('输入可冻结且允许共享子图，输出快照与后续调用保持隔离', () => {
  const node = ['container', [{ name: 'value', type: 'u8' }]];
  const port = encoder(['container', [{ name: 'left', type: node }, { name: 'right', type: node }]]);
  const shared = { value: 7 };
  const input = Object.freeze({ left: shared, right: shared });
  const first = port.encode(input);
  bytes(first, '0707');
  assert.equal(input.left, input.right);
  shared.value = 8;
  const second = port.encode(input);
  bytes(first, '0707'); bytes(second, '0808');
  first.fill(0); bytes(second, '0808'); bytes(port.encode(input), '0808');
  Object.freeze(shared); bytes(port.encode(input), '0808');
});

test('循环、函数、Symbol及非普通对象拒绝后仍可编码正常输入', () => {
  const port = encoder(['container', [{ name: 'value', type: 'u8' }]]);
  /** @type {any} */ const cycle = { value: 1 }; cycle.next = cycle;
  for (const value of [cycle, { value: 1, extra: () => 0 }, { value: 1, extra: Symbol('x') }, new Date(), Object.create({ value: 1 })]) rejected(() => port.encode(value), 'invalidValue');
  const symbol = Symbol('field'); rejected(() => port.encode({ value: 1, [symbol]: 2 }), 'invalidValue');
  bytes(port.encode({ value: 3 }), '03');
});

test('普通记录与数组的getter均在执行前拒绝，包括未使用的隐藏字段', () => {
  let calls = 0;
  const record = { value: 1 };
  Object.defineProperty(record, 'unused', { get() { calls += 1; return 0; } });
  rejected(() => encoder(['container', [{ name: 'value', type: 'u8' }]]).encode(record), 'invalidValue');
  const array = [1]; Object.defineProperty(array, '0', { get() { calls += 1; return 1; } });
  rejected(() => encoder(['array', { countType: 'varint', type: 'u8' }]).encode(array), 'invalidValue');
  assert.equal(calls, 0);
});

test('稀疏数组、额外字段与自定义数组原型不能通过完整源图检查', () => {
  const port = encoder(['array', { countType: 'varint', type: 'u8' }]);
  const sparse = new Array(2); sparse[0] = 1;
  const extra = [1]; Object.defineProperty(extra, 'extra', { value: 2 });
  const inherited = [1]; Object.setPrototypeOf(inherited, Object.create(Array.prototype));
  for (const value of [sparse, extra, inherited]) rejected(() => port.encode(value), 'invalidValue');
  bytes(port.encode([1, 2]), '020102');
});

test('记录、数组、Buffer及撤销Proxy在任何trap或原型读取前拒绝', () => {
  let calls = 0;
  const handler = { get() { calls += 1; throw new Error('不应调用代理。'); }, getPrototypeOf() { calls += 1; throw new Error('不应读取代理原型。'); }, ownKeys() { calls += 1; throw new Error('不应读取代理字段。'); } };
  const values = [new Proxy({}, handler), new Proxy([], handler), new Proxy(Buffer.from([1]), handler)];
  const revocable = Proxy.revocable({}, handler); revocable.revoke(); values.push(revocable.proxy);
  for (const value of values) rejected(() => encoder('void').encode(value), 'invalidValue');
  assert.equal(calls, 0);
});

test('Buffer覆写length和copy不执行，三种字节字段按真实长度复制', () => {
  let calls = 0;
  const payload = Buffer.from([3, 4]);
  Object.defineProperty(payload, 'length', { get() { calls += 1; throw new Error('不应读取覆写长度。'); } });
  Object.defineProperty(payload, 'copy', { value() { calls += 1; throw new Error('不应调用覆写复制。'); } });
  bytes(encoder('restBuffer').encode(payload), '0304');
  bytes(encoder(['buffer', { countType: 'varint' }]).encode(payload), '020304');
  const fixed = encoder(['container', [{ name: 'count', type: 'u8' }, { name: 'bytes', type: ['buffer', { count: 'count' }] }]]);
  const first = fixed.encode({ count: 2, bytes: payload }); bytes(first, '020304');
  payload[0] = 9; bytes(first, '020304'); bytes(fixed.encode({ count: 2, bytes: payload }), '020904');
  assert.equal(calls, 0);
});

test('mapper与switch拒绝对象选择器而不会执行Buffer的toString', () => {
  let calls = 0;
  const value = Buffer.from([1]); Object.defineProperty(value, 'toString', { value() { calls += 1; return '1'; } });
  const mapper = encoder(['mapper', { type: 'u8', mappings: { 1: 'wide' } }]);
  rejected(() => mapper.encode(value), 'invalidMapping');
  const root = ['container', [
    { name: 'selector', type: ['buffer', { count: 1 }] },
    { name: 'payload', type: ['switch', { compareTo: 'selector', fields: { 1: 'u8' }, default: 'void' }] },
  ]];
  rejected(() => encoder(root).encode({ selector: value, payload: 7 }), 'invalidSelector');
  assert.equal(calls, 0);
});

test('已知数值mapper先归一化名称再选择分支，未知数值保留公开default语义', () => {
  const root = ['container', [
    { name: 'kind', type: ['mapper', { type: 'u8', mappings: { '0x01': 'wide', 2: 'small' } }] },
    { name: 'payload', type: ['switch', { compareTo: 'kind', fields: { wide: 'u16', small: 'u8' }, default: 'void' }] },
  ]];
  const port = encoder(root);
  bytes(port.encode({ kind: 1, payload: 258 }), '010102');
  bytes(port.encode({ kind: 'wide', payload: 258 }), '010102');
  bytes(port.encode({ kind: 2, payload: 9 }), '0209');
  bytes(port.encode({ kind: 3, payload: undefined }), '03');
  rejected(() => port.encode({ kind: 'missing', payload: undefined }), 'invalidMapping');
});

test('关联数组与buffer长度必须匹配已编码计数，负值不转成空集合', () => {
  const arrays = encoder(['container', [{ name: 'count', type: 'i8' }, { name: 'items', type: ['array', { count: 'count', type: 'u8' }] }]]);
  bytes(arrays.encode({ count: 2, items: [7, 8] }), '020708');
  for (const value of [{ count: -1, items: [] }, { count: 1, items: [] }, { count: 0, items: [7] }]) rejected(() => arrays.encode(value), 'countMismatch');
  const buffers = encoder(['container', [{ name: 'count', type: 'u8' }, { name: 'payload', type: ['buffer', { count: 'count' }] }]]);
  rejected(() => buffers.encode({ count: 1, payload: Buffer.from([7, 8]) }), 'countMismatch');
  bytes(buffers.encode({ count: 0, payload: Buffer.alloc(0) }), '00');
});

test('bitflags保留未知位且拒绝显式标记冲突，位字段条件使用实际编码值', () => {
  const flags = encoder(['bitflags', { type: 'u8', flags: ['enabled'] }]);
  bytes(flags.encode({ _value: 0x81, enabled: true }), '81');
  rejected(() => flags.encode({ _value: 0, enabled: true }), 'flagMismatch');
  rejected(() => flags.encode({ enabled: 1 }), 'invalidValue');
  const root = ['container', [
    { name: 'flags', type: ['bitfield', [{ name: 'unused', size: 7, signed: false }, { name: 'enabled', size: 1, signed: false }]] },
    { name: 'payload', type: ['switch', { compareTo: 'flags/enabled', fields: { 1: 'u16' }, default: 'void' }] },
  ]];
  const input = { flags: { unused: 0n, enabled: 1n }, payload: 258 };
  bytes(encoder(root).encode(input), '010102'); assert.equal(input.flags.enabled, 1n);
});

test('匿名Slot的void不消费父record，具名void仍拒绝非空载荷', () => {
  const port = encoder(slotType);
  bytes(port.encode({ itemCount: 0 }), '00');
  bytes(port.encode({ itemCount: 1, itemId: 5, componentCount: 2, components: [7, 8] }), '0105020708');
  rejected(() => port.encode({ itemCount: 1, itemId: 5, componentCount: 2, components: [] }), 'countMismatch');
  rejected(() => encoder('void').encode({ payload: 1 }), 'unexpectedValue');
  bytes(encoder('void').encode({}), '');
});

test('只有container新增scope，array/option/switch/alias保持相对flags路径', () => {
  const types = {
    string: stringType,
    wrapped: ['option', ['switch', { compareTo: '../flags/enabled', fields: { true: ['container', [{ name: 'value', type: 'u8' }]] }, default: 'void' }]],
    row: ['container', [{ name: 'payload', type: 'wrapped' }]],
  };
  const root = ['container', [{ name: 'flags', type: ['bitflags', { type: 'u8', flags: ['enabled'] }] }, { name: 'rows', type: ['array', { countType: 'varint', type: 'row' }] }]];
  const port = encoder(root, types);
  bytes(port.encode({ flags: { enabled: true }, rows: [{ payload: { value: 7 } }, { payload: null }] }), '0102010700');
  bytes(port.encode({ flags: { enabled: false }, rows: [{ payload: null }] }), '000100');
});

test('递归alias可编码超过64层的小包，不依赖JavaScript调用栈或固定对象深度', () => {
  const types = { entry: ['container', [{ name: 'value', type: 'u8' }, { name: 'next', type: ['option', 'entry'] }]] };
  /** @type {any} */ let input = { value: 7, next: undefined };
  const depth = 1024;
  for (let index = 0; index < depth; index += 1) input = { value: 1, next: input };
  const body = encoder('entry', types).encode(input);
  assert.equal(body.length, (depth + 1) * 2);
  assert.deepEqual(body.subarray(0, depth * 2), Buffer.alloc(depth * 2, 1));
  bytes(body.subarray(-2), '0700');
});

test('零字节数组与无进展alias仍消耗步骤和节点预算，失败不污染下一请求', () => {
  const port = encoder(['array', { countType: 'varint', type: 'void' }]);
  const input = Array(32).fill(undefined);
  bytes(port.encode(input), '20');
  rejected(() => port.encode(input, { maxNodes: 16 }), ['invalidCount', 'nodeLimit']);
  rejected(() => port.encode(input, { maxSteps: 64 }), 'stepLimit');
  rejected(() => encoder('void').encode(undefined, { maxNodes: 0 }), 'nodeLimit');
  const loop = encoder('loop', { loop: 'loop' }); rejected(() => loop.encode(undefined, { maxSteps: 32 }), 'stepLimit');
  bytes(port.encode([]), '00');
});

test('holder明确写内联00与引用加一，holderSet空列表header1及标签分支正确', () => {
  const holder = encoder(['registryEntryHolder', { baseName: 'id', otherwise: { name: 'data', type: ['container', [{ name: 'value', type: 'u8' }]] } }]);
  bytes(holder.encode({ id: 0 }), '01'); bytes(holder.encode({ data: { value: 7 } }), '0007');
  rejected(() => holder.encode({ id: 0, data: { value: 7 } }), 'invalidHolder');
  rejected(() => holder.encode({}), 'invalidHolder');
  rejected(() => holder.encode({ id: -1 }), 'invalidInteger');
  const set = encoder(['registryEntryHolderSet', { base: { name: 'name', type: stringType }, otherwise: { name: 'ids', type: 'varint' } }]);
  bytes(set.encode({ ids: [] }), '01'); bytes(set.encode({ ids: [0, 127, 128] }), '04007f8001'); bytes(set.encode({ name: 'tag' }), '0003746167');
  rejected(() => set.encode({ name: 'tag', ids: [] }), 'invalidHolder');
});

test('metadata终止ff后仍按正确偏移写尾字段，终止键及零进展项拒绝', () => {
  const loop = ['entityMetadataLoop', { endVal: 255, type: ['container', [{ name: 'key', type: 'u8' }, { name: 'value', type: 'u8' }]] }];
  const port = encoder(['container', [{ name: 'entityId', type: 'varint' }, { name: 'metadata', type: loop }, { name: 'tail', type: 'u8' }]]);
  bytes(port.encode({ entityId: 0, metadata: [], tail: 127 }), '00ff7f');
  bytes(port.encode({ entityId: 0, metadata: [{ key: 2, value: 3 }, { key: 4, value: 5 }], tail: 127 }), '0002030405ff7f');
  rejected(() => port.encode({ entityId: 0, metadata: [{ key: 255, value: 1 }], tail: 127 }), 'invalidInteger');
  const empty = encoder(['entityMetadataLoop', { endVal: 255, type: ['container', []] }]);
  rejected(() => empty.encode([{ key: 1 }]), 'noProgress');
});

test('equipment只修改自有字节高位，输入slots与既有输出保持独立', () => {
  const loop = ['topBitSetTerminatedArray', { type: ['container', [{ name: 'slot', type: 'i8' }, { name: 'item', type: slotType }]] }];
  const port = encoder(['container', [{ name: 'equipment', type: loop }, { name: 'tail', type: 'u8' }]]);
  const input = { equipment: [{ slot: 0, item: { itemCount: 0 } }, { slot: 5, item: { itemCount: 0 } }], tail: 7 };
  const before = structuredClone(input);
  const first = port.encode(input); bytes(first, '8000050007'); assert.deepEqual(input, before);
  first[0] = 0; bytes(port.encode(input), '8000050007'); assert.deepEqual(input, before);
  rejected(() => port.encode({ equipment: [], tail: 7 }), 'invalidValue');
  rejected(() => port.encode({ equipment: [{ slot: 128, item: { itemCount: 0 } }], tail: 7 }), 'invalidInteger');
});

test('NBT后段失败不返回半包，保留先前输出并可用相同实例恢复', () => {
  const port = encoder(['container', [{ name: 'lead', type: 'u8' }, { name: 'nbt', type: 'anonymousNbt' }, { name: 'tail', type: 'u8' }]]);
  const valid = { lead: 5, nbt: { type: 'int', value: 7 }, tail: 6 };
  const first = port.encode(valid); bytes(first, '05030000000706');
  const invalid = { lead: 5, nbt: { type: 'compound', value: { a: { type: 'byte', value: 1 }, b: { type: 'int', value: 1.5 } } }, tail: 6 };
  const before = structuredClone(invalid);
  rejected(() => port.encode(invalid), 'invalidInteger'); assert.deepEqual(invalid, before); bytes(first, '05030000000706');
  bytes(port.encode(valid), '05030000000706');
  rejected(() => port.encode({ lead: 5, nbt: undefined, tail: 6 }), 'invalidNbtValue');
  bytes(port.encode(valid), '05030000000706');
});

test('dispose幂等且优先拒绝新输入，已交付Buffer与冻结状态快照不漂移', () => {
  const port = encoder('u8'); const before = port.inspect(); const output = port.encode(7);
  assert.ok(Object.isFrozen(before)); assert.deepEqual(before, { disposed: false });
  port.dispose(); port.dispose();
  const after = port.inspect(); assert.ok(Object.isFrozen(after)); assert.deepEqual(after, { disposed: true });
  assert.deepEqual(before, { disposed: false }); bytes(output, '07');
  let calls = 0; const value = {}; Object.defineProperty(value, 'unused', { get() { calls += 1; return 1; } });
  rejected(() => port.encode(value), 'disposed'); assert.equal(calls, 0); bytes(output, '07');
});

test('固定版本字符串只编译VarInt计数，其他长度形式在编码前明确拒绝', () => {
  for (const args of [{ count: 3 }, { count: 'count' }, { countType: 'u8' }, { countType: 'varint', count: 3 }]) {
    assert.throws(() => encoder(['pstring', args]), error => error instanceof WireReadError && error.code === 'invalidSchema');
  }
  bytes(encoder(['pstring', { countType: 'varint' }]).encode('abc'), '03616263');
});