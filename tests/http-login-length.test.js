import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeConfigurationContract } from '../src/bootstrap/configuration.js';
import { createConfiguredWebAuthorization, SecretResolutionError } from '../src/bootstrap/secrets.js';
import { FakeClock } from './helpers/fakeClock.js';
import { httpFixture } from './helpers/httpApplication.js';
for (const [label, token] of [
  ['plain ASCII', 'a'.repeat(4096)],
  ['escaped backslash', '\\'.repeat(4096)],
  ['escaped null', '\0'.repeat(4096)],
  ['four-byte UTF8', '😀'.repeat(1024)]
]) test('4096字节配置环境凭据经真实HTTP登录：' + label, async t => {
  const f = await httpFixture({ bearer: true, configuredAuthorization: true,
    secrets: { admin: token, observer: 'observer-'.repeat(4), player: 'player-'.repeat(6) } });
  t.after(f.close);
  assert.equal(Buffer.byteLength(token, 'utf8'), 4096);
  t.diagnostic(JSON.stringify({ materialBytes: 4096, frameBytes: Buffer.byteLength(JSON.stringify({ mode: 'bearer', token }), 'utf8') }));
  const login = await f.login();
  assert.equal(login.response.status, 200); assert.equal(login.response.body.session.principal, 'admin');
  assert.equal((await f.request('/api/session', { headers: login.headers })).status, 200);
});

test('配置登录预算不足先拒绝装配；4097字节仍按凭据长度拒绝', async () => {
  /** @param {number} maxBodyBytes */
  const configuration = maxBodyBytes => normalizeConfigurationContract({ schemaVersion: 1, bots: [],
    authorization: { principals: [{ name: 'probe', roles: ['manager'], botNames: [], auth: { mode: 'bearer', secretRef: 'env:SECRET' } }] },
    web: { enabled: true, maxBodyBytes, auth: { mode: 'bearer', localPrincipal: null, sessionTtlMs: 60000, idleTimeoutMs: 60000 } }
  }, process.cwd());
  const clock = new FakeClock();
  await assert.rejects(createConfiguredWebAuthorization({ configuration: configuration(1024), environment: { SECRET: 'a'.repeat(4096) }, clock }),
    error => error instanceof SecretResolutionError && error.code === 'loginCapacity');
  await assert.rejects(createConfiguredWebAuthorization({ configuration: configuration(32768), environment: { SECRET: 'a'.repeat(4097) }, clock }),
    error => error instanceof SecretResolutionError && error.code === 'invalidSize');
  assert.equal(clock.pendingCount, 0);
});

for (const [label, token] of [['BOM', '\ufeff' + 'a'.repeat(4093)], ['plain', 'a'.repeat(4096)]]) {
  test('登录容量保留原材料' + label + '；精确帧长度可登录，少一字节先拒绝装配', async t => {
    const bytes = Buffer.byteLength(JSON.stringify({ mode: 'bearer', token }), 'utf8');
    const configuration = normalizeConfigurationContract({ schemaVersion: 1, bots: [],
      authorization: { principals: [{ name: 'probe', roles: ['manager'], botNames: [], auth: { mode: 'bearer', secretRef: 'env:SECRET' } }] },
      web: { enabled: true, maxBodyBytes: bytes - 1, auth: { mode: 'bearer', localPrincipal: null, sessionTtlMs: 60000, idleTimeoutMs: 60000 } }
    }, process.cwd());
    await assert.rejects(createConfiguredWebAuthorization({ configuration, environment: { SECRET: token }, clock: new FakeClock() }),
      error => error instanceof SecretResolutionError && error.code === 'loginCapacity');
    const f = await httpFixture({ bearer: true, configuredAuthorization: true, maxBodyBytes: bytes,
      secrets: { admin: token, observer: 'observer-'.repeat(4), player: 'player-'.repeat(6) } });
    t.after(f.close);
    assert.equal((await f.login()).response.status, 200);
  });
}
