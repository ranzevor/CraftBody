import test from 'node:test';
import assert from 'node:assert/strict';
import { httpFixture } from './helpers/httpApplication.js';
import { getPlayerToolSpecs } from '../src/application/playerTools.js';

test('实际HTTP工具目录逐页完整读取、重复读取稳定，游标限定浏览器会话且不执行玩家动作', async t => {
  const f = await httpFixture({ bearer: true }); t.after(f.close);
  const a = await f.login('admin'), b = await f.login('player'), observer = await f.login('observer');
  /** @type {any[]} */ const tools = [];
  /** @type {string|null} */ let firstCursor = null;
  let path = '/api/player/tools', pages = 0;
  for (let i = 0; i < 24; i++) {
    const page = await f.request(path, { headers: a.headers });
    assert.equal(page.status, 200); assert.equal(page.body.ok, true);
    assert.ok(Buffer.byteLength(page.text) <= 32832, '目录页及HTTP对象外壳不得超过固定预算');
    assert.ok(Array.isArray(page.body.tools)); assert.ok(page.body.tools.length > 0);
    assert.deepEqual((await f.request(path, { headers: a.headers })).body, page.body);
    tools.push(...page.body.tools); pages++;
    if (page.body.nextCursor === undefined) break;
    assert.equal(typeof page.body.nextCursor, 'string'); firstCursor ??= page.body.nextCursor;
    path = '/api/player/tools/after/' + encodeURIComponent(page.body.nextCursor);
  }
  assert.equal(getPlayerToolSpecs(),getPlayerToolSpecs());
  assert.ok(Object.isFrozen(getPlayerToolSpecs()));
  assert.deepEqual(tools, getPlayerToolSpecs()); assert.equal(new Set(tools.map(tool => tool.name)).size, 24); assert.ok(pages > 1);
  assert.ok(firstCursor);
  const cursorPath = '/api/player/tools/after/' + firstCursor;
  const foreign = await f.request(cursorPath, { headers: b.headers });
  assert.equal(foreign.status, 400); assert.equal(foreign.body.error.code, 'invalidCursor');
  assert.equal((await f.request(cursorPath, { headers: observer.headers })).status, 403);
  assert.equal((await f.request(cursorPath)).status, 401);
  const unknown = await f.request('/api/player/tools/after/00000000-0000-4000-8000-000000000000', { headers: a.headers });
  assert.equal(unknown.status, 400); assert.equal(unknown.body.error.code, 'invalidCursor');
  assert.equal(f.executions, 0); assert.equal(f.game.bots[0].queue.inspect().retained, 0); assert.equal(f.game.bots[1].queue.inspect().retained, 0);
  assert.deepEqual((await f.request('/api/requests', { headers: a.headers })).body.requests, []);
  await f.request('/api/session/logout', { body: {}, headers: a.headers });
  const fresh = await f.login('admin');
  assert.equal((await f.request(cursorPath, { headers: fresh.headers })).status, 400);
});
