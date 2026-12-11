import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { ItemRulesError, itemRulesSetupHint } from '../contracts/item-rules.js';

export const localItemRulesPath = fileURLToPath(new URL('../../var/item-rules/1.21.1/', import.meta.url));
export const localItemTables = Object.freeze({
  defaults: Object.freeze({ file:'items-1.21.1.json', bytes:492413, sha256:'ada21fd4d7621c1ce16ba6d304ab48cc851af74f8477f42a75250e590e3796e2' }),
  names: Object.freeze({ file:'item-names-1.21.1.json', bytes:194602, sha256:'81e50338fd96e5e8f01174ba4d72c9398c5c0ed98eb647c40609b31bf93d1a14' })
});

/** 只接受本地生成且逐字节匹配固定版本的运行表。读取失败可以在当前进程重新生成后重试。
 * @param {keyof typeof localItemTables} key */
export function readLocalItemTable(key) {
  const spec = localItemTables[key];
  let fd;
  try {
    fd = openSync(resolve(localItemRulesPath, spec.file), 'r');
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size !== spec.bytes) throw new Error();
    const bytes = Buffer.alloc(spec.bytes);
    for (let offset = 0; offset < bytes.length;) {
      const count = readSync(fd, bytes, offset, bytes.length - offset, null);
      if (!count) throw new Error();
      offset += count;
    }
    if (fstatSync(fd).size !== spec.bytes || createHash('sha256').update(bytes).digest('hex') !== spec.sha256) throw new Error();
    return JSON.parse(bytes.toString('utf8'));
  } catch (error) {
    const absent = error instanceof Error && 'code' in error && error.code === 'ENOENT';
    throw new ItemRulesError('observationUnavailable', (absent ? '尚未生成本地物品规则。' : '本地物品规则校验失败。') + itemRulesSetupHint);
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}
