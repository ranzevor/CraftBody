import { win32, posix } from 'node:path';
import { deepFreeze } from './immutable.js';

/**
 * @param {string} reference
 * @param {NodeJS.Platform} [platform]
 */
export function parseSecretReference(reference, platform = process.platform) {
  if (typeof reference !== 'string') throw new TypeError('秘密引用必须为字符串。');
  if (/^env:[A-Za-z_][A-Za-z0-9_]*$/.test(reference)) {
    const locator = reference.slice(4);
    return deepFreeze({ kind: 'environment', locator, identity: 'env:' + (platform === 'win32' ? locator.toLowerCase() : locator) });
  }
  if (!reference.startsWith('file:') || /[\u0000-\u001f\u007f]/.test(reference)) throw new TypeError('秘密引用仅接受环境变量或绝对文件路径。');
  const rawPath = reference.slice(5);
  const paths = platform === 'win32' ? win32 : posix;
  const absolute = platform === 'win32'
    ? /^(?:[A-Za-z]:[\\/]|\\\\[^\\/]+[\\/][^\\/]+(?:[\\/]|$))/.test(rawPath)
    : posix.isAbsolute(rawPath);
  if (!absolute) throw new TypeError('凭据文件引用必须是目标系统的完整绝对路径。');
  const locator = paths.normalize(rawPath);
  return deepFreeze({ kind: 'file', locator, identity: 'file:' + (platform === 'win32' ? locator.toLowerCase() : locator) });
}
