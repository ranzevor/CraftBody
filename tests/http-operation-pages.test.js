import test from 'node:test';
import assert from 'node:assert/strict';
import { httpFixture, until } from './helpers/httpApplication.js';
test('真实HTTP续页只读且隔离主体；队列释放后旧游标及操作明确过期', async t => {
  const f = await httpFixture({ bearer: true, configuredAuthorization: true }); t.after(f.close);
  const login = await f.login(), headers = login.headers;
  for (let i = 0; i < 3; i++) {
    const accepted = await f.request('/api/player/call', { headers, body: {
      requestId: 'http-wait-' + i, name: 'wait_for', arguments: { intent: 'duration', durationMs: 1 }
    } });
    assert.equal(accepted.status, 200);
    await until(() => f.game.bots[0].queue.inspect().active?.status === 'running');
    f.clock.advanceTo(i + 1); await until(() => f.game.bots[0].queue.inspect().active === null);
  }
  const first = await f.request('/api/player/call', { headers, body: {
    requestId: 'http-list', name: 'inspect_operations', arguments: { intent: 'list', limit: 1 }
  } });
  assert.equal(first.status, 200); assert.equal(first.body.result.data.operations.length, 1);
  const roles = await f.request('/api/player/roles', { headers }), roleRef = roles.body.result.data.roles[0].roleRef;
  const path = '/api/player/roles/' + encodeURIComponent(roleRef) + '/operations/' + encodeURIComponent(first.body.result.data.nextCursor);
  const journalBefore = await f.request('/api/requests', { headers });
  const page = await f.request(path, { headers }), repeated = await f.request(path, { headers });
  assert.equal(page.status, 200); assert.equal(page.body.result.data.operations.length, 1); assert.deepEqual(repeated.body, page.body);
  const journalAfter = await f.request('/api/requests', { headers }); assert.deepEqual(journalAfter.body, journalBefore.body);
  const player = await f.login('player'), otherRoles = await f.request('/api/player/roles', { headers: player.headers });
  const foreign = await f.request('/api/player/roles/' + encodeURIComponent(otherRoles.body.result.data.roles[0].roleRef) +
    '/operations/' + encodeURIComponent(first.body.result.data.nextCursor), { headers: player.headers });
  assert.equal(foreign.status, 422); assert.equal(foreign.body.result.error.code, 'INVALID_CURSOR');
  assert.equal(f.game.bots[0].queue.acknowledge(f.game.bots[0].queue.list()[2].requestRef), true);
  const expired = await f.request(path, { headers });
  assert.equal(expired.status, 422); assert.equal(expired.body.result.error.code, 'CURSOR_EXPIRED');
  const operation = await f.request('/api/player/roles/' + encodeURIComponent(roleRef) + '/operation/' +
    encodeURIComponent(first.body.result.data.operations[0].ref), { headers });
  assert.equal(operation.status, 422); assert.equal(operation.body.result.error.code, 'OPERATION_EXPIRED');
});
