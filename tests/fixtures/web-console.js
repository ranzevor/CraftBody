import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { buildWeb } from '../../tools/build-web.mjs';
import { loadWebAssets } from '../../src/adapters/http/webAssets.js';
import { createMonotonicClock } from '../../src/sessions/clock.js';
import { httpFixture } from '../helpers/httpApplication.js';
const directory = await mkdtemp(join(tmpdir(), 'craftbody-browser-'));
const clock = createMonotonicClock();
/** @type {Awaited<ReturnType<typeof buildWeb>>} */ let built;
/** @type {Awaited<ReturnType<typeof httpFixture>>} */ let fixture;
try {
  built = await buildWeb({ outputDirectory: directory });
  const loaded = await loadWebAssets(built.directory, built.sourceSha256);
  fixture = await httpFixture({ bearer: true, clock, maxRetained: 128, maxTimeoutMs: 30000, observeHealth: false, assets: loaded.assets, sessionTtlMs: 900000, idleTimeoutMs: 300000 });
} catch (error) {
  clock.dispose();
  await rm(directory, { recursive: true, force: true });
  throw error;
}
const description = { schemaVersion: 1, kind: 'offlineBrowserFixture', startedUtc: new Date().toISOString(), pid: process.pid,
  node: process.version, origin: fixture.server.origin, sourceSha256: built.sourceSha256, manifestSha256: built.manifestSha256,
  gameConnection: false, operationRetention: 128, operationTimeoutMs: 30000, healthInputObserved: false, gameReadyIsSyntheticFixturePremise: true, realHttp: true, realApplication: true };
process.stdout.write(JSON.stringify({ ...description, directory }) + '\n');
/** @type {Promise<void>|null} */ let closing = null;
function close() {
  if (closing) return closing;
  closing = (async () => {
    try {
      const server = await fixture.close();
      process.stdout.write(JSON.stringify({ event: 'closed', server }) + '\n');
    } finally {
      clock.dispose();
      await rm(directory, { recursive: true, force: true });
      process.stdin.pause();
    }
  })();
  void closing.catch(() => { process.exitCode = 1; process.stdin.pause(); }); return closing;
}
process.once('SIGINT', close); process.once('SIGTERM', close);
process.stdin.setEncoding('utf8'); process.stdin.on('data', text => { if (text.toString().trim() === 'stop') void close(); }); process.stdin.once('end', () => { void close(); });
process.stdin.resume();
