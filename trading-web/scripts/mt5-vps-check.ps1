# SPDX-License-Identifier: GPL-3.0-or-later
# On the Windows VPS (public/mt5/vps.ps1): in the background session Windows gave
# MetaTrader 5 no chart windows ("MDI create failed"), so its Expert Advisor had
# nothing to run on. This turns 'desktop on' (the terminals run on the screen of who
# is signed in), starts them afresh and shows what came of it. Off again:
# C:\ApexMT5\apexmt5.cmd desktop off. Shows no key and no password; the result is also in C:\ApexMT5\check.txt. PowerShell as administrator: irm <this file> | iex
$Main = @'
$ErrorActionPreference = "Continue"
$Root = "C:\ApexMT5"
$lines = New-Object System.Collections.ArrayList
function Out([string]$text) {
  $text = $text -replace "\s+", " "
  if ($text.Length -gt 200) { $text = $text.Substring(0, 200) }
  [void]$lines.Add($text)
  Write-Host $text
}
function Part([string]$name, [scriptblock]$work) { try { & $work } catch { Out "${name}: $($_.Exception.Message)" } }
function Read-Shared([string]$path) {
  $s = New-Object IO.FileStream($path, [IO.FileMode]::Open, [IO.FileAccess]::Read, ([IO.FileShare]::ReadWrite -bor [IO.FileShare]::Delete))
  try { return (New-Object IO.StreamReader($s, [Text.Encoding]::Unicode)).ReadToEnd() } finally { $s.Dispose() }
}
# What the terminal wrote since its last start.
function Show-Journal([string]$mt5, [int]$most) {
  $file = Get-ChildItem -Path "$mt5\logs\2*.log" -ErrorAction SilentlyContinue | Sort-Object Name | Select-Object -Last 1
  if (-not $file) { Out "journal: none"; return }
  $all = @((Read-Shared $file.FullName) -split "`r?`n" | Where-Object { $_.Trim() } | ForEach-Object { $f = $_ -split "`t"; if ($f.Count -ge 5) { "$($f[2].Substring(0, 8)) $($f[3]): $($f[4])" } })
  $starts = @(for ($i = 0; $i -lt $all.Count; $i++) { if ($all[$i] -match "Terminal: .* started for ") { $i } })
  $from = 0
  if ($starts.Count) { $from = [math]::Max(0, $starts[-1] - 1) }
  $last = @($all[$from..($all.Count - 1)] | Where-Object { $_ -notmatch "MCP: |launched with|Terminal: Windows|MQL5\.community" })
  $lost = @($last | Where-Object { $_ -match "MDI create failed" }).Count
  Out "chart windows that Windows refused: $lost"
  $last = @($last | Where-Object { $_ -notmatch " (Window|Document): " })
  Out "journal $($file.Name): $($starts.Count) starts, the last one:"
  $last | Select-Object -First $most | ForEach-Object { Out "  $_" }
  if ($last.Count -gt $most) { Out "  ... $($last.Count - $most) more, the end:"; $last | Select-Object -Last 3 | ForEach-Object { Out "  $_" } }
}
function Show-State([string]$id) {
  $s = Get-Content -LiteralPath "$Root\accounts\$id\state.json" -Raw | ConvertFrom-Json
  Out "${id}: $($s.state), tries $($s.tries), chart '$($s.chart)', $(([string]$s.installer -split '/')[-1]), $($s.error)"
  return
}
function Show-Running {
  $all = @(Get-CimInstance Win32_Process -Filter "Name='terminal64.exe'" | Where-Object { $_.ExecutablePath -like "$Root\*" })
  if (-not $all.Count) { Out "running: no MetaTrader 5" }
  foreach ($p in $all) { Out "running: id $($p.ProcessId) session $($p.SessionId) since $('{0:HH:mm:ss}' -f $p.CreationDate) $([int]($p.WorkingSetSize / 1MB)) MB $(([string]$p.CommandLine) -replace '^.*?\\ApexMT5\\', '')" }
}
Clear-Host
$began = Get-Date
$id = @(Get-ChildItem -LiteralPath "$Root\accounts" -Directory | Select-Object -First 1)[0].Name
$mt5 = "$Root\accounts\$id\mt5"
Part "state" { Show-State $id }
Part "files" {
  $v = @(Get-ChildItem -Path "$Root\base\*\terminal64.exe" | ForEach-Object { "$($_.Directory.Name) $($_.VersionInfo.FileVersion)" }) -join ", "
  Out "installed: $v; this account's: $((Get-Item -LiteralPath "$mt5\terminal64.exe").VersionInfo.FileVersion), servers.dat $((Get-Item -LiteralPath "$mt5\Config\servers.dat").Length)"
  Out "bases: $(@(Get-ChildItem -LiteralPath "$mt5\Bases" -Directory | ForEach-Object { $_.Name }) -join ', '); program: $(@(Get-ChildItem -Path "$mt5\MQL5\Experts\Apex\*" | ForEach-Object { "$($_.Name) $($_.Length)" }) -join ', ')"
}
Part "running" { Show-Running }
Part "windows" {
  $value = [string](Get-ItemProperty -LiteralPath "HKLM:\SYSTEM\CurrentControlSet\Control\Session Manager\SubSystems").Windows
  Out "window memory (KB): $([regex]::Match($value, 'SharedSection=([\d,]+)').Groups[1].Value)"
  & "$env:SystemRoot\System32\query.exe" user 2>&1 | ForEach-Object { Out "signed in: $_" }
}
Out "-- now on the screen of who is signed in, up to 3 minutes --"
Part "restart" {
  $file = "$Root\accounts\$id\state.json"
  [IO.File]::WriteAllText("$Root\desktop.txt", "on")
  Stop-ScheduledTask -TaskPath "\ApexMT5\" -TaskName "Agent"
  Start-Sleep -Seconds 2
  foreach ($p in @(Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" | Where-Object { $_.CommandLine -match "ApexMT5\\apexmt5\.ps1" })) { Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue }
  for ($i = 0; $i -lt 20 -and [string](Get-ScheduledTask -TaskPath "\ApexMT5\" -TaskName "Agent").State -eq "Running"; $i++) { Start-Sleep -Seconds 1 }
  $from = [int64]([DateTime]::UtcNow - [DateTime]"1970-01-01").TotalMilliseconds
  Start-ScheduledTask -TaskPath "\ApexMT5\" -TaskName "Agent"
  for ($i = 0; $i -lt 180; $i++) {
    Start-Sleep -Seconds 1
    try { $s = Get-Content -LiteralPath $file -Raw | ConvertFrom-Json; if ([int64]$s.at -gt $from -and @("running", "failed") -contains $s.state) { break } } catch { }
  }
  Start-Sleep -Seconds 12
  Show-State $id
  Show-Running
}
Part "journal" { Show-Journal $mt5 14 }
Part "program" {
  $file = Get-ChildItem -Path "$mt5\MQL5\Logs\2*.log" -ErrorAction SilentlyContinue | Sort-Object Name | Select-Object -Last 1
  if ($file) { (Read-Shared $file.FullName) -split "`r?`n" | Where-Object { $_.Trim() } | Select-Object -Last 4 | ForEach-Object { Out "program: $($_ -replace '^\S+\t\S+\t', '')" } } else { Out "program: it wrote nothing" }
}
Part "status" {
  $f = ([IO.File]::ReadAllText("$mt5\MQL5\Files\apex\status.txt") -split "`n")[0] -split "\|"
  Out "RESULT: the program runs; $(if ($f[12]) { "but: " + $f[12] } else { "signed in and ready" }); $($f[7]) account, new trades $(if ($f[13] -eq "1") { "on" } else { "off" })"
}
Part "crashes" {
  $crashes = @(Get-WinEvent -FilterHashtable @{ LogName = "Application"; Id = 1000, 1002; StartTime = (Get-Date).AddHours(-2) } -ErrorAction SilentlyContinue | Where-Object { $_.Message -match "terminal64|MetaEditor" })
  Out "crashes: $($crashes.Count) $(if ($crashes.Count) { $crashes[0].Message })"
}
Out "took $([int]((Get-Date) - $began).TotalSeconds) s"
[IO.File]::WriteAllLines("$Root\check.txt", [string[]]$lines.ToArray())
'@

if (-not (New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { Write-Host "Open PowerShell with 'Run as administrator' and run the command again." -ForegroundColor Yellow; return }
if (-not (Test-Path -LiteralPath "C:\ApexMT5\accounts")) { Write-Host "MetaTrader 5 is not set up on this computer." -ForegroundColor Yellow; return }
[IO.File]::WriteAllText("C:\ApexMT5\check.ps1", $Main)
# A 32-bit window sees another System32: the 64-bit PowerShell is under "sysnative" there.
$shell = "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe"
if (-not [Environment]::Is64BitProcess) { $shell = "$env:SystemRoot\sysnative\WindowsPowerShell\v1.0\powershell.exe" }
& $shell -NoProfile -ExecutionPolicy Bypass -File "C:\ApexMT5\check.ps1"
