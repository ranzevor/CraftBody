import { execFile } from 'node:child_process';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';

const windowsPermissionsCheck = `
$ErrorActionPreference = 'Stop'
$path = $env:CRAFTBODY_TEST_PRIVATE_PATH
$currentSid = $env:CRAFTBODY_TEST_PRIVATE_SID
if ([string]::IsNullOrWhiteSpace($path) -or [string]::IsNullOrWhiteSpace($currentSid)) { exit 1 }
try {
  $security = Get-Acl -LiteralPath $path
  $allowedSids = @($currentSid, 'S-1-5-18', 'S-1-5-32-544')
  $rules = @($security.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier]))
  $unexpected = @($rules | Where-Object { $_.AccessControlType -eq [System.Security.AccessControl.AccessControlType]::Allow -and $allowedSids -notcontains $_.IdentityReference.Value })
  $currentRead = @($rules | Where-Object { $_.IdentityReference.Value -eq $currentSid -and $_.AccessControlType -eq [System.Security.AccessControl.AccessControlType]::Allow -and ($_.FileSystemRights -band [System.Security.AccessControl.FileSystemRights]::ReadData) -ne 0 }).Count -gt 0
  $result = @{ ownerCurrent = $security.GetOwner([System.Security.Principal.SecurityIdentifier]).Value -eq $currentSid; protected = $security.AreAccessRulesProtected; allAllowed = $unexpected.Count -eq 0; currentRead = $currentRead }
  [Console]::Out.Write(($result | ConvertTo-Json -Compress))
  exit 0
} catch {
  exit 1
}
`;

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
      await runWindowsCommand(join(system32, 'icacls.exe'), [resolvedPath, '/setowner', `*${userSid}`], env, 5000);
    } catch {}
    await runWindowsCommand(join(system32, 'icacls.exe'), [resolvedPath, '/inheritance:r', '/grant:r', `*${userSid}:(F)`], env, 15000);
    const verification = await runWindowsCommand(join(system32, 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(windowsPermissionsCheck, 'utf16le').toString('base64')], {
      ...env, CRAFTBODY_TEST_PRIVATE_PATH: resolvedPath, CRAFTBODY_TEST_PRIVATE_SID: userSid
    }, 15000);
    const observed = JSON.parse(verification);
    if (observed?.ownerCurrent !== true) throw new Error('合成私密文件 owner 未绑定当前用户。');
    if (observed?.protected !== true || observed?.allAllowed !== true || observed?.currentRead !== true) throw new Error('合成私密文件 DACL 未满足隔离条件。');
  } catch (error) {
    if (error instanceof Error && ['合成私密文件 owner 未绑定当前用户。', '合成私密文件 DACL 未满足隔离条件。'].includes(error.message)) throw error;
    throw new Error('无法为合成测试文件设置私有权限。');
  }
}
