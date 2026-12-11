import test from 'node:test';
import assert from 'node:assert/strict';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { readJson } from '../tools/lib/contracts.mjs';

test('初始配置拒绝启用未实现服务、版本漂移与未知字段', async () => {
  const schema = await readJson(new URL('../config/bootstrap.schema.json', import.meta.url));
  const example = await readJson(new URL('../config/bootstrap.example.json', import.meta.url));
  const validate = new Ajv2020({ strict: true }).compile(schema);
  assert.equal(validate(example), true);
  for (const mutation of [
    /** @param {any} config */ (config) => { config.web.enabled = true; },
    /** @param {any} config */ (config) => { config.minecraft.gameVersion = '1.21.2'; },
    /** @param {any} config */ (config) => { config.minecraft.port = 0; },
    /** @param {any} config */ (config) => { config.minecraft.password = 'secret'; },
    /** @param {any} config */ (config) => { config.bots.push({ name: 'actor', autoConnect: true }); },
    /** @param {any} config */ (config) => { config.unknownSection = {}; },
  ]) {
    const invalid = structuredClone(example);
    mutation(invalid);
    assert.equal(validate(invalid), false);
  }
});
