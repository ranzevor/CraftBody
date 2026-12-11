import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { buildSourceArchive, extractSourceArchive, verifySourceArchive } from './lib/source-distribution.mjs';
import { checkDeliveryContent } from './lib/delivery-content-checks.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
try {
  const [command, ...args] = process.argv.slice(2);
  if (command === 'build' && (args.length === 0 || args.length === 2 && args[0] === '--output')) {
    await checkDeliveryContent();
    const result = await buildSourceArchive(root, args.length ? resolve(args[1]) : resolve(tmpdir(), 'craftbody-source-distribution'));
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  } else if (command === 'check' && (args.length === 1 || args.length === 3 && args[1] === '--extract')) {
    const archive = resolve(args[0]);
    if (args.length === 3) {
      const extracted = await extractSourceArchive(archive, resolve(args[2]), { sourceRoot: root });
      process.stdout.write(JSON.stringify({ archive, ...extracted }, null, 2) + '\n');
    } else {
      const verified = await verifySourceArchive(archive, { sourceRoot: root });
      process.stdout.write(JSON.stringify({ archive, sourceSha256: verified.manifest.sourceSha256,
        archiveSha256: verified.archiveSha256, files: verified.manifest.files.length }, null, 2) + '\n');
    }
  } else throw new Error('用法：source-distribution.mjs build [--output 目录] 或 check 归档 [--extract 新目录]。');
} catch (error) {
  process.stderr.write((error instanceof Error ? error.message : String(error)) + '\n');
  process.exitCode = 1;
}
