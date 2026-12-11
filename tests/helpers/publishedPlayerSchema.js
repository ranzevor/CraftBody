import { Ajv2020 } from 'ajv/dist/2020.js';
const client = new Ajv2020({ strict: true });
/** 独立客户端编译线上Schema；从根测试目录解析已锁定的Ajv 8，避免参考闭包的Ajv 6。
 * @param {any} schema */
export function compilePublishedPlayerSchema(schema) { return client.compile(schema); }
