import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { isBuiltin, registerHooks } from 'node:module';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const assets = ['package.json', 'package-lock.json', 'config/runtime.defaults.json', 'config/runtime.schema.json',
  'src/adapters/minecraft/data/sin-f32le-1.21.1.bin'];
const worker = 'src/bootstrap/worker.js';
const reader = 'src/bootstrap/read-private-secret.ps1';

/** 在启动任何安装模块前核对整个依赖树。包内部的子目录也可以有独立的 node_modules。
 * @param {string} target @param {readonly string[]} required */
export function assertInstalledPackages(target, required) {
  const missing = new Set(required);
  const modules = join(target, 'node_modules');
  if (!lstatSync(modules).isDirectory()) throw new Error('生产依赖根目录不能是链接或文件。');
  /** @param {string} directory @param {'packages'|'scope'|'contents'|'bin'} kind */
  function visit(directory, kind) {
    for (const name of readdirSync(join(target, directory))) {
      const path = directory + '/' + name, stat = lstatSync(join(target, path));
      if (stat.isSymbolicLink() || stat.isFile() && stat.nlink !== 1) throw new Error('生产依赖不能包含链接：' + path);
      if (kind === 'contents') {
        if (stat.isDirectory()) visit(path, name.toLowerCase() === 'node_modules' ? 'packages' : 'contents');
        else if (!stat.isFile()) throw new Error('生产依赖文件类型无效：' + path);
      } else if (kind === 'bin') {
        if (!stat.isFile()) throw new Error('生产命令目录包含非文件：' + path);
      } else if (kind === 'packages' && name === '.package-lock.json' && stat.isFile()) {
        continue;
      } else if (kind === 'packages' && stat.isDirectory() && (name === '.bin' || name.startsWith('@'))) {
        visit(path, name === '.bin' ? 'bin' : 'scope');
      } else {
        if (!stat.isDirectory() || !missing.delete(path)) throw new Error('安装含生产闭包外的依赖：' + path);
        visit(path, 'contents');
      }
    }
  }
  visit('node_modules', 'packages');
  if (missing.size) throw new Error('安装缺少生产依赖：' + [...missing].join(', '));
}

/** 每个进程独立核对运行模块和安装输入。只读取 bin、src 及固定配置，不枚举本机运行数据。
 * @param {string} target */
export function workspaceRuntime(target) {
  const names = [...assets,reader];
  /** @param {string} directory */
  function collect(directory) {
    const path = join(root, directory);
    if (!lstatSync(path).isDirectory()) throw new Error('运行模块目录必须是实际目录。');
    for (const entry of readdirSync(path, { withFileTypes:true })) {
      const name = directory + '/' + entry.name;
      if (entry.isDirectory()) collect(name);
      else if (!entry.isFile()) throw new Error('运行模块必须是普通文件。');
      else if (/\.(?:js|json)$/.test(name)) names.push(name);
    }
  }
  collect('bin'); collect('src');
  const hash = createHash('sha256');
  /** @type {Map<string,Buffer>} */ const modules = new Map();
  /** @type {Map<string,Buffer>} */ const files = new Map();
  for (const name of names.sort()) {
    const file = join(root, name);
    if (!lstatSync(file).isFile() || relative(file, realpathSync.native(file))) throw new Error('运行输入不能经由链接跳转。');
    const bytes = readFileSync(file);
    hash.update(JSON.stringify([name, createHash('sha256').update(bytes).digest('hex')]));
    if (name === reader) continue;
    if (assets.includes(name)) files.set(name, bytes);
    else modules.set(pathToFileURL(join(target, name)).href, bytes);
  }
  const runtimeSha256 = hash.digest('hex');
  const loader = new URL(import.meta.url);
  loader.search = '?runtime=' + runtimeSha256;
  return { runtimeSha256, loader:loader.href, modules, files };
}

/** @param {string} target */
export async function prepareWorkspaceInstall(target) {
  const { runtimeSha256, loader, files } = workspaceRuntime(target);
  await mkdir(target);
  for (const [name, content] of files) {
    const path = join(target, name);
    await mkdir(dirname(path), { recursive:true });
    await writeFile(path, content, { flag:'wx' });
  }
  // 正式监督器清空 execArgv。只在本次安装中为它的子进程注册同一加载器，保留真实 IPC 和原始 worker 字节。
  await mkdir(dirname(join(target, worker)), { recursive:true });
  await writeFile(join(target, worker), 'import ' + JSON.stringify(loader) + ';\nawait import("./worker.js?runtime");\n', { flag:'wx' });
  return { runtimeSha256, loader };
}

/** 按安装目录解析依赖和本地物品表。Windows 文件读取器直接引用已核对的原始脚本。
 * @param {string} target @param {string} expected */
function loadWorkspace(target, expected) {
  const { runtimeSha256, modules, files } = workspaceRuntime(target);
  if (runtimeSha256 !== expected) throw new Error('安装期间运行源码发生变化。');
  for (const [name, content] of files) {
    const path = join(target, name);
    if (relative(path, realpathSync.native(path)) || !readFileSync(path).equals(content)) throw new Error('安装输入与运行源码不一致。');
  }
  const dependencies = pathToFileURL(resolve(target, 'node_modules') + sep).href;
  const probe = pathToFileURL(resolve(target, 'install-probe.mjs')).href;
  const workerUrl = pathToFileURL(resolve(target, worker)).href;
  const workerEntry = workerUrl + '?runtime';
  const secrets = 'src/bootstrap/secrets.js';
  const installedSecrets = pathToFileURL(resolve(target, secrets)).href;
  const sourceSecrets = pathToFileURL(join(root, secrets)).href;
  const source = (/** @type {string} */ url) => modules.get(url === workerEntry ? workerUrl : url);
  function allowed(/** @type {string} */ url) {
    if (url !== probe && !isBuiltin(url) && !url.startsWith(dependencies)) throw new Error('安装模块解析越过生产依赖目录。');
  }
  registerHooks({
    resolve(specifier, context, next) {
      // 文件读取器用自身 URL 定位同目录下的 PowerShell 脚本，所有模块依赖仍只在安装内查找。
      if (context.parentURL === sourceSecrets) context = { ...context, parentURL:installedSecrets };
      if (specifier.startsWith('.') || specifier.startsWith('file:')) {
        const url = new URL(specifier, context.parentURL).href;
        if (source(url)) return { url:url === installedSecrets ? sourceSecrets : url, shortCircuit:true };
      }
      const result = next(specifier, context);
      allowed(result.url);
      return result;
    },
    load(url, context, next) {
      const bytes = source(url === sourceSecrets ? installedSecrets : url);
      if (!bytes) { allowed(url); return next(url, context); }
      const json = url.endsWith('.json');
      if (context.importAttributes.type !== (json ? 'json' : undefined)) throw new Error('运行模块导入类型不匹配。');
      return { format:json ? 'json' : 'module', source:bytes, shortCircuit:true };
    }
  });
}

const expected = new URL(import.meta.url).searchParams.get('runtime');
if (expected !== null) loadWorkspace(process.cwd(), expected);
