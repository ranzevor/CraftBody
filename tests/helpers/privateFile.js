import { execFile } from 'node:child_process';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';

/** @param {string} executable @param {string[]} args @param {Record<string,string>} env @param {number} timeoutMs @returns {Promise<string>} */
function runWindowsCommand(executable, args, env, timeoutMs) {
  return new Promise((done, reject) => {
    execFile(executable, args, { env, encoding: 'utf8', maxBuffer: 16384, timeout: timeoutMs, windowsHide: true }, (error, stdout) => {
      if (error) reject(error);
      else done(stdout);
    });
  });
}

/** 为当前测试新建的临时文件设置 Windows 私有权限。
 * @param {string} path */
export async function makeTestFilePrivate(path) {
  if (process.platform !== 'win32') return;
  const resolvedPath = resolve(path);
  const location = relative(resolve(tmpdir()), resolvedPath);
  if (!location || location.startsWith('..') || isAbsolute(location) || !/^CraftBody-(Secrets|Descriptor)-[^\\/]+[\\/]/.test(location)) {
    throw new Error('私有权限设置只接受本测试创建的临时文件。');
  }
  const root = process.env.SystemRoot ?? 'C:\\Windows';
  const system32 = join(root, 'System32'), env = { SystemRoot: root, WINDIR: root, TEMP: tmpdir(), TMP: tmpdir() };
  try {
    const identity = await runWindowsCommand(join(system32, 'whoami.exe'), ['/user', '/fo', 'csv', '/nh'], env, 5000);
    const identityFields = /^"(?:[^"]|"")*","(S-\d+(?:-\d+)+)"$/u.exec(identity.trim());
    const userSid = identityFields?.[1];
    if (!userSid) throw new Error('Windows 用户 SID 无效。');
    // Windows token 可能拒绝重设已由当前用户持有的文件，调用点仍由真实 reader 核验 owner。
    try {
      await runWindowsCommand(join(system32, 'takeown.exe'), ['/f', resolvedPath], env, 5000);
    } catch {}
    try {
      await runWindowsCommand(join(system32, 'icacls.exe'), [resolvedPath, '/setowner', `*${userSid}`], env, 5000);
    } catch {}
    const icacls = join(system32, 'icacls.exe');
    await runWindowsCommand(icacls, [resolvedPath, '/reset'], env, 15000);
    await runWindowsCommand(icacls, [resolvedPath, '/inheritance:r', '/grant:r', `*${userSid}:(F)`], env, 15000);
  } catch (error) {
    throw new Error('无法为合成测试文件设置私有权限。');
  }
}

/** 为当前测试新建的临时文件添加一个应被真实 reader 拒绝的读取 ACE。
 * @param {string} path */
export async function makeTestFileReadableByEveryone(path) {
  if (process.platform !== 'win32') return;
  const resolvedPath = resolve(path);
  const location = relative(resolve(tmpdir()), resolvedPath);
  if (!location || location.startsWith('..') || isAbsolute(location) || !/^CraftBody-Secrets-[^\\/]+[\\/]/.test(location)) {
    throw new Error('额外读取权限只允许用于本测试创建的临时文件。');
  }
  const root = process.env.SystemRoot ?? 'C:\\Windows';
  const system32 = join(root, 'System32'), env = { SystemRoot: root, WINDIR: root, TEMP: tmpdir(), TMP: tmpdir() };
  try {
    await runWindowsCommand(join(system32, 'icacls.exe'), [resolvedPath, '/grant', '*S-1-1-0:(R)'], env, 15000);
  } catch {
    throw new Error('无法为合成测试文件添加额外读取权限。');
  }
}
