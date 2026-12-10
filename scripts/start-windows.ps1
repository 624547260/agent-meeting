# 双击入口内部脚本：同一用户数据目录仅允许一个启动过程，退出自动释放内核锁。
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$node = Join-Path $PSScriptRoot 'node.exe'
$launcher = Join-Path $PSScriptRoot 'windows-launch.mjs'
$mutex = $null
$locked = $false
try {
    if (-not (Test-Path -LiteralPath $node -PathType Leaf) -or -not (Test-Path -LiteralPath $launcher -PathType Leaf)) {
        throw '启动文件不完整。请先完整解压，再双击启动同桌.cmd。'
    }
    if (-not $env:MEETING_DATA_DIR) { $env:MEETING_DATA_DIR = Join-Path $env:LOCALAPPDATA 'CodexMeetingExperiment' }
    if (-not [IO.Path]::IsPathRooted($env:MEETING_DATA_DIR)) { throw '本机数据目录必须使用绝对路径。' }
    if (-not $env:MEETING_FILES_DIR) {
        $documents = [Environment]::GetFolderPath('MyDocuments')
        if (-not $documents) { $documents = Join-Path $env:USERPROFILE 'Documents' }
        $env:MEETING_FILES_DIR = Join-Path $documents '同桌会议'
    }
    $hash = [Security.Cryptography.SHA256]::Create()
    try { $key = [BitConverter]::ToString($hash.ComputeHash([Text.Encoding]::UTF8.GetBytes($env:MEETING_DATA_DIR.ToLowerInvariant()))).Replace('-', '') }
    finally { $hash.Dispose() }
    $mutex = New-Object Threading.Mutex($false, "Local\TongzhuoConnector-$key")
    try { $locked = $mutex.WaitOne(0) } catch [Threading.AbandonedMutexException] { $locked = $true }
    if (-not $locked) { throw '连接器正在启动或升级，请稍候再打开。' }
    & $node $launcher
    if ($LASTEXITCODE -ne 0) { throw '连接器未能启动，请查看上方提示；会议记录仍保留。' }
} catch {
    Write-Host $_.Exception.Message -ForegroundColor Red
    exit 1
} finally {
    if ($locked -and $mutex) { $mutex.ReleaseMutex() }
    if ($mutex) { $mutex.Dispose() }
}
