import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { importViewerResources } from './lib/viewer-resource-import.mjs';

/** @param {readonly string[]} args */
export function parseViewerImportArguments(args) {
  if (args.length !== 4 || args[0] !== '--client-jar' || !args[1] || args[2] !== '--output' || !args[3]) throw new Error('用法：node tools/import-viewer-resources.mjs --client-jar <1.21.1客户端JAR> --output <仓库外缓存目录>');
  return { clientJar: resolve(args[1]), outputDirectory: resolve(args[3]) };
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const result = await importViewerResources(parseViewerImportArguments(process.argv.slice(2)));
    const { details, ...summary } = result;
    process.stdout.write(JSON.stringify(summary, null, 2) + '\n');
  } catch (error) { process.stderr.write((error instanceof Error ? error.message : String(error)) + '\n'); process.exitCode = 1; }
}
