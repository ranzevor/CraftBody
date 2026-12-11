import { generateItemDefaults, generateItemNames, parseLocalItemArgs, publishLocalItemData } from './lib/item-rules-generation.mjs';
import { itemDataIdentity, localReferenceFile } from './lib/item-defaults-checks.mjs';
import { localItemTables } from '../src/rules/localItemData.js';

try {
  const args=parseLocalItemArgs(process.argv.slice(2),['--client','--chinese','--java','--javac','--libraries','--mappings','--index','--version']);
  if (!args['--client'] || !args['--chinese']) throw new Error('用法：npm run rules:generate -- --client <1.21.1.jar> --chinese <zh_cn语言资源> [--libraries <目录>] [--java <Java21>] [--javac <编译器>] [--mappings <映射>] [--index <17.json>] [--version <版本JSON>]。');
  const {reference,prototypes,clientBytes}=generateItemDefaults(args);
  const names=generateItemNames(args,prototypes,clientBytes);
  publishLocalItemData({[localReferenceFile]:reference,[localItemTables.defaults.file]:prototypes,[localItemTables.names.file]:names});
  process.stdout.write(JSON.stringify({gameVersion:'1.21.1',items:1333,localDirectory:'var/item-rules/1.21.1',defaults:itemDataIdentity(prototypes),names:itemDataIdentity(names)})+'\n');
} catch(error) {
  process.stderr.write((error instanceof Error?error.message:'本地物品数据生成失败。')+'\n');
  process.exitCode=1;
}
