# Windows PowerShell 5.1+
[CmdletBinding(DefaultParameterSetName='Update')]
param(
    [Parameter(Mandatory)][string]$ExtensionDir,
    [Parameter(ParameterSetName='Check')][switch]$CheckOnly,
    [Parameter(ParameterSetName='Install')][switch]$InstallTask
)
$ErrorActionPreference = 'Stop'
$repo = 'jiuyang5354/bilibili-margin'
$target = [IO.Path]::GetFullPath($ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($ExtensionDir)).TrimEnd('\')
$parent = [IO.Path]::GetDirectoryName($target)
if (!$parent -or !(Test-Path -LiteralPath $parent -PathType Container)) { throw 'Select the unpacked extension directory.' }
$prefix = $target + '\'
if ($PSCommandPath.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)) { throw 'Keep this script outside the extension directory.' }
$manifest = Join-Path $target 'manifest.json'
$sha = [Security.Cryptography.SHA256]::Create()
try { $id = [BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($target.ToUpperInvariant()))).Replace('-','').Substring(0,20) }
finally { $sha.Dispose() }
$mutex = New-Object Threading.Mutex($false, "Local\MarginUpdate-$id")
$locked = $false
$log = Join-Path $parent "margin-update-$id.log"
try {
    try { $locked = $mutex.WaitOne(0) } catch [Threading.AbandonedMutexException] { $locked = $true }
    if (!$locked) { throw 'An update is already in progress.' }
    $local = Get-Content -Raw -Encoding UTF8 -LiteralPath $manifest | ConvertFrom-Json
    if ($local.short_name -cne 'MARGIN' -or $local.manifest_version -ne 3) { throw 'Expected an unpacked MARGIN extension.' }
    if ((Get-Item -LiteralPath $target).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Select a regular directory.' }
    if ($InstallTask) {
        $argsText = '-NoProfile -NonInteractive -WindowStyle Hidden -File "{0}" -ExtensionDir "{1}"' -f $PSCommandPath,$target
        $action = New-ScheduledTaskAction -Execute "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" -Argument $argsText
        $trigger = New-ScheduledTaskTrigger -Daily -DaysInterval 3 -At '12:00'
        $settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -Hidden
        Register-ScheduledTask -TaskName "MARGIN update $id" -Action $action -Trigger $trigger -Settings $settings -ErrorAction Stop
        return
    }
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    $release = Invoke-RestMethod "https://api.github.com/repos/$repo/releases/latest" -Headers @{'User-Agent'='margin-updater'} -TimeoutSec 30
    if ($release.draft -or $release.prerelease -or $release.tag_name -cnotmatch '^v(\d+\.\d+\.\d+(?:\.\d+)?)$') { throw 'Unexpected release tag.' }
    $version = $Matches[1]
    if ([version]$version -le [version]$local.version) { Write-Output "Up to date: $($local.version)"; return }
    if ($CheckOnly) { Write-Output "Update available: $($local.version) -> $version"; return }
    $url = "https://github.com/$repo/releases/download/$($release.tag_name)/margin.zip"
    $assets = @($release.assets | Where-Object { $_.name -ceq 'margin.zip' -and $_.browser_download_url -ceq $url })
    if ($assets.Count -ne 1 -or $assets[0].digest -cnotmatch '^sha256:([0-9a-f]{64})$') { throw 'Missing verified release digest.' }
    $digest = $Matches[1]
    $stage = Join-Path $parent ("margin-update-" + [guid]::NewGuid().ToString('N'))
    [IO.Directory]::CreateDirectory($stage) | Out-Null
    $zip = Join-Path $stage 'margin.zip'
    $next = Join-Path $stage 'next'
    try {
        Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $zip -TimeoutSec 120
        if ((Get-Item -LiteralPath $zip).Length -ne $assets[0].size -or (Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash -ne $digest) { throw 'Release checksum mismatch.' }
        Add-Type -AssemblyName System.IO.Compression.FileSystem
        [IO.Compression.ZipFile]::ExtractToDirectory($zip,$next)
        $candidate = Get-Content -LiteralPath (Join-Path $next 'manifest.json') -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($candidate.short_name -cne 'MARGIN' -or $candidate.version -cne $version -or $candidate.manifest_version -ne 3) { throw 'Unexpected extension manifest.' }
        foreach ($field in 'permissions','optional_permissions','host_permissions','optional_host_permissions') {
            foreach ($permission in $candidate.$field) {
                if ($local.$field -cnotcontains $permission) { throw "Update manually to review new ${field}: $permission" }
            }
        }
        $previous = "$target.backup-$($local.version)"
        [IO.Directory]::Move($target,$previous)
        try { [IO.Directory]::Move($next,$target) }
        catch { [IO.Directory]::Move($previous,$target); throw }
        $message = "Updated to $version. Reload the extension. Previous files: $previous"
        Set-Content -LiteralPath $log -Value $message -Encoding UTF8
        Write-Output $message
    } finally {
        if ([IO.Path]::GetDirectoryName($stage) -eq $parent -and [IO.Path]::GetFileName($stage) -match '^margin-update-[0-9a-f]{32}$') {
            Remove-Item -LiteralPath $stage -Recurse -Force
        }
    }
} catch {
    if (!$CheckOnly) { Set-Content -LiteralPath $log -Value $_.Exception.Message -Encoding UTF8 }
    throw
} finally {
    if ($locked) { $mutex.ReleaseMutex() }
    $mutex.Dispose()
}
