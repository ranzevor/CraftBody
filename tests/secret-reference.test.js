import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSecretReference } from '../src/contracts/secret-reference.js';

test('秘密引用按目标系统归一化；Windows 大小写与路径别名指向同一身份', () => {
  assert.equal(parseSecretReference('env:UNIT_TOKEN', 'win32').identity, parseSecretReference('env:unit_token', 'win32').identity);
  assert.equal(parseSecretReference('file:C:/private/../private/unit-token', 'win32').identity, parseSecretReference('file:c:\\PRIVATE\\unit-token', 'win32').identity);
  assert.notEqual(parseSecretReference('env:UNIT_TOKEN', 'linux').identity, parseSecretReference('env:unit_token', 'linux').identity);
  assert.equal(parseSecretReference('file:/private/../private/unit-token', 'linux').identity, 'file:/private/unit-token');
  assert.ok(Object.isFrozen(parseSecretReference('env:UNIT_TOKEN')));
});

test('秘密引用拒绝原始值、相对路径、缺失盘符及控制字符', () => {
  for (const reference of ['unit-secret', 'env:BAD-NAME', 'file:C:relative-token', 'file:relative-token', 'file:/rooted-on-current-drive', 'file:C:/private/\u0000token']) assert.throws(() => parseSecretReference(reference, 'win32'));
  assert.throws(() => parseSecretReference('file:C:/private/token', 'linux'));
  assert.equal(parseSecretReference('file:\\\\server\\share\\token', 'win32').kind, 'file');
});
