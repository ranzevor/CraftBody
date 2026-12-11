import test from 'node:test';
import assert from 'node:assert/strict';
import { isAbsolute, resolve } from 'node:path';
import { normalizeConfigurationContract, createWorkerConfigurationContract } from '../tools/lib/configuration-checks.mjs';

const baseDirectory = process.cwd();
/** @returns {any} */
function localConfig() {
  return { schemaVersion: 1, bots: [{ name: '探险角色', username: 'Explorer' }], mcp: { allowedBotNames: ['探险角色'], defaultBotName: '探险角色' }, web: { enabled: true, auth: { localPrincipal: '本机管理' } }, authorization: { principals: [{ name: '本机管理', auth: { mode: 'localToken' }, roles: ['manager'], botNames: ['探险角色'] }] } };
}
/** @returns {any} */
function remoteConfig() {
  const value = localConfig();
  value.web = { enabled: true, host: '0.0.0.0', allowedOrigins: ['https://craftbody.example'], auth: { mode: 'bearer' }, proxy: { publicOrigin: 'https://craftbody.example', trustedAddresses: ['127.0.0.1/32', '::1/128'] } };
  value.authorization.principals = [{ name: '远程查看', auth: { mode: 'bearer', secretRef: 'env:CRAFTBODY_VIEWER_TOKEN' }, roles: ['viewer'], botNames: ['探险角色'] }];
  return value;
}

test('配置按声明补默认值且不修改原输入；保留空授权、禁用服务及控制期限', () => {
  const raw = { schemaVersion: 1 };
  const config = normalizeConfigurationContract(raw, baseDirectory);
  assert.deepEqual(raw, { schemaVersion: 1 });
  assert.deepEqual(config.bots, []);
  assert.deepEqual(config.mcp.allowedBotNames, []);
  assert.equal(config.mcp.defaultBotName, null);
  assert.equal(config.web.enabled, false);
  assert.equal(config.test.mode, 'disabled');
  assert.equal(config.control.maxInputDurationMs, 250);
  assert.equal(config.storage.dataRoot, resolve(baseDirectory, 'var'));
  assert.ok(Object.isFrozen(config.web.auth));
  assert.throws(() => { config.control.maxInputDurationMs = 1001; }, TypeError);
});

test('配置拒绝类型转换、未知字段、身份重复、越界引用及无效期限', () => {
  for (const change of [
    /** @param {any} value */ (value) => { value.minecraft = { port: '25565' }; },
    /** @param {any} value */ (value) => { value.minecraft = { gameVersion: '1.21.2' }; },
    /** @param {any} value */ (value) => { value.minecraft = { password: 'not-a-secret' }; },
    /** @param {any} value */ (value) => { value.scheduler = { defaultTimeoutMs: 1000 }; value.control = { maxInputDurationMs: 1001 }; },
    /** @param {any} value */ (value) => { value.scheduler = { maxActive: 2 }; },
    /** @param {any} value */ (value) => { value.unknownSection = {}; },
    /** @param {any} value */ (value) => { value.bots.push({ name: '另一个角色', username: 'explorer' }); },
    /** @param {any} value */ (value) => { value.bots.push({ name: '探险角色', username: 'Another' }); },
    /** @param {any} value */ (value) => { value.mcp.defaultBotName = '未授权角色'; },
    /** @param {any} value */ (value) => { value.authorization.principals[0].botNames = ['*']; },
    /** @param {any} value */ (value) => { value.authorization.principals[0].roles = ['admin']; },
    /** @param {any} value */ (value) => { value.web.auth.idleTimeoutMs = 86400000; },
    /** @param {any} value */ (value) => { value.storage = { retentionDays: 1, maxQueryDays: 7 }; },
    /** @param {any} value */ (value) => { value.test = { mode: 'dedicated' }; },
  ]) {
    const value = localConfig();
    change(value);
    assert.throws(() => normalizeConfigurationContract(value, baseDirectory));
  }
  for (const host of ['-invalid', 'bad..name', 'bad_host', '127.0.0.999']) {
    assert.throws(() => normalizeConfigurationContract({ schemaVersion: 1, minecraft: { host } }, baseDirectory), /(?:主机|minecraft.*host)/);
  }
});

test('控制期限可配置并受默认动作期限约束，worker 保留相同预算', () => {
  const raw = localConfig();
  raw.scheduler = { defaultTimeoutMs: 5000 };
  raw.control = { maxInputDurationMs: 2000 };
  const config = normalizeConfigurationContract(raw, baseDirectory);
  assert.equal(config.control.maxInputDurationMs, 2000);
  assert.equal(createWorkerConfigurationContract(config, '探险角色').control.maxInputDurationMs, 2000);
  raw.control.maxInputDurationMs = 5000;
  assert.equal(normalizeConfigurationContract(raw, baseDirectory).control.maxInputDurationMs, 5000);
  raw.control.maxInputDurationMs = 5001;
  assert.throws(() => normalizeConfigurationContract(raw, baseDirectory), /不能超过默认动作期限/);
});

test('远程与代理入口核验登录、规范 HTTPS 来源及显式代理范围', () => {
  assert.equal(normalizeConfigurationContract(localConfig(), baseDirectory).web.auth.mode, 'localToken');
  assert.equal(normalizeConfigurationContract(remoteConfig(), baseDirectory).web.auth.mode, 'bearer');
  for (const change of [
    /** @param {any} value */ (value) => { value.web.auth.mode = 'localToken'; },
    /** @param {any} value */ (value) => { value.web.proxy.trustedAddresses = []; },
    /** @param {any} value */ (value) => { value.web.proxy.publicOrigin = null; },
    /** @param {any} value */ (value) => { value.web.allowedOrigins = ['http://craftbody.example']; },
    /** @param {any} value */ (value) => { value.web.proxy.publicOrigin += '/path'; },
    /** @param {any} value */ (value) => { value.web.proxy.trustedAddresses = ['localhost']; },
    /** @param {any} value */ (value) => { value.web.proxy.trustedAddresses = ['::1/129']; },
    /** @param {any} value */ (value) => { value.web.auth.localPrincipal = '远程查看'; },
    /** @param {any} value */ (value) => { delete value.authorization.principals[0].auth.secretRef; },
    /** @param {any} value */ (value) => { value.authorization.principals[0].auth.secretRef = 'file:relative-token'; },
  ]) {
    const value = remoteConfig();
    change(value);
    assert.throws(() => normalizeConfigurationContract(value, baseDirectory));
  }
  const noPublicOrigin = remoteConfig();
  noPublicOrigin.web.host = '127.0.0.1';
  noPublicOrigin.web.proxy.publicOrigin = null;
  assert.throws(() => normalizeConfigurationContract(noPublicOrigin, baseDirectory), /远程入口/);
  const proxiedLocal = remoteConfig();
  proxiedLocal.web.host = '127.0.0.1';
  proxiedLocal.web.proxy.trustedAddresses = [];
  assert.throws(() => normalizeConfigurationContract(proxiedLocal, baseDirectory), /远程入口/);
});

test('worker 只接收自身字段；登录秘密与其他 Bot 不进入配置投影', () => {
  const raw = remoteConfig();
  raw.bots.push({ name: '建筑角色', username: 'Builder' });
  const config = normalizeConfigurationContract(raw, baseDirectory);
  const worker = createWorkerConfigurationContract(config, '探险角色');
  assert.equal(worker.bot.name, '探险角色');
  assert.equal(worker.bot.autoConnect, false);
  assert.ok(isAbsolute(worker.storage.dataRoot));
  for (const key of ['web', 'authorization', 'mcp', 'workers', 'bots']) assert.equal(Object.hasOwn(worker, key), false);
  assert.equal(JSON.stringify(worker).includes('CRAFTBODY_VIEWER_TOKEN'), false);
  assert.ok(Object.isFrozen(worker.bot));
  assert.throws(() => createWorkerConfigurationContract(config, '不存在'), /已配置 Bot/);
  const disabled = normalizeConfigurationContract({ schemaVersion: 1, bots: [{ name: '样例角色', username: 'Example' }] }, baseDirectory);
  assert.equal(createWorkerConfigurationContract(disabled, '样例角色').viewer.enabled, false);
});


test('Windows 主体不能通过大小写引用共享同一认证秘密', { skip: process.platform !== 'win32' }, () => {
  for (const [first, second] of [['env:UNIT_TOKEN', 'env:unit_token'], ['file:C:/private/unit-token', 'file:c:/PRIVATE/unit-token']]) {
    const raw = remoteConfig();
    raw.authorization.principals[0].auth.secretRef = first;
    raw.authorization.principals.push({ name: '另一主体', auth: { mode: 'bearer', secretRef: second }, roles: ['player'], botNames: [] });
    assert.throws(() => normalizeConfigurationContract(raw, baseDirectory), /共享秘密/);
  }
});
