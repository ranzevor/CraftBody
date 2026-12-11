import { PassThrough, Writable } from 'node:stream';
import { normalizeConfigurationContract } from '../../src/bootstrap/configuration.js';
import { startCraftBodyService } from '../../src/bootstrap/service.js';
import { buildWeb } from '../../tools/build-web.mjs';
import { createMonotonicClock } from '../../src/sessions/clock.js';
import { createWebAuthorization } from '../../src/management/webAuthorization.js';
import { createPlayerApplication } from '../../src/application/playerTools.js';
import { startHttpServer } from '../../src/adapters/http/server.js';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let origin = '', report;
/** @returns {Promise<boolean>} */
async function listening() {
  try { const response = await fetch(origin + '/api/session/status', { signal: AbortSignal.timeout(1500) }); await response.arrayBuffer(); return true; }
  catch { return false; }
}
if (process.argv[2] === 'startup') {
  const directory = await mkdtemp(join(tmpdir(), 'craftbody-cleanup-web-'));
  try {
    const built = await buildWeb({ outputDirectory: directory }), abort = new AbortController(), input = new PassThrough(), output = new Writable({ write(_chunk, _encoding, done) { done(); } });
    const configuration = normalizeConfigurationContract({ schemaVersion: 1, bots: [{ name: 'A', username: 'CraftBody_A' }],
      workers: { shutdownTimeoutMs: 1000 },
      authorization: { principals: [{ name: 'local', roles: ['developer'], botNames: ['A'], auth: { mode: 'localToken' } }] },
      web: { enabled: true, port: 0, auth: { mode: 'localToken', localPrincipal: 'local' } }
    }, process.cwd());
    let token = '', cleanup = null;
    try {
      await startCraftBodyService({ configuration, environment: process.env, input, output, webDirectory: built.directory, signal: abort.signal,
        onLocalLogin(login) { origin = login.origin; token = login.token; abort.abort(); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1500); }
      });
    } catch (error) { cleanup = /** @type {import('../../src/bootstrap/service.js').ServiceStartError} */ (error).cleanup; }
    const networkOpen = await listening(); let workerPid = null;
    if (networkOpen) {
      const response = await fetch(origin + '/api/session', { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ mode: 'localToken', token }), signal: AbortSignal.timeout(1500) });
      await response.arrayBuffer(); const cookie = response.headers.get('set-cookie')?.split(';')[0];
      if (cookie) {
        const response = await fetch(origin + '/api/management/bots/A/diagnostics', { headers: { cookie }, signal: AbortSignal.timeout(1500) });
        const observed = await response.json(); workerPid = observed.result?.worker?.pid ?? null;
      }
    }
    report = { mode: 'startup', cleanup, networkOpen, workerPid };
  } finally { await rm(directory, { recursive: true, force: true }); }
} else if (process.argv[2] === 'http') {
  const clock = createMonotonicClock(), configuration = normalizeConfigurationContract({ schemaVersion: 1,
    authorization: { principals: [{ name: 'local', roles: ['manager'], botNames: [], auth: { mode: 'localToken' } }] },
    web: { enabled: true, port: 0, auth: { mode: 'localToken', localPrincipal: 'local' } }
  }, process.cwd());
  const authorization = createWebAuthorization({ principals: configuration.authorization.principals, knownBotNames: [], clock,
    mode: 'localToken', localPrincipal: 'local', sessionTtlMs: 60000, idleTimeoutMs: 60000 });
  const server = await startHttpServer({ web: configuration.web, authorization, clock, closeTimeoutMs: 1000,
    management: { listSpecs: () => [], call: () => ({}), dispose() { throw new Error('synthetic synchronous management close failure'); } },
    createPlayer: names => createPlayerApplication({ bots: [], allowedBotNames: names, defaultBotName: null }) });
  origin = server.origin; let threw = false, result = null;
  try {
    const pending = server.dispose(); let timer;
    try { result = await Promise.race([pending, new Promise(resolve => { timer = setTimeout(() => resolve(null), 2000); })]); }
    finally { clearTimeout(timer); }
  } catch { threw = true; }
  report = { mode: 'http', threw, result, networkOpen: await listening() };
} else throw new Error('测试模式无效。');
process.stdout.write(JSON.stringify(report) + '\n');
// 此独立探针在报告后由父测试结束；异常路径中的监听及私有IPC均属于本探针进程。
process.stdin.resume(); process.stdin.once('end', () => { process.exit(0); });
