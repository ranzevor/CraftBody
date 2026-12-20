import { Ajv2020 } from 'ajv/dist/2020.js';
const client = new Ajv2020({ strict: true });
/** 独立客户端编译线上Schema；从根测试目录解析已锁定的Ajv 8，避免参考闭包的Ajv 6。
 * @param {any} schema */
export function compilePublishedPlayerSchema(schema) {
  // 同一客户端可多次收到目录。相同资源标识只允许重用完全相同的定义。
  const known=schema.$id&&client.getSchema(schema.$id);
  if(!known)return client.compile(schema);
  if(JSON.stringify(known.schema)!==JSON.stringify(schema))throw new TypeError('同名工具契约已变化。');
  return known;
}
