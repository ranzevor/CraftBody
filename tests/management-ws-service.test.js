import test from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { normalizeConfigurationContract } from '../src/bootstrap/configuration.js';
import { startCraftBodyService } from '../src/bootstrap/service.js';
import { buildWeb } from '../tools/build-web.mjs';
import { connect } from './helpers/webSocket.js';
import { temporaryDirectory } from './helpers/temporaryDirectory.js';

test('标准service真实父子进程WS入口：同一HTTP身份/角色、重连、跨主体拒绝和关闭归零', { timeout: 20000 }, async t => {
  const webDirectory = process.env.CRAFTBODY_TEST_WEB_DIRECTORY ?? (await buildWeb({ outputDirectory: await temporaryDirectory(t, 'craftbody-ws-web-') })).directory;
  const configuration = normalizeConfigurationContract({ schemaVersion: 1,
    bots: [{ name: 'A', username: 'WebEventA' }, { name: 'B', username: 'WebEventB' }],
    authorization: { principals: [
      { name: 'a', roles: ['player'], botNames: ['A'], auth: { mode: 'bearer', secretRef: 'env:WS_A' } },
      { name: 'b', roles: ['player'], botNames: ['B'], auth: { mode: 'bearer', secretRef: 'env:WS_B' } }
    ] }, web: { enabled: true, port: 0, auth: { mode: 'bearer', localPrincipal: null } }
  }, process.cwd());
  const input = new PassThrough(), output = new PassThrough(); output.resume();
  const service = await startCraftBodyService({ configuration, environment: { WS_A: 'a'.repeat(32), WS_B: 'b'.repeat(32) }, input, output, webDirectory });
  t.after(async () => { await service.dispose(); input.destroy(); output.destroy(); }); assert.ok(service.webOrigin);
  const origin = service.webOrigin, f = /** @type {any} */ ({ server: { origin } });
  /** @param {string} name */
  async function login(name) {
    const response = await fetch(origin + '/api/session', { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ mode: 'bearer', token: name.repeat(32) }) });
    const body = await response.json(); assert.equal(response.status, 200); const cookie = response.headers.get('set-cookie')?.split(';')[0]; assert.ok(cookie);
    return { cookie, csrf: body.session.csrfToken };
  }
  const a = await login('a'), b = await login('b');
  const rolesResponse = await fetch(origin + '/api/player/roles', { headers: { cookie: a.cookie } }); const roles = (await rolesResponse.json()).result.data.roles;
  const first = connect(f, a); t.after(() => first.ws.terminate()); await first.opened; first.subscribe(); const initial = await first.next();
  assert.equal(initial.type, 'snapshot'); assert.deepEqual(initial.snapshot.roles, roles); assert.equal(initial.snapshot.roles[0].ready, false);
  first.ws.close(); await first.closed;
  const resumed = connect(f, a); t.after(() => resumed.ws.terminate()); await resumed.opened; resumed.subscribe({ cursor: initial.cursor }); assert.equal((await resumed.next()).type, 'resumed');
  const foreign = connect(f, b); t.after(() => foreign.ws.terminate()); await foreign.opened; foreign.subscribe({ botName: 'B', cursor: initial.cursor }); const recovered = await foreign.next();
  assert.equal(recovered.type, 'recovery'); assert.equal(recovered.reason, 'streamChanged'); assert.deepEqual(recovered.snapshot.roles.map((/** @type {any} */ role) => role.name), ['B']); await foreign.closed;
  const logout = await fetch(origin + '/api/session/logout', { method: 'POST', headers: { origin, cookie: a.cookie, 'x-craftbody-csrf': a.csrf, 'content-type': 'application/json' }, body: '{}' }); await logout.json(); assert.equal(logout.status, 200);
  assert.equal((/** @type {any} */ (await resumed.closed)).code, 1006);
  const current = connect(f, b); t.after(() => current.ws.terminate()); await current.opened; current.subscribe({ botName: 'B' }); await current.next();
  for (const worker of service.bots) { const state = await worker.invoke('bot.inspect', {}); assert.equal(state.connections, 0); assert.equal(state.session.state, 'idle'); assert.notEqual(state.runtime.pid, process.pid); }
  const result = await service.dispose(); await current.closed;
  assert.equal(result.status, 'closed'); assert.equal(result.pendingResources, 0); assert.equal(result.issues, 0);
  for (const worker of service.bots) { assert.equal(worker.inspect().exited, true); assert.equal(worker.inspect().pendingRequests, 0); assert.equal(worker.inspect().pendingTimers, 0); }
  assert.equal(service.inspect().web?.events?.connections, 0); assert.equal(service.inspect().web?.events?.tasks, 0);
  t.diagnostic(JSON.stringify({ beforeClose: '2 actual workers idle, connections=0, ready=false', closed: result }));
});
