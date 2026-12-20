import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';

const windowsPermissions = `
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false)
$path = ConvertFrom-Json ([Console]::In.ReadToEnd())
$user = [System.Security.Principal.WindowsIdentity]::GetCurrent().User
$security = New-Object System.Security.AccessControl.FileSecurity
$security.SetOwner($user)
$security.SetAccessRuleProtection($true, $false)
$rule = New-Object System.Security.AccessControl.FileSystemAccessRule($user, 'FullControl', 'Allow')
$security.AddAccessRule($rule)
Set-Acl -LiteralPath $path -AclObject $security
`;

/** 为当前测试新建的临时文件设置 Windows 私有权限。
 * @param {string} path */
export async function makeTestFilePrivate(path) {
  if (process.platform !== 'win32') return;
  const location = relative(resolve(tmpdir()), resolve(path));
  if (!location || location.startsWith('..') || isAbsolute(location) || !/^CraftBody-(Secrets|Descriptor)-[^\\/]+[\\/]/.test(location)) {
    throw new Error('私有权限设置只接受本测试创建的临时文件。');
  }
  const root = process.env.SystemRoot ?? 'C:\\Windows';
  const executable = join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  await new Promise(/** @param {(value?:void)=>void} resolve */ (resolve, reject) => {
    const child = spawn(executable, ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(windowsPermissions, 'utf16le').toString('base64')], {
      windowsHide: true, timeout: 30000, stdio: ['pipe', 'ignore', 'ignore'],
      env: { SystemRoot: root, WINDIR: root, TEMP: tmpdir(), TMP: tmpdir() }
    });
    let failed = false;
    child.on('error', () => { failed = true; });
    child.stdin.on('error', () => { failed = true; });
    child.once('close', code => {
      if (failed || code !== 0) reject(new Error('无法为合成测试文件设置私有权限。'));
      else resolve();
    });
    child.stdin.end(JSON.stringify(path));
  });
}
