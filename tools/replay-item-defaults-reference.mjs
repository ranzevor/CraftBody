import { generateItemDefaults, parseLocalItemArgs, publishLocalItemData } from './lib/item-rules-generation.mjs';
import { itemDataIdentity, localReferenceFile } from './lib/item-defaults-checks.mjs';
import { localItemTables } from '../src/rules/localItemData.js';

try {
  const args=parseLocalItemArgs(process.argv.slice(2),['--java','--javac','--client','--mappings','--libraries','--output']);
  const {reference,prototypes}=generateItemDefaults(args);
  if(args['--output']) publishLocalItemData({[localReferenceFile]:reference,[localItemTables.defaults.file]:prototypes},args['--output']);
  process.stdout.write(JSON.stringify({items:1333,reference:itemDataIdentity(reference),output:itemDataIdentity(prototypes),written:Boolean(args['--output']),actualGame:false})+'\n');
} catch(error) {
  process.stderr.write((error instanceof Error?error.message:'官方物品原型复跑失败。')+'\n'); process.exitCode=1;
}
