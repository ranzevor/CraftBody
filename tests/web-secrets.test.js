import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, unlink, rmdir, link, chmod } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { normalizeConfigurationContract } from '../src/bootstrap/configuration.js';
import { createConfiguredWebAuthorization, SecretResolutionError } from '../src/bootstrap/secrets.js';
import { FakeClock } from './helpers/fakeClock.js';
import { makeTestFilePrivate, makeTestFileReadableByEveryone } from './helpers/privateFile.js';
/** @param {string} reference @param {any} [extra] */
function configuration(reference, extra = {}) {
  return normalizeConfigurationContract({ schemaVersion: 1, bots: [{ name: 'A', username: 'APlayer' }],
    authorization: { principals: [{ name: 'operator', roles: ['manager'], botNames: ['A'], auth: { mode: 'bearer', secretRef: reference } }] },
    web: { enabled: true, auth: { mode: 'bearer', localPrincipal: null, sessionTtlMs: 60000, idleTimeoutMs: 60000 } }, ...extra
  }, process.cwd());
}
/** @param {unknown} error */
const secretError = error => error instanceof SecretResolutionError && error.principal === 'operator';
/** @returns {never} */
function unreadable() { throw Error('must not read an unrelated field'); }
const system = process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot } : {};

test('禁用Web或本机令牌模式不解析无关bearer环境或文件', async () => {
  let reads = 0;
  const environment = { get UNUSED() { reads++; return unreadable(); } };
  const disabled = configuration('env:UNUSED', { web: { enabled: false } });
  assert.equal(await createConfiguredWebAuthorization({ configuration: disabled, environment, clock: new FakeClock() }), null);
  const local = configuration('env:UNUSED', { authorization: { principals: [
    { name: 'local', roles: ['manager'], botNames: ['A'], auth: { mode: 'localToken' } },
    { name: 'unused', roles: [], botNames: [], auth: { mode: 'bearer', secretRef: 'env:UNUSED' } }] },
    web: { enabled: true, auth: { mode: 'localToken', localPrincipal: 'local' } } });
  const authorization = await createConfiguredWebAuthorization({ configuration: local, environment, clock: new FakeClock() });
  assert.ok(authorization); assert.ok(authorization.issueLocalToken().token); await authorization.dispose();
  assert.equal(reads, 0);
});

test('实际环境引用仅读取被引用字段，UTF8材料进入真实授权散列且不投影凭据', async () => {
  let unrelated = 0;
  const token = '😀'.repeat(8), environment = { SECRET: token, get UNRELATED() { unrelated++; return unreadable(); } };
  const clock = new FakeClock();
  const authorization = await createConfiguredWebAuthorization({ configuration: configuration('env:SECRET'), environment, clock });
  assert.ok(authorization);
  const accepted = authorization.exchangeBearer(token);
  assert.equal(authorization.requireRole(accepted.identity, 'manager', 'A'), true);
  assert.equal(unrelated, 0);
  const projected = JSON.stringify({ session: authorization.describe(accepted.identity), state: authorization.inspect() });
  assert.equal(projected.includes(token), false); assert.equal(projected.includes('env:SECRET'), false);
  await authorization.dispose(); assert.equal(clock.pendingCount, 0);
});

test('缺失、过短或Windows大小写歧义均拒绝，不在异常中包含引用值', async () => {
  for (const environment of [{}, { SECRET: 'short' }, ...(process.platform === 'win32' ? [{ SECRET: 'a'.repeat(32), secret: 'b'.repeat(32) }] : [])]) {
    await assert.rejects(createConfiguredWebAuthorization({ configuration: configuration('env:SECRET'), environment, clock: new FakeClock() }), secretError);
  }
});

test('真实私密文件按完整路径读取并核权限，不执行路径中的引号或命令字符', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'CraftBody-Secrets-')), path = join(directory, "凭据-'$().txt");
  t.after(async () => { await unlink(path); await rmdir(directory); });
  const token = 'file-token-'.repeat(4); await writeFile(path, token, { flag: 'wx', mode: 0o600 });
  await makeTestFilePrivate(path);
  const clock = new FakeClock(), authorization = await createConfiguredWebAuthorization({ configuration: configuration('file:' + path), environment: system, clock });
  assert.ok(authorization); const accepted = authorization.exchangeBearer(token);
  assert.equal(accepted.principal, 'operator'); assert.equal(authorization.requireRole(accepted.identity, 'manager', 'A'), true);
  await authorization.dispose(); assert.equal(clock.pendingCount, 0);
});

test('Windows额外读取ACE保持公开notPrivate并保留固定ACL诊断', { skip: process.platform !== 'win32' }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'CraftBody-Secrets-')), path = join(directory, 'credential.txt');
  t.after(async () => { await unlink(path); await rmdir(directory); });
  const token = 'diagnostic-secret-'.repeat(3);
  await writeFile(path, token, { flag: 'wx', mode: 0o600 });
  await makeTestFilePrivate(path);
  const preflight = await createConfiguredWebAuthorization({ configuration: configuration('file:' + path), environment: system, clock: new FakeClock() });
  assert.ok(preflight); assert.equal(preflight.exchangeBearer(token).principal, 'operator'); await preflight.dispose();
  await makeTestFileReadableByEveryone(path);
  await assert.rejects(createConfiguredWebAuthorization({ configuration: configuration('file:' + path), environment: system, clock: new FakeClock() }),
    error => {
      if (!(error instanceof SecretResolutionError) || error.principal !== 'operator' || error.code !== 'notPrivate' ||
        error.message.includes(path) || error.message.includes('diagnostic-secret-')) return false;
      const cause = Object.getOwnPropertyDescriptor(error, 'cause');
      return cause?.enumerable === false && cause.value instanceof Error && cause.value.message === 'notPrivateAcl' &&
        !error.message.includes('notPrivateAcl');
    });
});

test('真实文件的非法UTF8、长度和硬链接身份均拒绝，失败后可合法重试装配', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'CraftBody-Secrets-')), path = join(directory, 'credential.txt'), alias = join(directory, 'alias.txt');
  /** @type {string[]} */ const files = [path];
  t.after(async () => { for (const file of files) await unlink(file); await rmdir(directory); });
  const token = 'valid-file-secret-'.repeat(3);
  await writeFile(path, token, { flag: 'wx', mode: 0o600 });
  await makeTestFilePrivate(path);
  // 先证明能读私密文件；权限前置失败不能充当编码或长度分支证据。
  const preflight = await createConfiguredWebAuthorization({ configuration: configuration('file:' + path), environment: system, clock: new FakeClock() });
  assert.ok(preflight); assert.equal(preflight.exchangeBearer(token).principal, 'operator'); await preflight.dispose();
  await writeFile(path, Buffer.alloc(32, 0xff));
  await assert.rejects(createConfiguredWebAuthorization({ configuration: configuration('file:' + path), environment: system, clock: new FakeClock() }),
    error => secretError(error) && /** @type {SecretResolutionError} */ (error).code === 'credentialUnavailable');
  for (const bytes of [Buffer.from('short'), Buffer.alloc(4097, 97)]) {
    await writeFile(path, bytes);
    await assert.rejects(createConfiguredWebAuthorization({ configuration: configuration('file:' + path), environment: system, clock: new FakeClock() }),
      error => secretError(error) && /** @type {SecretResolutionError} */ (error).code === 'invalidSize');
  }
  await writeFile(path, token);
  await link(path, alias); files.push(alias);
  await assert.rejects(createConfiguredWebAuthorization({ configuration: configuration('file:' + path), environment: system, clock: new FakeClock() }),
    error => secretError(error) && /** @type {SecretResolutionError} */ (error).code === 'notPrivate');
  await unlink(alias); files.pop();
  const authorization = await createConfiguredWebAuthorization({ configuration: configuration('file:' + path), environment: system, clock: new FakeClock() });
  assert.ok(authorization); assert.equal(authorization.exchangeBearer(token).principal, 'operator'); await authorization.dispose();
});

test('POSIX文件不能向组或其他用户开放，权限恢复后可装配', { skip: process.platform === 'win32' }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'CraftBody-Secrets-')), path = join(directory, 'credential.txt');
  t.after(async () => { await unlink(path); await rmdir(directory); });
  const token = 'posix-only-test-'.repeat(3); await writeFile(path, token, { flag: 'wx', mode: 0o644 });
  await assert.rejects(createConfiguredWebAuthorization({ configuration: configuration('file:' + path), environment: {}, clock: new FakeClock() }), secretError);
  await chmod(path, 0o600);
  const authorization = await createConfiguredWebAuthorization({ configuration: configuration('file:' + path), environment: {}, clock: new FakeClock() });
  assert.ok(authorization); assert.equal(authorization.exchangeBearer(token).principal, 'operator'); await authorization.dispose();
});

test('Windows 辅助程序无法启动时转为装配错误并收敛，不抛未处理子进程错误', { skip: process.platform !== 'win32' }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'CraftBody-SpawnFailure-')), path = join(directory, 'synthetic.txt');
  t.after(async () => { await unlink(path); await rmdir(directory); });
  await writeFile(path, 'synthetic-spawn-failure-'.repeat(2), { flag: 'wx' });
  const clock = new FakeClock();
  await assert.rejects(createConfiguredWebAuthorization({ configuration: configuration('file:' + path),
    environment: { SystemRoot: directory }, clock }),
    error => secretError(error) && /** @type {SecretResolutionError} */ (error).code === 'permissionCheckUnavailable');
  assert.equal(clock.pendingCount, 0);
});
