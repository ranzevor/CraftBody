import test from 'node:test';
import assert from 'node:assert/strict';
import { createContractValidators, checkContractExamples, readJson } from '../tools/lib/contracts.mjs';

test('全部代表契约正反例和内嵌 Schema 可校验', async () => {
  const contracts = await createContractValidators();
  assert.deepEqual(await checkContractExamples(contracts), { positive: 18, negative: 16 });
  assert.throws(() => contracts.ajv.compile({ $ref: 'urn:craftbody:missing:1' }));
  assert.throws(() => contracts.validate('MissingType', {}), /未知契约/);
});

test('接受回执不允许目标达成，嵌套业务结果拒绝内部字段', async () => {
  const contracts = await createContractValidators();
  const examples = await readJson(new URL('../docs/contracts/contract-examples.json', import.meta.url));
  const accepted = structuredClone(examples.samples.find(/** @param {any} item */ (item) => item.schema === 'Accepted').value);
  accepted.outcome = 'achieved';
  assert.equal(contracts.validate('Accepted', accepted), false);
  const roles = structuredClone(examples.samples.find(/** @param {any} item */ (item) => item.schema === 'RolesResult').value);
  roles.data.sessionGeneration = 1;
  assert.equal(contracts.validate('RolesResult', roles), false);
});
