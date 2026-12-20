import { lstat, mkdir, realpath } from 'node:fs/promises';
import { join, parse, relative, resolve, sep } from 'node:path';

/** @param {string} directory */
async function actualDirectory(directory) {
  const stat=await lstat(directory);
  if(!stat.isDirectory()||stat.isSymbolicLink()||relative(resolve(directory),await realpath(directory))!=='')
    throw new Error('输出目录不能通过链接跳转。');
}

/** 创建前逐级核对已有父目录，避免 recursive mkdir 先穿过链接写入其他目录。
 * @param {string} directory @param {boolean} [create] */
export async function directoryChain(directory, create = false) {
  const target = resolve(directory), base = parse(target).root;
  let current = base;
  await actualDirectory(current);
  for (const segment of relative(base, target).split(sep).filter(Boolean)) {
    current = join(current, segment);
    try { await actualDirectory(current); }
    catch (error) {
      if (!create || /** @type {NodeJS.ErrnoException} */ (error).code !== 'ENOENT') throw error;
      try { await mkdir(current); }
      catch (creationError) { if (/** @type {NodeJS.ErrnoException} */ (creationError).code !== 'EEXIST') throw creationError; }
      await actualDirectory(current);
    }
  }
}
