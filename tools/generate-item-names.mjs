import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { generateItemNames, parseLocalItemArgs, publishLocalItemData } from './lib/item-rules-generation.mjs';
import { itemDataIdentity, verifyItemDataFile } from './lib/item-defaults-checks.mjs';
import { itemNamesManifest } from './lib/item-names-checks.mjs';
import { itemRulesSetupHint } from '../src/contracts/item-rules.js';
import { localItemTables, localItemRulesPath } from '../src/rules/localItemData.js';

try {
  const opts=process.argv.slice(2), writes=opts.filter(arg=>arg==='--write').length;
  if(writes>1) throw new Error('重复的 --write。');
  const args=parseLocalItemArgs(opts.filter(arg=>arg!=='--write'),['--version','--index','--client','--english','--chinese']);
  if(!args['--chinese'] || Boolean(args['--client'])===Boolean(args['--english'])) throw new Error('需要 --chinese，以及 --client 或 --english 其中之一。');
  const fixed=itemNamesManifest();
  let prototypes;
  try { prototypes=verifyItemDataFile(resolve(localItemRulesPath,localItemTables.defaults.file),fixed.prototypes); }
  catch { throw new Error('未找到正确的本地默认组件表。'+itemRulesSetupHint); }
  const client=args['--client']?verifyItemDataFile(args['--client'],fixed.client):undefined;
  const output=generateItemNames(args,prototypes,client);
  if(writes) publishLocalItemData({[localItemTables.names.file]:output});
  else assert.deepEqual(output,readFileSync(resolve(localItemRulesPath,localItemTables.names.file)));
  process.stdout.write(JSON.stringify({gameVersion:'1.21.1',items:1333,locales:['en_us','zh_cn'],output:itemDataIdentity(output),written:writes===1,actualGame:false})+'\n');
} catch(error) {
  process.stderr.write((error instanceof Error?error.message:'物品名称复核失败。')+'\n'); process.exitCode=1;
}
