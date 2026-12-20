$ErrorActionPreference = 'Stop'
$stream = $null
$handle = $null
$bytes = $null
$result = @{ ok = $false; code = 'unavailable' }
try {
  [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
  # 在当前进程内定义 native 调用，避免每次读取都启动 C# 编译器。
  $assemblyName = New-Object System.Reflection.AssemblyName('CraftBodySecretFileNative')
  try {
    $assembly = [System.Reflection.Emit.AssemblyBuilder]::DefineDynamicAssembly($assemblyName, [System.Reflection.Emit.AssemblyBuilderAccess]::Run)
  } catch {
    $assembly = [AppDomain]::CurrentDomain.DefineDynamicAssembly($assemblyName, [System.Reflection.Emit.AssemblyBuilderAccess]::Run)
  }
  $module = $assembly.DefineDynamicModule('NativeMethods')
  $attributes = [System.Reflection.MethodAttributes]::Public -bor [System.Reflection.MethodAttributes]::Static -bor [System.Reflection.MethodAttributes]::PinvokeImpl
  $nativeBuilder = $module.DefineType('CraftBodySecretFileNativeMethods', [System.Reflection.TypeAttributes]::Public -bor [System.Reflection.TypeAttributes]::Abstract -bor [System.Reflection.TypeAttributes]::Sealed)
  $method = $nativeBuilder.DefinePInvokeMethod('GetStdHandle', 'kernel32.dll', 'GetStdHandle', $attributes, [System.Reflection.CallingConventions]::Standard, [IntPtr], [Type[]]@([int]), [System.Runtime.InteropServices.CallingConvention]::Winapi, [System.Runtime.InteropServices.CharSet]::Auto)
  $method.SetImplementationFlags([System.Reflection.MethodImplAttributes]::PreserveSig)
  $method = $nativeBuilder.DefinePInvokeMethod('GetFileType', 'kernel32.dll', 'GetFileType', $attributes, [System.Reflection.CallingConventions]::Standard, [uint32], [Type[]]@([IntPtr]), [System.Runtime.InteropServices.CallingConvention]::Winapi, [System.Runtime.InteropServices.CharSet]::Auto)
  $method.SetImplementationFlags([System.Reflection.MethodImplAttributes]::PreserveSig)
  $method = $nativeBuilder.DefinePInvokeMethod('ReOpenFile', 'kernel32.dll', 'ReOpenFile', $attributes, [System.Reflection.CallingConventions]::Standard, [IntPtr], [Type[]]@([IntPtr], [uint32], [uint32], [uint32]), [System.Runtime.InteropServices.CallingConvention]::Winapi, [System.Runtime.InteropServices.CharSet]::Auto)
  $method.SetImplementationFlags([System.Reflection.MethodImplAttributes]::PreserveSig)
  $method = $nativeBuilder.DefinePInvokeMethod('GetFileInformationByHandleEx', 'kernel32.dll', 'GetFileInformationByHandleEx', $attributes, [System.Reflection.CallingConventions]::Standard, [bool], [Type[]]@([IntPtr], [int], [IntPtr], [uint32]), [System.Runtime.InteropServices.CallingConvention]::Winapi, [System.Runtime.InteropServices.CharSet]::Auto)
  $method.SetImplementationFlags([System.Reflection.MethodImplAttributes]::PreserveSig)
  $native = $nativeBuilder.CreateType()
  $inheritedValue = $native.GetMethod('GetStdHandle').Invoke($null, [object[]]@(-10))
  $inherited = New-Object Microsoft.Win32.SafeHandles.SafeFileHandle($inheritedValue, $false)
  if ($inherited.IsInvalid -or $native.GetMethod('GetFileType').Invoke($null, [object[]]@($inherited.DangerousGetHandle())) -ne 1) { throw 'unavailable' }
  # ReOpenFile 指向同一文件对象；只共享读权限，拒绝已有写/删除句柄。
  $handleValue = $native.GetMethod('ReOpenFile').Invoke($null, [object[]]@($inherited.DangerousGetHandle(), [uint32]2147483648, [uint32]1, [uint32]0))
  $handle = New-Object Microsoft.Win32.SafeHandles.SafeFileHandle($handleValue, $true)
  if ($handle.IsInvalid) { throw 'unavailable' }
  $identityData = [System.Runtime.InteropServices.Marshal]::AllocHGlobal(24)
  $identityBytes = $null
  try {
    $sameIdentity = $native.GetMethod('GetFileInformationByHandleEx').Invoke($null, [object[]]@($handle.DangerousGetHandle(), 18, $identityData, [uint32]24))
    if (-not $sameIdentity) { throw 'unavailable' }
    $identityBytes = New-Object byte[] 24
    [System.Runtime.InteropServices.Marshal]::Copy($identityData, $identityBytes, 0, 24)
    $identity = [BitConverter]::ToString($identityBytes).Replace('-', '').ToLowerInvariant()
  } finally {
    if ($null -ne $identityBytes) { [Array]::Clear($identityBytes, 0, $identityBytes.Length) }
    [System.Runtime.InteropServices.Marshal]::FreeHGlobal($identityData)
  }
  $stream = New-Object System.IO.FileStream($handle, [System.IO.FileAccess]::Read)
  $currentSid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
  function Assert-PrivateFile {
    $security = $stream.GetAccessControl()
    $ownerSid = $security.GetOwner([System.Security.Principal.SecurityIdentifier]).Value
    $allowedSids = @($currentSid, 'S-1-5-18', 'S-1-5-32-544')
    if ($ownerSid -ne $currentSid) { throw 'notPrivateOwner' }
    $userRead = $false
    foreach ($rule in $security.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier])) {
      if ($rule.AccessControlType -ne [System.Security.AccessControl.AccessControlType]::Allow) { continue }
      if ($allowedSids -notcontains $rule.IdentityReference.Value) { throw 'notPrivateAcl' }
      if ($rule.IdentityReference.Value -eq $currentSid -and ($rule.FileSystemRights -band [System.Security.AccessControl.FileSystemRights]::ReadData) -ne 0) { $userRead = $true }
    }
    if (-not $userRead) { throw 'notPrivateRead' }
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
  $atEnd = $stream.ReadByte() -eq -1
  $identityAfterData = [System.Runtime.InteropServices.Marshal]::AllocHGlobal(24)
  $identityAfterBytes = $null
  try {
    $sameIdentity = $native.GetMethod('GetFileInformationByHandleEx').Invoke($null, [object[]]@($handle.DangerousGetHandle(), 18, $identityAfterData, [uint32]24))
    if (-not $sameIdentity) { throw 'changed' }
    $identityAfterBytes = New-Object byte[] 24
    [System.Runtime.InteropServices.Marshal]::Copy($identityAfterData, $identityAfterBytes, 0, 24)
    $identityAfter = [BitConverter]::ToString($identityAfterBytes).Replace('-', '').ToLowerInvariant()
  } finally {
    if ($null -ne $identityAfterBytes) { [Array]::Clear($identityAfterBytes, 0, $identityAfterBytes.Length) }
    [System.Runtime.InteropServices.Marshal]::FreeHGlobal($identityAfterData)
  }
  if (-not $atEnd -or $stream.Length -ne $bytes.Length -or $identityAfter -cne $identity) { throw 'changed' }
  Assert-PrivateFile
  $result = @{ ok = $true; base64 = [Convert]::ToBase64String($bytes); identity = $identity }
} catch {
  $code = [string]$_.Exception.Message
  if (@('notPrivateOwner', 'notPrivateAcl', 'notPrivateRead', 'invalidSize', 'changed') -notcontains $code) { $code = 'unavailable' }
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
[Console]::Out.Flush()
exit 0
