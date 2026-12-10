# 仅查询当前用户安装目录，不读取账号凭据，不进入WSL。
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$roots = New-Object System.Collections.Generic.List[string]
if ($env:LOCALAPPDATA) {
    foreach ($name in @('Codex', 'ChatGPT')) {
        $roots.Add((Join-Path $env:LOCALAPPDATA "Programs\$name\resources"))
        $roots.Add((Join-Path $env:LOCALAPPDATA "$name\resources"))
    }
}
# Microsoft Store/MSIX安装没有固定版本目录，由系统提供真实安装位置。
Get-AppxPackage -ErrorAction SilentlyContinue | Where-Object { $_.Name -match 'Codex|ChatGPT|OpenAI' } | ForEach-Object {
    if ($_.InstallLocation) { $roots.Add($_.InstallLocation) }
}
foreach ($root in $roots) {
    if (-not (Test-Path -LiteralPath $root -PathType Container)) { continue }
    $binary = Get-ChildItem -LiteralPath $root -Filter 'codex.exe' -File -Recurse -Depth 6 -ErrorAction SilentlyContinue |
        Where-Object { $_.FullName -match '\\(?:resources|vendor|bin)\\' -and $_.FullName -notmatch '\\(?:wsl|linux)\\' } | Select-Object -First 1
    if ($binary) { [Console]::Write($binary.FullName); exit 0 }
}
# 兼容已直接安装CLI二进制的桌面用户，但拒绝WindowsApps的应用启动别名。
$command = Get-Command codex.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
if ($command -and $command.Source -notmatch '\\WindowsApps\\') { [Console]::Write($command.Source); exit 0 }
exit 0
