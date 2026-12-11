import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeConfigurationContract, createWorkerConfigurationContract } from '../src/bootstrap/configuration.js';
import { createRuntimeBot } from '../src/bootstrap/runtimeBot.js';
import { projectManagementConfiguration } from '../src/management/application.js';

/** @returns {any} */
function localConfiguration() {
  return { schemaVersion: 1, bots: [{ name: 'A', username: 'CraftBody_A' }],
    web: { enabled: true, auth: { localPrincipal: 'local' } },
    authorization: { principals: [{ name: 'local', auth: { mode: 'localToken' }, roles: ['manager'], botNames: ['A'] }] } };
}

test('Viewer省略或显式禁用时保持关闭，Web与资源预算不被改写', () => {
  for (const viewer of [undefined, { enabled: false, maxClientsPerBot: 3, maxBufferedBytes: 65536 }]) {
    const raw = localConfiguration();
    if (viewer) raw.viewer = viewer;
    const config = normalizeConfigurationContract(raw, process.cwd());
    assert.equal(config.viewer.enabled, false);
    assert.equal(config.web.enabled, true);
    const worker = createWorkerConfigurationContract(config, 'A');
    assert.deepEqual(worker.viewer, config.viewer);
    const management = projectManagementConfiguration(config);
    assert.equal(management.web.viewerEnabled, false);
    assert.equal(management.viewer.enabled, false);
    if (viewer) assert.equal(worker.viewer.maxClientsPerBot, 3);
  }
});

test('Viewer显式启用时保留预算，素材路径归一且只交给主进程', () => {
  for (const webEnabled of [false, true]) {
    const raw = localConfiguration(); raw.web.enabled = webEnabled; raw.viewer = { enabled: true, resourceRoot: 'resources/viewer' };
    const config = normalizeConfigurationContract(raw, process.cwd());
    const worker = createWorkerConfigurationContract(config, 'A');
    assert.equal(worker.viewer.enabled, webEnabled);
    assert.equal(worker.viewer.resourceRoot, null);
    assert.ok(config.viewer.resourceRoot.endsWith('viewer'));
    assert.equal(projectManagementConfiguration(config).web.viewerEnabled, webEnabled);
  }
});

test('实际Bot接受已归一观看投影，关闭挂起观看仍能完成收尾', async () => {
  const raw = localConfiguration(); raw.viewer = { enabled: true };
  const config = normalizeConfigurationContract(raw, process.cwd());
  const projection = createWorkerConfigurationContract(config, 'A');
  const bot = createRuntimeBot({ configuration: projection });
  const stream = bot.viewer.open('a'.repeat(64));
  const waiting = stream.next();
  assert.equal((await bot.dispose()).status, 'closed');
  assert.equal((await waiting).done, true);
});
