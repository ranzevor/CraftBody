import { lstat, open, realpath } from 'node:fs/promises';
import { resolve } from 'node:path';

/** 按同一文件句柄读取有界资源，路径替换和读取期间增长均拒绝。
 * @param {string} path @param {number} maximum @param {{signal?:AbortSignal,singleLink?:boolean}} [options] */
export async function readViewerResourceFile(path, maximum, { signal, singleLink = true } = {}) {
  signal?.throwIfAborted();
  if (!Number.isSafeInteger(maximum) || maximum < 1 || maximum > 134217728) throw new RangeError('观看资源读取上限无效。');
  const canonical = await realpath(path), absolute = resolve(path), named = await lstat(path);
  if ((process.platform === 'win32' ? canonical.toLowerCase() !== absolute.toLowerCase() : canonical !== absolute) ||
      !named.isFile() || named.isSymbolicLink() || singleLink && named.nlink !== 1 || named.size > maximum) throw new Error('观看资源路径、类型或大小无效。');
  const file = await open(path, 'r');
  try {
    const before = await file.stat();
    if (!before.isFile() || before.ino !== named.ino || before.size !== named.size || before.size > maximum ||
        before.dev !== named.dev && !(process.platform === 'win32' && named.dev === 0)) throw new Error('观看资源在打开时变化。');
    const bytes = Buffer.alloc(before.size + 1); let length = 0;
    while (length < bytes.length) {
      signal?.throwIfAborted();
      const part = await file.read(bytes, length, Math.min(65536, bytes.length - length), null);
      if (!part.bytesRead) break;
      length += part.bytesRead;
    }
    const after = await file.stat(), current = await lstat(path);
    if (length !== before.size || after.ino !== before.ino || after.dev !== before.dev || after.size !== before.size ||
        after.mtimeMs !== before.mtimeMs || after.ctimeMs !== before.ctimeMs || current.isSymbolicLink() ||
        current.ino !== before.ino || current.size !== before.size || singleLink && (after.nlink !== 1 || current.nlink !== 1) ||
        current.dev !== before.dev && !(process.platform === 'win32' && current.dev === 0)) throw new Error('观看资源在读取时变化。');
    signal?.throwIfAborted(); return bytes.subarray(0,length);
  } finally { await file.close(); }
}
