# SPDX-License-Identifier: GPL-3.0-or-later
# Looks on the Windows VPS why an account's program is not made or started
# (public/mt5/vps.ps1). It compiles a copy of a program here and in the
# background, as the VPS's own program does, and says what came out. It shows no
# key and no password, and changes nothing but its own trial files; the result is
# also kept in C:\ApexMT5\check.txt. In PowerShell as administrator: irm <this file> | iex
$ErrorActionPreference = "Stop"
$Root = "C:\ApexMT5"
$Check = "$Root\check"

$Trial = @'
param([string]$Name, [string]$Base)
$a = "$Base\MQL5\Experts\Apex"
$out = "C:\ApexMT5\check\$Name.txt"
try {
  Copy-Item -LiteralPath "C:\ApexMT5\check\program.mq5" -Destination "$a\$Name.mq5" -Force
  $t = Get-Date
  $p = Start-Process -FilePath "$Base\MetaEditor64.exe" -ArgumentList "/portable `"/compile:$a\$Name.mq5`" `"/log:$a\$Name.log`"" -WorkingDirectory $Base -WindowStyle Hidden -PassThru
  [void]$p.Handle
  $code = "still open after 60 s"
  if ($p.WaitForExit(60000)) { $code = "code " + $p.ExitCode } else { $p.Kill() }
  $s = [math]::Round(((Get-Date) - $t).TotalSeconds, 1)
  Start-Sleep -Seconds 3
  $ex5 = "no program"
  if (Test-Path -LiteralPath "$a\$Name.ex5") { $ex5 = "PROGRAM MADE" }
  $log = "no log"
  if (Test-Path -LiteralPath "$a\$Name.log") { $log = [string](Get-Content -LiteralPath "$a\$Name.log" -Encoding Unicode | Where-Object { $_ -match "error|Result" } | Select-Object -Last 1) }
  $text = "$ex5, $code, $s s, $log"
} catch { $text = "failed: " + $_.Exception.Message }
Remove-Item "$a\$Name.*" -Force -ErrorAction SilentlyContinue
[IO.File]::WriteAllText($out, $text)
'@

$Main = @'
$ErrorActionPreference = "Continue"
$Root = "C:\ApexMT5"
$Check = "$Root\check"
$Shell = "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe"
$lines = New-Object System.Collections.ArrayList
function Out([string]$text) {
  $text = $text -replace "\s+", " "
  if ($text.Length -gt 230) { $text = $text.Substring(0, 230) }
  [void]$lines.Add($text)
  Write-Host $text
}
function Part([string]$name, [scriptblock]$work) { try { & $work } catch { Out "${name}: $($_.Exception.Message)" } }
function Get-Ours { @(Get-CimInstance Win32_Process -Filter "Name='terminal64.exe' OR Name='MetaEditor64.exe' OR Name='powershell.exe'" | Where-Object { "$($_.ExecutablePath) $($_.CommandLine)" -match "ApexMT5" -and $_.CommandLine -notmatch "\\check" }) }
function Show-Ours {
  $all = Get-Ours
  if (-not $all.Count) { Out "running: nothing" }
  foreach ($p in $all) { Out "running: $($p.Name) id $($p.ProcessId) session $($p.SessionId) since $('{0:HH:mm:ss}' -f $p.CreationDate) $(([string]$p.CommandLine) -replace '^.*?(\\ApexMT5|apexmt5\.ps1)', '$1')" }
}
function Wait-File([string]$path, [int]$seconds) { for ($i = 0; $i -lt $seconds -and -not (Test-Path -LiteralPath $path); $i++) { Start-Sleep -Seconds 1 }; if (Test-Path -LiteralPath $path) { Start-Sleep -Milliseconds 300; return [IO.File]::ReadAllText($path) }; return "no answer in $seconds s" }
function Test-Here([string]$name, [string]$base) {
  & $Shell -NoProfile -ExecutionPolicy Bypass -File "$Check\trial.ps1" $name $base
  Out "${name}: $(Wait-File "$Check\$name.txt" 5)"
}
function Test-Background([string]$name, [string]$base, [string]$level) {
  $action = New-ScheduledTaskAction -Execute $Shell -Argument "-NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$Check\trial.ps1`" $name `"$base`"" -WorkingDirectory $Check
  $who = New-ScheduledTaskPrincipal -UserId ([Security.Principal.WindowsIdentity]::GetCurrent().Name) -LogonType S4U -RunLevel $level
  Register-ScheduledTask -TaskPath "\ApexMT5Check\" -TaskName $name -Action $action -Principal $who -Force | Out-Null
  Start-ScheduledTask -TaskPath "\ApexMT5Check\" -TaskName $name
  $said = Wait-File "$Check\$name.txt" 80
  $info = Get-ScheduledTaskInfo -TaskPath "\ApexMT5Check\" -TaskName $name
  Out "${name}: $said (task $($info.LastTaskResult))"
  Unregister-ScheduledTask -TaskPath "\ApexMT5Check\" -TaskName $name -Confirm:$false
}
Clear-Host
$base = (Get-ChildItem "$Root\base" -Directory | Select-Object -First 1).FullName
$began = Get-Date
Part "windows" {
  $os = Get-CimInstance Win32_OperatingSystem
  Out "$($os.Caption) $($os.Version), $(@(Get-CimInstance Win32_Processor)[0].Name), $([int]($os.FreePhysicalMemory / 1024)) of $([int]($os.TotalVisibleMemorySize / 1024)) MB free, up since $('{0:dd MMM HH:mm}' -f $os.LastBootUpTime), now $('{0:HH:mm:ss}' -f (Get-Date)), 64-bit $([Environment]::Is64BitProcess)"
}
Part "agent" {
  $t = Get-ScheduledTask -TaskPath "\ApexMT5\" -TaskName "Agent"
  $i = $t | Get-ScheduledTaskInfo
  Out "agent task: $($t.State), last start $('{0:HH:mm:ss}' -f $i.LastRunTime), result $($i.LastTaskResult), user $($t.Principal.UserId)"
}
Part "accounts" { foreach ($f in Get-ChildItem "$Root\accounts\*\state.json") { $s = Get-Content -LiteralPath $f.FullName -Raw | ConvertFrom-Json; Out "$($f.Directory.Name): $($s.state), tries $($s.tries), changed $('{0:HH:mm:ss}' -f ([DateTime]'1970-01-01').AddMilliseconds($s.at).ToLocalTime()), $($s.error)" } }
Part "running" { Show-Ours }
Part "agent.log" { Get-Content -LiteralPath "$Root\agent.log" -Tail 7 | ForEach-Object { Out "log: $_" } }
$program = Get-ChildItem "$base\MQL5\Experts\Apex\*.mq5" -ErrorAction SilentlyContinue | Select-Object -First 1
if ($program) { Copy-Item -LiteralPath $program.FullName -Destination "$Check\program.mq5" -Force } else { [IO.File]::WriteAllText("$Check\program.mq5", "void OnTick() {}`r`n") }
Part "back" { Test-Background "back" $base "Highest" }
Part "here" { Test-Here "here" $base }
Part "again" {
  $left = @(Get-Ours | Where-Object { $_.Name -ne "powershell.exe" -and $_.ExecutablePath -like "$base\*" })
  if ($left.Count) {
    foreach ($p in $left) { Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue }
    Out "closed $($left.Count) left open from the installed MT5"
    Start-Sleep -Seconds 2
  }
  Test-Background "again" $base "Highest"
  Test-Background "limited" $base "Limited"
}
Part "crashes" {
  $crashes = @(Get-WinEvent -FilterHashtable @{ LogName = "Application"; Id = 1000, 1001, 1002, 1026; StartTime = (Get-Date).AddHours(-4) } -ErrorAction SilentlyContinue | Where-Object { $_.Message -match "MetaEditor|terminal64|powershell" })
  if (-not $crashes.Count) { Out "crashes: none" }
  foreach ($e in $crashes | Select-Object -First 3) { Out "crash $('{0:HH:mm:ss}' -f $e.TimeCreated): $($e.Message)" }
}
Part "journal" { Get-Content -LiteralPath "$base\logs\metaeditor.log" -Encoding Unicode -Tail 40 | Where-Object { $_.Trim() } | Select-Object -Last 3 | ForEach-Object { Out "editor: $_" } }
Part "journal" { Get-ChildItem "$base\logs\2*.log" | Sort-Object Name | Select-Object -Last 1 | ForEach-Object { Get-Content -LiteralPath $_.FullName -Encoding Unicode -Tail 4 | ForEach-Object { Out "terminal: $_" } } }
Out "took $([int]((Get-Date) - $began).TotalSeconds) s"
[IO.File]::WriteAllLines("$Root\check.txt", [string[]]$lines.ToArray())
Remove-Item -LiteralPath $Check -Recurse -Force -ErrorAction SilentlyContinue
'@

if (-not (New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { Write-Host "Open PowerShell with 'Run as administrator' and run the command again." -ForegroundColor Yellow; return }
if (-not (Test-Path -LiteralPath "$Root\base")) { Write-Host "MetaTrader 5 is not set up on this computer." -ForegroundColor Yellow; return }
New-Item -ItemType Directory -Force -Path $Check | Out-Null
[IO.File]::WriteAllText("$Check\trial.ps1", $Trial)
[IO.File]::WriteAllText("$Check\main.ps1", $Main)
# A 32-bit window sees another System32: the 64-bit PowerShell is under "sysnative" there.
$shell = "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe"
if (-not [Environment]::Is64BitProcess) { $shell = "$env:SystemRoot\sysnative\WindowsPowerShell\v1.0\powershell.exe" }
& $shell -NoProfile -ExecutionPolicy Bypass -File "$Check\main.ps1"
