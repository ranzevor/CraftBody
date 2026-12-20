import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { temporaryDirectory } from './temporaryDirectory.js';

const project = fileURLToPath(new URL('../../', import.meta.url));
const importer = new URL('../../tools/lib/viewer-resource-import.mjs', import.meta.url).href;
const cli = fileURLToPath(new URL('../../tools/import-viewer-resources.mjs', import.meta.url));

/** @param {string} directory */
function insideProject(directory) {
  const path = relative(project, directory);
  return !isAbsolute(path) && path !== '..' && !path.startsWith('..' + sep);
}

// 临时区位于仓库内时，让原导入器以夹具的 source 为项目根，cache 与它同级。
// 只定位指定调用方的这一个模块，读取原文件及真实依赖，不改写代码或文件系统操作。
/** @param {string} directory @param {string} caller */
function mountImporter(directory, caller) {
  const mounted = pathToFileURL(join(directory, 'source/tools/lib/viewer-resource-import.mjs')).href;
  return registerHooks({
    resolve(specifier, context, nextResolve) {
      const resolved = nextResolve(specifier, context.parentURL === mounted ? { ...context, parentURL: importer } : context);
      return context.parentURL === caller && resolved.url === importer ? { ...resolved, url: mounted } : resolved;
    },
    load(url, context, nextLoad) {
      return nextLoad(url === mounted ? importer : url, context);
    }
  });
}

/** @param {import('node:test').TestContext} t @param {string} prefix */
export async function viewerImportFixture(t, prefix) {
  const directory = await temporaryDirectory(t, prefix);
  const hooks = insideProject(directory) ? mountImporter(directory, import.meta.url) : undefined;
  try {
    const { importViewerResources } = await import('../../tools/lib/viewer-resource-import.mjs');
    return { input: join(directory, 'client.jar'), output: join(directory, 'cache'),
      source: hooks ? join(directory, 'source') : project, importViewerResources };
  } finally { hooks?.deregister(); }
}

/** @param {string} directory */
export function viewerImportCommand(directory) {
  return [...(insideProject(directory) ? ['--import', import.meta.url] : []), cli,
    '--client-jar', join(directory, 'client.jar'), '--output', join(directory, 'cache')];
}

const cwd = process.cwd();
if (process.argv[1] === cli && insideProject(cwd) && /^craftbody-viewer-cli-[a-zA-Z0-9]{6}$/.test(relative(tmpdir(), cwd)) &&
    process.argv[3] === join(cwd, 'client.jar') && process.argv[5] === join(cwd, 'cache')) {
  mountImporter(cwd, pathToFileURL(cli).href);
}
