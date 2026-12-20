import test from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough, Writable } from 'node:stream';
import { createPlayerApplication } from '../src/application/playerTools.js';
import { createMcpStdioServer } from '../src/adapters/mcp/stdio.js';
import { createMonotonicClock } from '../src/sessions/clock.js';

/** @param {()=>boolean} predicate */
async function until(predicate) {
  const deadline = Date.now() + 5000;
  while (!predicate()) { if (Date.now() >= deadline) throw new Error('实际MCP规则查询未回复。'); await new Promise(resolve => setTimeout(resolve, 2)); }
}
/** @param {import('node:test').TestContext} t */
async function fixture(t) {
  const clock = createMonotonicClock(), application = createPlayerApplication({ bots: [], allowedBotNames: [], defaultBotName: null });
  const input = new PassThrough();
  /** @type {any[]} */ const messages = [];
  const output = new Writable({ write(bytes, encoding, done) { messages.push(JSON.parse(bytes.toString('utf8'))); done(); } });
  const server = createMcpStdioServer({ application, input, output, clock, requestTimeoutMs: 5000, onClose: async () => { await application.dispose(); } });
  t.after(async () => { await server.dispose(); await application.dispose(); clock.dispose(); input.destroy(); output.destroy(); });
  const send = (/** @type {unknown} */ value) => input.write(JSON.stringify(value) + '\n');
  send({ jsonrpc: '2.0', id: 'init', method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'item-rule-client', version: '1' } } });
  await until(() => messages.some(row => row.id === 'init')); send({ jsonrpc: '2.0', method: 'notifications/initialized' });
  return { application,
    async catalog() {
      /** @type {any[]} */ const tools = []; let cursor;
      for (let index = 0; index < 24; index++) {
        const id = 'rules-catalog-' + index;
        send({ jsonrpc: '2.0', id, method: 'tools/list', params: cursor === undefined ? {} : { cursor } });
        await until(() => messages.some(row => row.id === id)); const response = messages.find(row => row.id === id);
        assert.equal(response.error, undefined); tools.push(...response.result.tools); cursor = response.result.nextCursor;
        if (cursor === undefined) return tools;
      }
      throw new Error('规则目录分页未结束。');
    },
    async query(/** @type {string} */ id, /** @type {Record<string,unknown>} */ args) {
      send({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'query_rules', arguments: args } });
      await until(() => messages.some(row => row.id === id)); return messages.find(row => row.id === id);
    }
  };
}

test('实际MCP query_rules/items在未连接游戏时查询固定注册物品事实', async t => {
  const f = await fixture(t), response = await f.query('items', { intent: 'items', query: 'crossbow', limit: 10 });
  assert.equal(response.result.isError, false, response.result.structuredContent?.error?.code);
  const data = response.result.structuredContent.data;
  assert.equal(data.scope, 'builtin_defaults'); assert.equal(data.gameVersion, '1.21.1'); assert.equal(data.serverOverrides, 'unobserved');
  assert.equal(data.total, 1333); assert.equal(data.matched, 1); assert.equal(data.items.length, 1); assert.equal(data.nextCursor, null);
  assert.deepEqual(data.items[0], { id: 'minecraft:crossbow', names: { en_us: 'Crossbow', zh_cn: '弩' }, defaultMaxStackSize: 1, defaultMaxDamage: 465, defaultRarity: 'common',
    componentTypes: ['minecraft:attribute_modifiers', 'minecraft:charged_projectiles', 'minecraft:damage', 'minecraft:enchantments', 'minecraft:lore', 'minecraft:max_damage', 'minecraft:max_stack_size', 'minecraft:rarity', 'minecraft:repair_cost'] });
});

test('实际MCP query_rules/item返回官方原型组件，缺失服务端覆盖不伪造已观察', async t => {
  const f = await fixture(t), response = await f.query('item', { intent: 'item', item: 'diamond_sword' });
  assert.equal(response.result.isError, false);
  const data = response.result.structuredContent.data;
  assert.equal(data.status, 'known'); assert.equal(data.scope, 'builtin_defaults'); assert.equal(data.serverOverrides, 'unobserved');
  assert.equal(data.item.id, 'minecraft:diamond_sword'); assert.equal(data.item.defaultMaxStackSize, 1); assert.equal(data.item.craftingRemainder, null);
  assert.equal(data.item.defaultComponents['minecraft:max_damage'], 1561);
  assert.equal(data.item.defaultComponents['minecraft:tool'].rules[0].blocks, 'minecraft:cobweb');
  assert.equal(data.item.defaultComponents['minecraft:tool'].rules[1].blocks, '#minecraft:sword_efficient');
});

/** @param {ReturnType<typeof createPlayerApplication>} application @param {Record<string,unknown>} args */
async function readRules(application, args) {
  const result = await application.call('query_rules', args, { requestKey: 'rules-' + ++requestId, signal: new AbortController().signal });
  assert.equal(result.kind, 'result'); return /** @type {any} */ (result).data;
}
let requestId = 0;
test('物品短名增加默认命名空间后仍能按原请求返回未找到',async t=>{
  const f=await fixture(t);
  let index=0;
  for(const item of ['a'.repeat(190),'b'.repeat(191),'c'.repeat(200),':'+'d'.repeat(199),'x:'+'e'.repeat(198)]){
    const response=await f.query('long-'+index++,{intent:'item',item});
    assert.equal(response.result.isError,false,item.length.toString());
    const {status,requested,item:value}=response.result.structuredContent.data;
    assert.equal(status,'not_found');assert.equal(value,null);
    assert.equal(requested,item.indexOf(':')>0?item:'minecraft:'+item.replace(/^:/,''));
  }
  const tooLong=await f.query('too-long',{intent:'item',item:'a'.repeat(201)});
  assert.equal(tooLong.error.code,-32602);assert.equal(Object.hasOwn(tooLong,'result'),false);
});

test('1333个官方原型逐个通过玩家结果契约，含30种默认组件和配方剩余物', async t => {
  const { readFile } = await import('node:fs/promises');
  const official = JSON.parse(await readFile(new URL('../var/item-rules/1.21.1/item-defaults-java-1.21.1.json', import.meta.url), 'utf8'));
  assert.deepEqual(official.errors, []); assert.equal(official.items.length, 1333);
  const application = createPlayerApplication({ bots: [], allowedBotNames: [], defaultBotName: null }); t.after(application.dispose);
  const labels = JSON.parse(await readFile(new URL('../var/item-rules/1.21.1/item-names-1.21.1.json', import.meta.url), 'utf8'));
  const types = new Set();
  for (const row of official.items) {
    const data = await readRules(application, { intent: 'item', item: row.id });
    assert.deepEqual(data.item, { id: row.id, names: labels.items[row.networkId].names, defaultMaxStackSize: row.maxStackSize, craftingRemainder: row.craftingRemainder, defaultComponents: row.components }, row.id);
    assert.equal(data.scope, 'builtin_defaults'); assert.equal(data.serverOverrides, 'unobserved');
    assert.ok(Object.isFrozen(data.item.defaultComponents));
    Object.keys(row.components).forEach(type => types.add(type));
  }
  assert.equal(types.size, 30);
  assert.equal((await readRules(application, { intent: 'item', item: 'milk_bucket' })).item.craftingRemainder, 'minecraft:bucket');
});
test('真实应用分页遍历完整目录，重复页稳定且不泄露其他应用游标', async t => {
  const a = createPlayerApplication({ bots: [], allowedBotNames: [], defaultBotName: null });
  const b = createPlayerApplication({ bots: [], allowedBotNames: [], defaultBotName: null }); t.after(async () => { await a.dispose(); await b.dispose(); });
  let page = await readRules(a, { intent: 'items', limit: 100 });
  assert.equal(page.total, 1333); assert.equal(page.items.length, 100);
  const first = page.nextCursor; assert.ok(first);
  await assert.rejects(readRules(b, { intent: 'items', cursor: first }), error => /** @type {any} */ (error).code === 'cursorExpired');
  await assert.rejects(readRules(a, { intent: 'items', cursor: first, limit: 99 }), error => /** @type {any} */ (error).code === 'invalidParameters');
  const ids = page.items.map((/** @type {any} */ item) => item.id);
  while (page.nextCursor !== null) {
    const next = await readRules(a, { intent: 'items', cursor: page.nextCursor });
    assert.deepEqual(await readRules(a, { intent: 'items', cursor: page.nextCursor }), next);
    assert.equal(next.matched, 1333); ids.push(...next.items.map((/** @type {any} */ item) => item.id)); page = next;
  }
  assert.equal(ids.length, 1333); assert.equal(new Set(ids).size, 1333); assert.equal(page.complete, true); assert.equal(page.items.length, 33);
  assert.equal((await readRules(a, { intent: 'items', query: 'no_such_vanilla_item' })).matched, 0);
});
test('查询拒绝非法过滤、外来角色与过期游标，关闭后不继续读取', async () => {
  const app = createPlayerApplication({ bots: [], allowedBotNames: [], defaultBotName: null });
  try {
    for (const args of [{ intent: 'items', limit: 0 }, { intent: 'items', limit: 101 }, { intent: 'items', query: 'a'.repeat(101) },
      { intent: 'items', query: 'a'.repeat(101) }, { intent: 'items', cursor: '' }, { intent: 'item', item: 'bad:id:twice' },
      { intent: 'item', item: '' }, { intent: 'item', item: 'stone', components: {} }]) {
      await assert.rejects(readRules(app, args), error => /** @type {any} */ (error).code === 'invalidParameters');
    }
    await assert.rejects(readRules(app, { intent: 'item', item: 'stone', roleRef: 'foreign-role' }), error => /** @type {any} */ (error).code === 'roleRequired');
    const missing = await readRules(app, { intent: 'item', item: 'custom:unseen_item' }); assert.equal(missing.status, 'not_found'); assert.equal(missing.item, null);
    const first = (await readRules(app, { intent: 'items', limit: 1 })).nextCursor;
    for (let index = 0; index < 128; index++) await readRules(app, { intent: 'items', limit: 1 });
    await assert.rejects(readRules(app, { intent: 'items', cursor: first }), error => /** @type {any} */ (error).code === 'cursorExpired');
  } finally { const closing = app.dispose(); assert.equal(app.dispose(), closing); assert.equal((await closing).status, 'closed'); }
  await assert.rejects(readRules(app, { intent: 'items' }), error => /** @type {any} */ (error).code === 'invalidRequest');
});
test('实际MCP错误与缺失物品保持公开契约，读取错误不伪装未知写入', async t => {
  const f = await fixture(t), bad = await f.query('bad-query', { intent: 'items', query: 'a'.repeat(101) });
  assert.equal(bad.error.code, -32602); assert.equal(Object.hasOwn(bad, 'result'), false);
  const missing = await f.query('missing', { intent: 'item', item: 'example:absent' });
  assert.equal(missing.result.isError, false); assert.equal(missing.result.structuredContent.data.status, 'not_found');
});

test('真实MCP名称搜索区分精确、建议、未找到及裁剪，保留官方中文和英文标签', async t => {
  const f = await fixture(t); let id = 0;
  for (const query of ['钻石剑', 'Diamond Sword', 'DIAMOND_SWORD', 'minecraft:diamond_sword', 'Ｄｉａｍｏｎｄ　Ｓｗｏｒｄ']) {
    const response = await f.query('name-' + id++, { intent: 'items', query });
    assert.equal(response.error, undefined); assert.equal(response.result.isError, false);
    const data = response.result.structuredContent.data;
    assert.equal(data.match, 'exact'); assert.equal(data.matched, 1); assert.equal(data.truncated, false);
    assert.equal(data.items[0].id, 'minecraft:diamond_sword'); assert.deepEqual(data.items[0].names, { en_us: 'Diamond Sword', zh_cn: '钻石剑' });
  }
  const suggested = (await f.query('suggest', { intent: 'items', query: 'dimond sword' })).result.structuredContent.data;
  assert.equal(suggested.match, 'suggestions'); assert.equal(suggested.items[0].id, 'minecraft:diamond_sword');
  const missing = (await f.query('none', { intent: 'items', query: 'zzzzzz_no_such_item_zzzzzz' })).result.structuredContent.data;
  assert.equal(missing.match, 'not_found'); assert.equal(missing.matched, 0); assert.deepEqual(missing.items, []); assert.equal(missing.truncated, false);
  const first = (await f.query('clip', { intent: 'items', query: '剑', limit: 2 })).result.structuredContent.data;
  assert.equal(first.match, 'suggestions'); assert.ok(first.matched > 2); assert.equal(first.items.length, 2); assert.equal(first.truncated, true); assert.equal(first.complete, false);
  const second = (await f.query('clip-next', { intent: 'items', cursor: first.nextCursor })).result.structuredContent.data;
  assert.equal(second.query, '剑'); assert.equal(second.match, 'suggestions'); assert.equal(second.matched, first.matched); assert.notDeepEqual(first.items, second.items);
});
test('实际tools/list的查询Schema与真实入口接受同一Unicode长度和资源位置格式', async t => {
  const { Ajv2020 } = await import('ajv/dist/2020.js');
  const f = await fixture(t), tool = (await f.catalog()).find(row => row.name === 'query_rules'); assert.ok(tool);
  const validate = new Ajv2020({ strict: true }).compile(tool.inputSchema); let id = 0;
  for (const args of [{ intent: 'items', query: '钻石剑' }, { intent: 'items', query: 'Diamond Sword' }, { intent: 'items', query: 'UPPER' },
    { intent: 'items', query: '🚀'.repeat(100) }, { intent: 'items', query: '' }, { intent: 'item', item: ':stone' }, { intent: 'item', item: 'minecraft:' }]) {
    assert.equal(validate(args), true, JSON.stringify(validate.errors));
    const response = await f.query('schema-good-' + id++, args); assert.equal(response.error, undefined); assert.equal(response.result.isError, false);
  }
  for (const args of [{ intent: 'items', query: '🚀'.repeat(101) }, { intent: 'items', limit: 101 }, { intent: 'item', item: 'bad:id:twice' },
    { intent: 'item', item: 'Diamond Sword' }, { intent: 'items', permission: 'all' }]) {
    assert.equal(validate(args), false); const response = await f.query('schema-bad-' + id++, args); assert.equal(response.error.code, -32602);
  }
  const unknownCursor = { intent: 'items', cursor: 'unknown-opaque-reference' };
  assert.equal(validate(unknownCursor), true);
  const response = await f.query('unknown-cursor', unknownCursor);
  assert.equal(response.error, undefined); assert.equal(response.result.structuredContent.error.code, 'CURSOR_EXPIRED');
});
test('独立客户端用实际发布输出Schema拒绝矛盾的裁剪和匹配结论', async t => {
  const { Ajv2020 } = await import('ajv/dist/2020.js');
  const f = await fixture(t), tool = (await f.catalog()).find(row => row.name === 'query_rules'); assert.ok(tool);
  const validate = new Ajv2020({ strict: true }).compile(tool.outputSchema);
  const value = (await f.query('negative-base', { intent: 'items', query: '剑', limit: 1 })).result.structuredContent;
  assert.equal(validate(value), true);
  const flags = structuredClone(value); flags.data.truncated = false; assert.equal(validate(flags), false);
  const complete = structuredClone(value); complete.data.complete = true; assert.equal(validate(complete), false);
  const found = structuredClone(value); found.data.match = 'not_found'; assert.equal(validate(found), false);
});
