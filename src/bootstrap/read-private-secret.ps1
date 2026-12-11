$ErrorActionPreference = 'Stop'
$stream = $null
$handle = $null
$bytes = $null
$result = @{ ok = $false; code = 'unavailable' }
try {
  [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
  # 系统 API 只接收继承的文件句柄；不按名称再次打开凭据。
  Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;
public static class CraftBodySecretFile {
  [DllImport("kernel32.dll", SetLastError=true)]
  public static extern IntPtr GetStdHandle(int id);
  [DllImport("kernel32.dll", SetLastError=true)]
  public static extern uint GetFileType(SafeFileHandle file);
  [DllImport("kernel32.dll", SetLastError=true)]
  public static extern SafeFileHandle ReOpenFile(SafeFileHandle file, uint access, uint share, uint flags);
  [DllImport("kernel32.dll", SetLastError=true)]
  private static extern bool GetFileInformationByHandleEx(SafeFileHandle file, int kind, IntPtr data, uint size);
  public static string Identity(SafeFileHandle file) {
    IntPtr data = Marshal.AllocHGlobal(24);
    try {
      if (!GetFileInformationByHandleEx(file, 18, data, 24)) throw new InvalidOperationException();
      byte[] bytes = new byte[24];
      Marshal.Copy(data, bytes, 0, bytes.Length);
      return BitConverter.ToString(bytes).Replace("-", "").ToLowerInvariant();
    } finally { Marshal.FreeHGlobal(data); }
  }
}
'@
  $inherited = New-Object Microsoft.Win32.SafeHandles.SafeFileHandle([CraftBodySecretFile]::GetStdHandle(-10), $false)
  if ($inherited.IsInvalid -or [CraftBodySecretFile]::GetFileType($inherited) -ne 1) { throw 'unavailable' }
  # ReOpenFile 指向同一文件对象；只共享读权限，拒绝已有写/删除句柄。
  $handle = [CraftBodySecretFile]::ReOpenFile($inherited, [uint32]2147483648, [uint32]1, [uint32]0)
  if ($handle.IsInvalid) { throw 'unavailable' }
  $identity = [CraftBodySecretFile]::Identity($handle)
  $stream = New-Object System.IO.FileStream($handle, [System.IO.FileAccess]::Read)
  $currentSid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
  function Assert-PrivateFile {
    $security = $stream.GetAccessControl()
    $ownerSid = $security.GetOwner([System.Security.Principal.SecurityIdentifier]).Value
    $allowedSids = @($currentSid, 'S-1-5-18', 'S-1-5-32-544')
    $private = $ownerSid -eq $currentSid
    $userRead = $false
    foreach ($rule in $security.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier])) {
      if ($rule.AccessControlType -ne [System.Security.AccessControl.AccessControlType]::Allow) { continue }
      if ($allowedSids -notcontains $rule.IdentityReference.Value) { $private = $false }
      if ($rule.IdentityReference.Value -eq $currentSid -and ($rule.FileSystemRights -band [System.Security.AccessControl.FileSystemRights]::ReadData) -ne 0) { $userRead = $true }
    }
    if (-not $private -or -not $userRead) { throw 'notPrivate' }
  }
  Assert-PrivateFile
  if ($stream.Length -lt 32 -or $stream.Length -gt 4096) { throw 'invalidSize' }
  $bytes = New-Object byte[] ([int]$stream.Length)
  $position = 0
  while ($position -lt $bytes.Length) {
    $count = $stream.Read($bytes, $position, $bytes.Length - $position)
    if ($count -eq 0) { throw 'changed' }
    $position += $count
  }
  if ($stream.ReadByte() -ne -1 -or $stream.Length -ne $bytes.Length -or [CraftBodySecretFile]::Identity($handle) -cne $identity) { throw 'changed' }
  Assert-PrivateFile
  $result = @{ ok = $true; base64 = [Convert]::ToBase64String($bytes); identity = $identity }
} catch {
  $code = [string]$_.Exception.Message
  if (@('notPrivate', 'invalidSize', 'changed') -notcontains $code) { $code = 'unavailable' }
  $result = @{ ok = $false; code = $code }
} finally {
  if ($null -ne $bytes) { [Array]::Clear($bytes, 0, $bytes.Length) }
  try {
    if ($null -ne $stream) { $stream.Dispose() }
    if ($null -ne $handle) { $handle.Dispose() }
  } catch { $result = @{ ok = $false; code = 'closeFailed' } }
}
# 只有句柄清理结束后才能提交成功；错误不包含路径、SID 或材料。
[Console]::Out.Write(($result | ConvertTo-Json -Compress))
