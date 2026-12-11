import { readFile } from 'node:fs/promises';
import { Ajv2020 } from 'ajv/dist/2020.js';

/** @param {URL} url */
export async function readJson(url) {
  return JSON.parse(await readFile(url, 'utf8'));
}

export async function createContractValidators() {
  const schema = await readJson(new URL('../../docs/contracts/contract-schema.json', import.meta.url));
  const ajv = new Ajv2020({ strict: true, allowUnionTypes: true, allErrors: true });
  ajv.addSchema(schema);
  const validators = new Map(Object.keys(schema.$defs).map((name) => [
    name, ajv.compile({ $ref: `${schema.$id}#/$defs/${name}` }),
  ]));
  return {
    ajv,
    /** @param {string} name @param {unknown} value */
    validate(name, value) {
      const validate = validators.get(name);
      if (!validate) throw new Error(`未知契约类型：${name}`);
      return validate(value);
    },
  };
}

/**
 * @param {Awaited<ReturnType<typeof createContractValidators>>} contracts
 */
export async function checkContractExamples(contracts) {
  const examples = await readJson(new URL('../../docs/contracts/contract-examples.json', import.meta.url));
  for (const [index, sample] of examples.samples.entries()) {
    if (!contracts.validate(sample.schema, sample.value)) {
      throw new Error(`正例不满足契约：${sample.schema}[${index}]`);
    }
    if (sample.schema === 'ToolSpec' || sample.schema === 'ManagementOperationSpec') {
      const branches = sample.value.intents ?? [sample.value];
      for (const branch of branches) {
        contracts.ajv.compile(branch.inputSchema);
        contracts.ajv.compile(branch.outputSchema);
      }
    }
  }
  for (const [index, sample] of examples.invalidSamples.entries()) {
    if (contracts.validate(sample.schema, sample.value)) {
      throw new Error(`反例被错误接受：${sample.schema}[${index}]`);
    }
  }
  return { positive: examples.samples.length, negative: examples.invalidSamples.length };
}
