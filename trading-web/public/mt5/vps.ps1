# SPDX-License-Identifier: GPL-3.0-or-later
#
# Apex Forex Trading: MetaTrader 5 for every account, on your own Windows VPS.
#
# In PowerShell opened as administrator on the VPS:
#   irm https://trading.apexacademypk.com/trading/api/mt5host | iex
# It asks for the VPS's key (admin dashboard, MT5 server), installs MetaTrader 5
# once, and leaves a small program running in the background (a scheduled task,
# also after a restart, whether somebody is signed in or not).
#
# That program asks the website every 2 seconds what to run. For every account
# with an MT5 login on the dashboard it keeps an MT5 of its own in
# C:\ApexMT5\accounts\<account>: a copy of the installed one, the Expert Advisor
# the website made for that account (compiled here with MetaEditor), signed in
# and started. It puts the account's alerts into a file the EA reads, brings
# back what the EA says, starts an MT5 again that has stopped, makes the EA anew
# when a setting changes, and removes the MT5 of an account that is removed.
# The trading itself is the EA's (ApexForexBridge.mq5): it goes on looking after
# the open trades when the website or this program cannot be reached.
#
#   C:\ApexMT5\apexmt5.cmd status            how everything stands
#   C:\ApexMT5\apexmt5.cmd show <account>    open that account's MT5 on this desktop
#   C:\ApexMT5\apexmt5.cmd restart <account> start it again
#   C:\ApexMT5\apexmt5.cmd desktop on|off    run every MT5 on the desktop | off: the program chooses
#   C:\ApexMT5\apexmt5.cmd commands on|off   run the commands the admin types on the dashboard | never
#   C:\ApexMT5\apexmt5.cmd uninstall         remove everything (open trades stay at the broker)
#
# Written for Windows PowerShell 5.1 (every Windows since 2016 has it).
param([string]$Do = "", [string]$Who = "")

$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue" # a progress bar makes downloads many times slower
$Version = "1.4"
$Site = "https://trading.apexacademypk.com/trading"
$Root = "C:\ApexMT5"
$TaskPath = "\ApexMT5\"
$PowerShell = "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe"
# In a 32-bit PowerShell ("x86" in the window's title) that name is the 32-bit one again, and
# Windows does not tell it which MetaTrader 5 is which: everything is handed to the 64-bit one.
$Narrow = [Environment]::Is64BitOperatingSystem -and -not [Environment]::Is64BitProcess
$Wide = $PowerShell
if ($Narrow) { $Wide = "$env:SystemRoot\sysnative\WindowsPowerShell\v1.0\powershell.exe" }
$PlainMt5 = "https://download.mql5.com/cdn/web/metaquotes.software.corp/mt5/mt5setup.exe"
$Utf8 = New-Object System.Text.UTF8Encoding($false)
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

# ---- files -------------------------------------------------------------------------

function At([string]$name) { Join-Path $Root $name }
function Home-Of([string]$id) { Join-Path (At "accounts") $id }
function Mt5-Of([string]$id) { Join-Path (Home-Of $id) "mt5" }
function Files-Of([string]$id) { Join-Path (Mt5-Of $id) "MQL5\Files\apex" }
function New-Folder([string]$path) { if (-not (Test-Path -LiteralPath $path)) { New-Item -ItemType Directory -Force -Path $path | Out-Null } }

# The text of a file another program may be writing or replacing; "" without one.
function Read-Text([string]$path, [string]$encoding = "utf-8", [int]$last = 0) {
  if (-not (Test-Path -LiteralPath $path)) { return "" }
  try {
    $f = New-Object System.IO.FileStream($path, [IO.FileMode]::Open, [IO.FileAccess]::Read, ([IO.FileShare]::ReadWrite -bor [IO.FileShare]::Delete))
    try {
      if ($last -gt 0 -and $f.Length -gt $last) { [void]$f.Seek(-$last, [IO.SeekOrigin]::End) }
      $r = New-Object System.IO.StreamReader($f, [Text.Encoding]::GetEncoding($encoding))
      return $r.ReadToEnd()
    } finally { $f.Dispose() }
  } catch { return "" }
}

# Written beside it and moved over it: nobody ever reads half a file.
function Write-Text([string]$path, [string]$text) {
  $new = "$path.new"
  [IO.File]::WriteAllText($new, $text, $Utf8)
  for ($i = 0; $i -lt 5; $i++) {
    try { Move-Item -LiteralPath $new -Destination $path -Force; return } catch { Start-Sleep -Milliseconds 40 }
  }
}

function Say([string]$text) {
  $line = "{0:yyyy-MM-dd HH:mm:ss}  {1}" -f (Get-Date), $text
  if ([Environment]::UserInteractive) { Write-Host $text }
  try {
    $log = At "agent.log"
    if ((Test-Path -LiteralPath $log) -and (Get-Item -LiteralPath $log).Length -gt 2MB) { Move-Item -LiteralPath $log -Destination "$log.old" -Force }
    [IO.File]::AppendAllText($log, "$line`r`n", $Utf8)
  } catch { }
}

# One at a time: $true when 'work' was done, $false when another one is at it (after waiting).
function Use-Lock([string]$name, [int]$seconds, [scriptblock]$work) {
  $lock = New-Object System.Threading.Mutex($false, "Global\ApexMT5-$name")
  $mine = $false
  try {
    try { $mine = $lock.WaitOne($seconds * 1000) } catch [System.Threading.AbandonedMutexException] { $mine = $true }
    if ($mine) { & $work | Out-Null }
    return $mine
  } finally {
    if ($mine) { $lock.ReleaseMutex() }
    $lock.Dispose()
  }
}

function Now-Ms { [int64]([DateTime]::UtcNow - (New-Object DateTime(1970, 1, 1, 0, 0, 0, [DateTimeKind]::Utc))).TotalMilliseconds }

# How an account's MT5 stands here: { state, error, rev, at, tries, chart, installer }.
function Get-State([string]$id) {
  $text = Read-Text (Join-Path (Home-Of $id) "state.json")
  $s = $null
  if ($text) { try { $s = $text | ConvertFrom-Json } catch { } }
  $all = @{ state = "new"; error = ""; rev = ""; at = [int64]0; tries = 0; chart = ""; installer = ""; built = ""; blind = $false }
  if ($s) { foreach ($p in $s.PSObject.Properties) { if ($all.ContainsKey($p.Name)) { $all[$p.Name] = $p.Value } } }
  return $all
}
function Set-State([string]$id, [hashtable]$change) {
  $s = Get-State $id
  foreach ($k in $change.Keys) { $s[$k] = $change[$k] }
  $s.at = Now-Ms
  New-Folder (Home-Of $id)
  Write-Text (Join-Path (Home-Of $id) "state.json") ($s | ConvertTo-Json -Compress)
}

# ---- the website -------------------------------------------------------------------

function Ask-Site([hashtable]$question, [string]$key = "") {
  if (-not $key) { $key = (Read-Text (At "key.txt")).Trim() }
  $bytes = [Text.Encoding]::UTF8.GetBytes(($question | ConvertTo-Json -Depth 6 -Compress))
  Invoke-RestMethod -Uri "$Site/api/mt5host" -Method Post -Headers @{ Authorization = "Bearer $key" } -ContentType "application/json; charset=utf-8" `
    -Body $bytes -TimeoutSec 20 -UseBasicParsing -UserAgent "ApexMT5/$Version"
}

# The number of an HTTP refusal; 0: the website did not answer at all.
function Refusal($problem) {
  $r = $null
  if ($problem.Exception.PSObject.Properties["Response"]) { $r = $problem.Exception.Response }
  if ($r) { return [int]$r.StatusCode }
  return 0
}

# ---- Windows: programs, tasks, rights -----------------------------------------------

function My-Name { [Security.Principal.WindowsIdentity]::GetCurrent().Name }

# Only this Windows user, the administrators and the system may look into the
# folder: it holds the key and the MT5 logins.
function Protect-Folder([string]$path) {
  $me = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
  & "$env:SystemRoot\System32\icacls.exe" $path /inheritance:r /grant:r "*${me}:(OI)(CI)F" "*S-1-5-32-544:(OI)(CI)F" "*S-1-5-18:(OI)(CI)F" | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "The rights of $path could not be set." }
}

# The MT5 terminals running from our folder: @{ path = process }.
function Get-Terminals {
  $found = @{}
  foreach ($p in @(Get-Process -Name "terminal64" -ErrorAction SilentlyContinue)) {
    $path = ""
    try { $path = $p.Path } catch { }
    if ($path -and $path.StartsWith("$Root\", [StringComparison]::OrdinalIgnoreCase)) { $found[$path.ToLowerInvariant()] = $p }
  }
  return $found
}
function Get-Terminal([string]$folder) { (Get-Terminals)[(Join-Path $folder "terminal64.exe").ToLowerInvariant()] }

function New-Settings { New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -Priority 5 }

# Windows has 768 KB for all the windows of a program that runs in the background, and 20 MB for
# those on the screen. MetaTrader 5 needs more than the 768: its charts are then not made
# ("MDI create failed" in its journal), and its Expert Advisor has nothing to run on. The setup
# asks Windows for more (the third number of SharedSection); it counts from the next start of
# Windows. Until then the terminals run on the screen of who is signed in, if somebody is.
$Heap = 4096
$HeapKey = "SYSTEM\CurrentControlSet\Control\Session Manager\SubSystems"

# The setting with that number changed and nothing else; "" when it does not look as Windows writes it.
function Edit-Heap([string]$text, [int]$size) {
  $m = [regex]::Match($text, '^(%SystemRoot%\\system32\\csrss\.exe .*\bSharedSection=\d+,\d+,)(\d+)( .*)$')
  if (-not $m.Success) { return "" }
  return $m.Groups[1].Value + $size + $m.Groups[3].Value
}
function Get-Heap {
  $key = [Microsoft.Win32.Registry]::LocalMachine.OpenSubKey($HeapKey)
  try { $text = [string]$key.GetValue("Windows", "", [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames) } finally { $key.Dispose() }
  $size = 0
  if ($text -match 'SharedSection=\d+,\d+,(\d+)') { $size = [int]$Matches[1] }
  return @{ text = $text; size = $size }
}
function Set-Heap([int]$size) {
  $old = (Get-Heap).text
  $new = Edit-Heap $old $size
  if (-not $new) { return $false }
  # Windows does not start without this line: read back, and put as it was if it is not exactly this.
  $key = [Microsoft.Win32.Registry]::LocalMachine.OpenSubKey($HeapKey, $true)
  try {
    $kind = $key.GetValueKind("Windows")
    $key.SetValue("Windows", $new, $kind)
    if ((Get-Heap).text -ceq $new -and $key.GetValueKind("Windows") -eq $kind) { return $true }
    $key.SetValue("Windows", $old, $kind)
  } finally { $key.Dispose() }
  return $false
}
function Add-Heap {
  $had = (Get-Heap).size
  if ($had -eq 0 -or $had -ge $Heap) { return }
  if (Set-Heap $Heap) { Write-Text (At "heap.txt") "$had $(Now-Ms)" } # what it was, for uninstall; and since when
}
# Is there room for MetaTrader 5's windows in the background, now?
function Test-Heap {
  if ((Get-Heap).size -lt $Heap) { return $false }
  $since = [int64](@((Read-Text (At "heap.txt")).Trim() -split " ") + "0" + "0")[1]
  $boot = [int64]((Get-CimInstance Win32_OperatingSystem).LastBootUpTime.ToUniversalTime() - (New-Object DateTime(1970, 1, 1, 0, 0, 0, [DateTimeKind]::Utc))).TotalMilliseconds
  return ($boot -gt $since)
}
# Is this Windows user signed in (a remote desktop that was only closed counts)?
function Test-SignedIn {
  foreach ($p in @(Get-CimInstance Win32_Process -Filter "Name='explorer.exe'")) {
    if ($p.SessionId -eq 0) { continue }
    $o = Invoke-CimMethod -InputObject $p -MethodName GetOwner -ErrorAction SilentlyContinue
    if ($o -and "$($o.Domain)\$($o.User)" -eq (My-Name)) { return $true }
  }
  return $false
}
# On the screen: when that was asked for, or when the background has no room. Never without
# somebody signed in: Windows would not start it at all.
function Use-Screen([bool]$asked, [bool]$blind) {
  if (-not $asked -and -not $blind -and (Test-Heap)) { return $false }
  return (Test-SignedIn)
}

# One account's MT5 as a task of its own: it runs whether somebody is signed in
# to Windows or not (S4U: Windows keeps no password for it), and closing the
# remote desktop does not close it. 'desktop': on the screen of who is signed in.
function Start-Terminal([string]$id, [string]$folder, [string]$arguments, [bool]$desktop) {
  $action = New-ScheduledTaskAction -Execute (Join-Path $folder "terminal64.exe") -Argument $arguments -WorkingDirectory $folder
  $how = "S4U"
  if ($desktop) { $how = "Interactive" }
  $principal = New-ScheduledTaskPrincipal -UserId (My-Name) -LogonType $how -RunLevel Limited
  Register-ScheduledTask -TaskPath $TaskPath -TaskName "MT5 $id" -Action $action -Principal $principal -Settings (New-Settings) -Force | Out-Null
  Start-ScheduledTask -TaskPath $TaskPath -TaskName "MT5 $id"
}
function Remove-Task([string]$name) { Unregister-ScheduledTask -TaskPath $TaskPath -TaskName $name -Confirm:$false -ErrorAction SilentlyContinue }

function Start-Program([string]$exe, [string]$arguments, [string]$folder) {
  $p = Start-Process -FilePath $exe -ArgumentList $arguments -WorkingDirectory $folder -WindowStyle Hidden -PassThru
  [void]$p.Handle # without this Windows PowerShell does not know the exit code later
  return $p
}

# This program again, for one account: what takes long never holds up the alerts of the others.
function Start-Worker([string]$job, [string]$id) {
  Start-Program $PowerShell "-NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$(At 'apexmt5.ps1')`" $job $id" $Root
}

# ---- how busy the VPS is, for the dashboard -----------------------------------------------

# Every reading is a few milliseconds' work, at most every 10 seconds: it never holds up an alert.
# One that Windows does not give is left out ($null), and never stops the program.
function Try-Get([scriptblock]$read) { try { & $read } catch { $null } }
function To-Ms([DateTime]$time) { [int64]($time.ToUniversalTime() - (New-Object DateTime(1970, 1, 1, 0, 0, 0, [DateTimeKind]::Utc))).TotalMilliseconds }

# The time the processors were busy and the time that went by, both since Windows started.
function Get-Busy {
  if (-not ("Apex.Clock" -as [type])) { Add-Type -Namespace Apex -Name Clock -MemberDefinition '[DllImport("kernel32.dll")] public static extern bool GetSystemTimes(out long idle, out long kernel, out long user);' }
  [int64]$idle = 0; [int64]$kernel = 0; [int64]$user = 0
  if (-not [Apex.Clock]::GetSystemTimes([ref]$idle, [ref]$kernel, [ref]$user)) { throw "GetSystemTimes" }
  return @{ all = $kernel + $user; busy = $kernel + $user - $idle } # (Windows counts the idle time as the kernel's)
}

# What the network cards brought in and sent out since Windows started, in bytes.
function Get-Traffic {
  $all = @{ in = [int64]0; out = [int64]0 }
  foreach ($card in [Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces()) {
    if ([string]$card.OperationalStatus -ne "Up" -or @("Loopback", "Tunnel") -contains [string]$card.NetworkInterfaceType) { continue }
    $n = $card.GetIPv4Statistics()
    $all.in += $n.BytesReceived
    $all.out += $n.BytesSent
  }
  return $all
}

$script:machine = $null
$script:machineAt = [int64]0
$script:fixed = $null # what does not change while this program runs
$script:busy = $null
$script:noClock = $false
$script:traffic = $null
$script:slowCpu = @{ at = [int64]0; pct = 0 }
function Get-Machine {
  if ($script:machine -and (Now-Ms) - $script:machineAt -lt 10000) { return $script:machine }
  $os = Get-CimInstance Win32_OperatingSystem
  if (-not $script:fixed) {
    $script:fixed = @{ cpuName = [string](Try-Get { @(Get-CimInstance Win32_Processor)[0].Name }); bootAt = (Try-Get { To-Ms $os.LastBootUpTime }) }
  }
  $at = Now-Ms
  $drive = New-Object IO.DriveInfo($Root.Substring(0, 1))
  $m = @{
    name = $env:COMPUTERNAME; os = [string]$os.Caption; cpus = [Environment]::ProcessorCount; cpuPct = 0; cpuName = $script:fixed.cpuName.Trim(); bootAt = $script:fixed.bootAt
    ramMb = [int]($os.TotalVisibleMemorySize / 1024); freeRamMb = [int]($os.FreePhysicalMemory / 1024)
    swapMb = (Try-Get { [int]($os.SizeStoredInPagingFiles / 1024) }); freeSwapMb = (Try-Get { [int]($os.FreeSpaceInPagingFiles / 1024) })
    diskGb = [math]::Round($drive.TotalSize / 1GB, 1); freeDiskGb = [math]::Round($drive.AvailableFreeSpace / 1GB, 1)
    processes = (Try-Get { [int]$os.NumberOfProcesses })
    restartNeeded = [bool](Test-Path -LiteralPath "HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\WindowsUpdate\Auto Update\RebootRequired")
  }
  # The processors since the last reading; the first time, and where that cannot be had, as Windows sees them (once a minute: it takes a second).
  $busy = $null
  if (-not $script:noClock) {
    $busy = Try-Get { Get-Busy }
    if (-not $busy) { $script:noClock = $true } # not tried again: making it takes a second each time
  }
  if ($busy -and $script:busy -and $busy.all -gt $script:busy.all) {
    $m.cpuPct = [math]::Round([math]::Max(0, 100 * ($busy.busy - $script:busy.busy) / ($busy.all - $script:busy.all)), 1)
  } else {
    if ($at - $script:slowCpu.at -gt 60000) { $script:slowCpu = @{ at = $at; pct = [int](Try-Get { (@(Get-CimInstance Win32_Processor) | Measure-Object -Property LoadPercentage -Average).Average }) } }
    $m.cpuPct = $script:slowCpu.pct
  }
  $script:busy = $busy
  $traffic = Try-Get { Get-Traffic }
  if ($traffic) {
    $m.inBytes = $traffic.in
    $m.outBytes = $traffic.out
    $had = $script:traffic
    if ($had -and $at -gt $had.at -and $traffic.in -ge $had.in -and $traffic.out -ge $had.out) {
      $m.inBps = [int64](1000 * ($traffic.in - $had.in) / ($at - $had.at))
      $m.outBps = [int64](1000 * ($traffic.out - $had.out) / ($at - $had.at))
    }
    $script:traffic = @{ at = $at; in = $traffic.in; out = $traffic.out }
  }
  $script:machine = $m
  $script:machineAt = Now-Ms
  return $m
}

# What one account's MetaTrader 5 takes: its memory, its share of all the processors, since when it runs, and whether on the screen.
$script:usage = @{}
function Get-Usage([string]$id, $process) {
  $had = $script:usage[$id]
  $at = Now-Ms
  if ($had -and $had.pid -eq $process.Id -and $at - $had.at -lt 10000) { return $had.told }
  $spent = Try-Get { $process.TotalProcessorTime.TotalMilliseconds }
  $told = @{ ramMb = (Try-Get { [int]($process.WorkingSet64 / 1MB) }); since = (Try-Get { To-Ms $process.StartTime }); screen = (Try-Get { $process.SessionId -ne 0 }) }
  if ($had -and $had.pid -eq $process.Id -and $null -ne $spent -and $null -ne $had.spent) { $told.cpuPct = [math]::Round([math]::Max(0, 100 * ($spent - $had.spent) / ($at - $had.at) / [Environment]::ProcessorCount), 1) }
  $script:usage[$id] = @{ pid = $process.Id; at = $at; spent = $spent; told = $told }
  return $told
}

# This program itself: since when it runs, its memory, and how long the website took to answer it last.
$script:began = Now-Ms
$script:answerMs = $null
function Get-Agent { @{ since = $script:began; ramMb = (Try-Get { [int]([Diagnostics.Process]::GetCurrentProcess().WorkingSet64 / 1MB) }); answerMs = $script:answerMs; commands = @{ on = (Test-Orders); folder = (Get-OrderFolder) } } }

# ---- commands from the dashboard -----------------------------------------------------------

# The admin dashboard's VPS page sends one command at a time (it asks for the admin password once
# more first). It runs in a PowerShell of its own, with this program's rights, under a task of its
# own: the alerts never wait for it, and it goes on when this program is started again (also when it
# is the setup itself). In C:\ApexMT5\command: the command, how it stands, and what it writes.
# None is ever run on a VPS where they are switched off: apexmt5.cmd commands off
$OrderKeep = 60000 # of what a command writes, its end is sent
$script:order = $null # how the last one stands, as last read
$script:orderTold = "" # and as the website was last told

function Order-At([string]$name) { Join-Path (At "command") $name }
function Test-Orders { (Read-Text (At "commands.txt")).Trim() -ne "off" }

# Where the next one starts: where the last one ended.
function Get-OrderFolder {
  $folder = (Read-Text (Order-At "folder.txt")).Trim()
  if ($folder -and (Test-Path -LiteralPath $folder -PathType Container)) { return $folder }
  if ($env:USERPROFILE -and (Test-Path -LiteralPath $env:USERPROFILE)) { return $env:USERPROFILE }
  return $Root
}

# { id, state (starting, running, done, stopped, timeout, lost, failed), at, began, ended, code, worker, note, seconds }
function Get-Order {
  $all = @{ id = ""; state = ""; at = [int64]0; began = [int64]0; ended = [int64]0; code = $null; worker = 0; note = ""; seconds = 600 }
  for ($i = 0; $i -lt 5; $i++) {
    $s = $null
    $text = Read-Text (Order-At "state.json")
    if ($text) { try { $s = $text | ConvertFrom-Json } catch { } }
    if ($s) {
      foreach ($p in $s.PSObject.Properties) { if ($all.ContainsKey($p.Name)) { $all[$p.Name] = $p.Value } }
      $script:order = $all
      return $all
    }
    if (-not $script:order) { return $all }
    Start-Sleep -Milliseconds 20 # (it is being replaced this very moment)
  }
  return $script:order
}
function Set-Order([hashtable]$change) {
  $s = Get-Order
  foreach ($k in $change.Keys) { $s[$k] = $change[$k] }
  Write-Text (Order-At "state.json") ($s | ConvertTo-Json -Compress)
  $script:order = $s
}

# Is the one that runs it still there? (After a restart of Windows its number may be another program's.)
function Test-OrderAlive([hashtable]$o) {
  if ($o.state -eq "starting") { return ((Now-Ms) - [int64]$o.at -lt 60000) }
  if ($o.state -ne "running") { return $false }
  $p = Get-Process -Id ([int]$o.worker) -ErrorAction SilentlyContinue
  return [bool]($p -and $p.ProcessName -match "^(powershell|pwsh)$" -and (To-Ms $p.StartTime) -le [int64]$o.began)
}

# How it stands, for the website; what it wrote only when that changed ('mark').
function Get-OrderReport {
  $o = Get-Order
  if (-not $o.id) { return $null }
  if (@("starting", "running") -contains $o.state -and -not (Test-OrderAlive $o)) {
    $o = Get-Order # it may have ended this moment
    if ($o.state -eq "starting") { Set-Order @{ state = "failed"; ended = Now-Ms; note = "Windows did not start it." } }
    elseif ($o.state -eq "running") { Set-Order @{ state = "lost"; ended = Now-Ms } }
    $o = Get-Order
  }
  $said = @{ id = $o.id; state = $o.state; code = $o.code; began = $o.began; ended = $o.ended; note = $o.note }
  $keep = $OrderKeep
  if ($o.state -eq "running") { $keep = 20000 }
  $file = Order-At "output.txt"
  $text = Read-Text $file "utf-8" $keep
  $cut = (Test-Path -LiteralPath $file) -and (Get-Item -LiteralPath $file).Length -gt $keep
  if ($cut) { $text = $text.Substring($text.IndexOf("`n") + 1) } # from the start of a line
  $mark = "$($o.id)|$($o.state)|$text"
  if ($mark -cne $script:orderTold) { $said.output = $text; $said.cut = $cut; $said.mark = $mark }
  return $said
}

function Start-Order($asked) {
  $id = [string]$asked.id
  if ($id -notmatch '^[a-z0-9-]{8,40}$') { return }
  $had = Get-Order
  if ($had.id -eq $id -or (Test-OrderAlive $had)) { return } # never the same one twice, and one at a time
  New-Folder (At "command")
  foreach ($name in "output.txt", "stop.txt", "command.ps1") { Remove-Item -LiteralPath (Order-At $name) -Force -ErrorAction SilentlyContinue }
  $script:orderTold = ""
  Set-Order @{ id = $id; state = "starting"; at = Now-Ms; began = 0; ended = 0; code = $null; worker = 0; note = ""; seconds = [math]::Max(5, [math]::Min(3600, [int]$asked.seconds)) }
  try {
    if (-not (Test-Orders)) { throw "Commands are switched off on this VPS." }
    [IO.File]::WriteAllText((Order-At "command.ps1"), [string]$asked.text, (New-Object System.Text.UTF8Encoding($true))) # (with the mark by which PowerShell 5.1 knows UTF-8)
    if (-not (Get-ScheduledTask -TaskPath $TaskPath -TaskName "Command" -ErrorAction SilentlyContinue)) {
      $action = New-ScheduledTaskAction -Execute $PowerShell -Argument "-NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$(At 'apexmt5.ps1')`" work-command" -WorkingDirectory $Root
      $principal = New-ScheduledTaskPrincipal -UserId (My-Name) -LogonType S4U -RunLevel Highest
      Register-ScheduledTask -TaskPath $TaskPath -TaskName "Command" -Action $action -Principal $principal -Settings (New-Settings) -Force | Out-Null
    }
    Start-ScheduledTask -TaskPath $TaskPath -TaskName "Command"
    Say "A command from the dashboard is started ($id)." # never what it is
  } catch {
    Set-Order @{ state = "failed"; ended = Now-Ms; note = $_.Exception.Message }
    Remove-Item -LiteralPath (Order-At "command.ps1") -Force -ErrorAction SilentlyContinue
  }
}
function Stop-Order([string]$id) { if ($id -and (Get-Order).id -eq $id) { Write-Text (Order-At "stop.txt") $id } }

# What runs it: everything it writes, errors too, as lines of text in the order they come.
$OrderRunner = @'
$ErrorActionPreference = "Continue"
$ProgressPreference = "SilentlyContinue"
$apexFile = New-Object System.IO.FileStream((Join-Path $PSScriptRoot "output.txt"), [IO.FileMode]::Create, [IO.FileAccess]::Write, ([IO.FileShare]::ReadWrite -bor [IO.FileShare]::Delete))
$apexOut = New-Object System.IO.StreamWriter($apexFile, (New-Object System.Text.UTF8Encoding($false)))
$apexOut.AutoFlush = $true
$apexBad = 0
$global:LASTEXITCODE = 0
try {
  & (Join-Path $PSScriptRoot "command.ps1") *>&1 | ForEach-Object {
    if ($_ -is [Management.Automation.ErrorRecord] -and $_.FullyQualifiedErrorId -like "NativeCommandError*") { $_.Exception.Message }
    else { if ($_ -is [Management.Automation.ErrorRecord]) { $apexBad = 1 }; $_ }
  } | Out-String -Stream -Width 160 | ForEach-Object { if ($apexFile.Length -lt 5MB) { $apexOut.WriteLine($_.TrimEnd()) } }
} catch {
  $apexBad = 1
  $apexOut.WriteLine(($_ | Out-String -Width 160).TrimEnd())
}
$apexOut.Dispose()
[IO.File]::WriteAllText((Join-Path $PSScriptRoot "folder.txt"), (Get-Location -PSProvider FileSystem).ProviderPath)
if ($global:LASTEXITCODE) { exit $global:LASTEXITCODE }
exit $apexBad
'@

# The task "Command": starts it, stops it when that is asked or its time is up, and writes down how it ended.
function Invoke-Order {
  $o = Get-Order
  if ($o.state -ne "starting") { return }
  $command = Order-At "command.ps1"
  try {
    if ((Read-Text (Order-At "stop.txt")).Trim() -eq $o.id) { Set-Order @{ state = "stopped"; ended = Now-Ms }; return }
    Write-Text (Order-At "run.ps1") $OrderRunner
    $how = New-Object System.Diagnostics.ProcessStartInfo($PowerShell, "-NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$(Order-At 'run.ps1')`"")
    $how.WorkingDirectory = Get-OrderFolder
    $how.UseShellExecute = $false
    $how.CreateNoWindow = $true
    $how.RedirectStandardInput = $true # closed at once: what waits for an answer gets none, instead of waiting for ever
    $began = Now-Ms
    Set-Order @{ state = "running"; began = $began; worker = $PID }
    $p = [Diagnostics.Process]::Start($how)
    $p.StandardInput.Close()
    $end = "done"
    while (-not $p.WaitForExit(200)) {
      if ((Read-Text (Order-At "stop.txt")).Trim() -eq $o.id) { $end = "stopped" } elseif ((Now-Ms) - $began -gt 1000 * [int]$o.seconds) { $end = "timeout" } else { continue }
      Stop-Tree $p
      [void]$p.WaitForExit(10000)
      break
    }
    $code = $null
    if ($end -eq "done") { $code = $p.ExitCode }
    Set-Order @{ state = $end; ended = Now-Ms; code = $code }
  } catch {
    Set-Order @{ state = "failed"; ended = Now-Ms; note = $_.Exception.Message }
  } finally {
    Remove-Item -LiteralPath $command -Force -ErrorAction SilentlyContinue # it may hold a password
  }
}
# A program with everything it has started.
function Stop-Tree($process) { & "$env:SystemRoot\System32\taskkill.exe" /PID $process.Id /T /F | Out-Null }

# ---- MetaTrader 5: the copy the accounts' own are made from ------------------------------

# Only a program signed by MetaQuotes is ever run.
function Test-Signed([string]$file) {
  $s = Get-AuthenticodeSignature -LiteralPath $file
  return ($s.Status -eq "Valid" -and $s.SignerCertificate.Subject -match "MetaQuotes")
}

function Get-Installer([string]$link, [string]$file) {
  Invoke-WebRequest -Uri $link -OutFile $file -UseBasicParsing -TimeoutSec 300
  if (-not (Test-Signed $file)) { Remove-Item -LiteralPath $file -Force; throw "The MetaTrader 5 installer is not signed by MetaQuotes: not used ($link)." }
}

# The folder of the installed MT5: the plain one, or a broker's own (which knows
# the broker's servers). Installed when it is not there yet.
function Get-Base([string]$link) {
  $script:base = ""
  if (-not (Use-Lock "base" 1200 { $script:base = Install-Base $link })) { throw "MetaTrader 5 is still being installed by another window." }
  return $script:base
}
function Install-Base([string]$link) {
  if (-not $link) { $link = $PlainMt5 }
  if ($link -notmatch '^https://download\.mql5\.com/cdn/web/[A-Za-z0-9._-]+/mt5/([A-Za-z0-9._-]+)\.exe$') { throw "This is not a MetaTrader 5 link: $link" }
  $name = $Matches[1].ToLowerInvariant()
  $base = Join-Path (At "base") $name
  if (Test-Path -LiteralPath (Join-Path $base "ready.txt")) { return $base }
  New-Folder (At "base")
  $setup = Join-Path (At "base") "$name.exe"
  Say "Downloading MetaTrader 5 ($name)."
  Get-Installer $link $setup
  Say "Installing MetaTrader 5 (this takes a few minutes)."
  $p = Start-Program $setup "/auto /path:`"$base`"" (At "base")
  $until = (Get-Date).AddMinutes(15)
  $exes = @("terminal64.exe", "MetaEditor64.exe") | ForEach-Object { Join-Path $base $_ }
  while (@($exes | Where-Object { -not (Test-Path -LiteralPath $_) }).Count -or -not $p.HasExited) {
    if ((Get-Date) -gt $until) { try { $p.Kill() } catch { }; throw "The MetaTrader 5 installer did not finish in 15 minutes." }
    if ($p.HasExited -and $p.ExitCode -ne 0 -and @($exes | Where-Object { -not (Test-Path -LiteralPath $_) }).Count) { throw "The MetaTrader 5 installer stopped (code $($p.ExitCode))." }
    # The installer opens the terminal when it is done, and may wait for it.
    if (-not @($exes | Where-Object { -not (Test-Path -LiteralPath $_) }).Count) { Stop-Terminal $base }
    Start-Sleep -Seconds 2
  }
  Stop-Terminal $base
  Initialize-Base $base
  Remove-Item -LiteralPath $setup -Force -ErrorAction SilentlyContinue
  return $base
}

# Its first start unpacks the library the EA is compiled with.
function Initialize-Base([string]$base) {
  Say "Preparing MetaTrader 5."
  $library = Join-Path $base "MQL5\Include\Trade\Trade.mqh"
  Start-Program (Join-Path $base "terminal64.exe") "/portable" $base | Out-Null
  $until = (Get-Date).AddMinutes(4)
  while (-not (Test-Path -LiteralPath $library)) {
    if ((Get-Date) -gt $until) { Stop-Terminal $base; throw "MetaTrader 5 did not unpack its library at its first start." }
    Start-Sleep -Seconds 1
  }
  Start-Sleep -Seconds 8 # the rest of it
  Stop-Terminal $base
  Write-Text (Join-Path $base "ready.txt") "yes"
}

# An MT5 is closed by its EA when there is one (its global variables are saved), else by Windows.
function Stop-Terminal([string]$folder) {
  $p = Get-Terminal $folder
  if (-not $p) { return }
  $files = Join-Path $folder "MQL5\Files\apex"
  if (Test-Path -LiteralPath (Join-Path $files "status.txt")) {
    Write-Text (Join-Path $files "stop.txt") "1"
    for ($i = 0; $i -lt 25 -and (Get-Terminal $folder); $i++) { Start-Sleep -Seconds 1 }
    Remove-Item -LiteralPath (Join-Path $files "stop.txt") -Force -ErrorAction SilentlyContinue
  }
  $p = Get-Terminal $folder
  if ($p) { Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue }
  for ($i = 0; $i -lt 20 -and (Get-Terminal $folder); $i++) { Start-Sleep -Milliseconds 500 }
}

# How MetaEditor and MetaTrader 5 are called. They read their command line themselves, and
# do not know an option that begins with a quotation mark ("/compile:C:\..."): MetaEditor
# then ends without a word, and the terminal starts without the login. So there are no
# quotation marks at all, and none are needed: no path here has a space (Test-Id, Install-Base).
function Editor-Words([string]$mq5, [string]$log) { "/portable /compile:$mq5 /log:$log" }
function Terminal-Words([string]$ini) { "/portable /config:$ini" }

# Compiled in the installed MT5's folder; the finished program is given to the account's.
function Build-Program([string]$base, [string]$id, [string]$source, [string]$folder) {
  $work = Join-Path $base "MQL5\Experts\Apex"
  New-Folder $work
  $mq5 = Join-Path $work "$id.mq5"
  $ex5 = Join-Path $work "$id.ex5"
  $log = Join-Path $work "$id.log"
  foreach ($f in @($ex5, $log)) { Remove-Item -LiteralPath $f -Force -ErrorAction SilentlyContinue }
  [IO.File]::WriteAllText($mq5, $source, $Utf8)
  $p = Start-Program (Join-Path $base "MetaEditor64.exe") (Editor-Words $mq5 $log) $base
  if (-not $p.WaitForExit(180000)) { try { $p.Kill() } catch { }; throw "MetaEditor did not finish." }
  # With an error in it there is no .ex5.
  if (-not (Test-Path -LiteralPath $ex5)) {
    $said = Read-Text $log "utf-16"
    $wrong = @($said -split "`r?`n" | Where-Object { $_ -match " error |^Result" } | Select-Object -First 1)
    if (-not $wrong.Count) { $wrong = @("MetaEditor ended without a word (code $($p.ExitCode)).") }
    throw "The program did not compile. $($wrong[0])"
  }
  $to = Join-Path $folder "MQL5\Experts\Apex"
  New-Folder $to
  Copy-Item -LiteralPath $ex5 -Destination (Join-Path $to "Bridge.ex5") -Force
}

# ---- one account's MT5 (the worker) ------------------------------------------------------

function Copy-Base([string]$base, [string]$folder) {
  New-Folder $folder
  # The editor and the tester are used from (or not at all in) the installed one.
  foreach ($item in Get-ChildItem -LiteralPath $base -Force) {
    if (@("MetaEditor64.exe", "metatester64.exe", "uninstall.exe", "ready.txt", "logs", "Tester") -contains $item.Name) { continue }
    Copy-Item -LiteralPath $item.FullName -Destination $folder -Recurse -Force
  }
  $others = Join-Path $folder "MQL5\Experts\Apex"
  if (Test-Path -LiteralPath $others) { Remove-Item -LiteralPath $others -Recurse -Force }
}

# The markets to open the EA's chart on, one at each try: it runs on any chart, but this
# broker must have the market. "": the first chart MT5 opens by itself.
function Chart-Of([int]$try, [string]$known, [string]$suffix) {
  $list = @(@($known, "EURUSD$suffix", "EURUSD", "", "XAUUSD$suffix", "EURUSDm", "GOLD") | Select-Object -Unique)
  if (-not $known) { $list = @($list | Where-Object { $_ -ne "" }) + @("") }
  return $list[$try % $list.Count]
}

function Start-Account([string]$id, [bool]$desktop) {
  if (-not (Use-Lock "account-$id" 5 { Start-Mt5 $id $desktop })) { Say "${id}: it is being started already." }
}
function Start-Mt5([string]$id, [bool]$desktop) {
  $folder = Mt5-Of $id
  $was = Get-State $id
  $ini = Join-Path (Home-Of $id) "start.ini"
  $ready = $false
  $rev = ""
  try {
    $machine = Get-Machine
    if (-not (Get-Terminal $folder)) {
      if ($machine.freeRamMb -lt 400) { throw "The VPS has only $($machine.freeRamMb) MB of memory free: another MetaTrader 5 would slow down or stop the ones running. Use a VPS with more memory." }
      if ($machine.freeDiskGb -lt 1) { throw "The VPS's disk is full ($($machine.freeDiskGb) GB free)." }
    }
    Set-State $id @{ state = "installing"; error = "" }
    try { $a = Ask-Site @{ ask = "start"; id = $id } } catch {
      # The website is down (say, after the VPS restarted): MT5 is started as it was, with the login it remembers.
      if (((Refusal $_) -ne 0 -and (Refusal $_) -lt 500) -or -not $was.built) { throw }
      $a = $null
    }
    if ($a) { $rev = [string]$a.rev } else { $rev = [string]$was.built }
    $base = ""
    if ($a) { $base = Get-Base ([string]$a.installer) }
    if ($a -and (-not (Test-Path -LiteralPath (Join-Path $folder "terminal64.exe")) -or $was.installer -ne [string]$a.installer)) {
      Stop-Terminal $folder
      Copy-Base $base $folder
      Set-State $id @{ installer = [string]$a.installer; built = ""; tries = 0; blind = $false }
      $was.tries = 0
      $was.blind = $false
    }
    # Made while the old one still runs; then changed over in a few seconds.
    if ($a -and (Get-State $id).built -ne $rev) {
      Set-State $id @{ state = "compiling" }
      $made = Join-Path (Home-Of $id) "made"
      Build-Program $base $id ([string]$a.source) $made
      Stop-Terminal $folder
      New-Folder (Join-Path $folder "MQL5\Experts\Apex")
      Copy-Item -LiteralPath (Join-Path $made "MQL5\Experts\Apex\Bridge.ex5") -Destination (Join-Path $folder "MQL5\Experts\Apex\Bridge.ex5") -Force
      Remove-Item -LiteralPath $made -Recurse -Force
      Set-State $id @{ built = $rev }
    }
    Stop-Terminal $folder
    Set-State $id @{ state = "starting" }
    $files = Files-Of $id
    New-Folder $files
    foreach ($f in @("status.txt", "stop.txt")) { Remove-Item -LiteralPath (Join-Path $files $f) -Force -ErrorAction SilentlyContinue }
    $known = [string]$was.chart
    $suffix = ""
    $lines = @("[Common]")
    if ($a) {
      if ($a.chart) { $known = [string]$a.chart }
      $suffix = [string]$a.suffix
      $lines += @("Login=$($a.login)", "Server=$($a.server)", "Password=$($a.password)", "KeepPrivate=1")
    }
    $chart = Chart-Of ([int]$was.tries) $known $suffix
    $lines += @("NewsEnable=0", "[Charts]", "MaxBars=5000", "[Experts]", "AllowLiveTrading=1", "AllowDllImport=0", "Enabled=1", "Account=0", "Profile=0", "[StartUp]", "Expert=Apex\Bridge")
    if ($chart) { $lines += "Symbol=$chart" }
    $lines += "Period=M1"
    [IO.File]::WriteAllText($ini, (($lines -join "`r`n") + "`r`n"), [Text.Encoding]::Unicode)
    $screen = Use-Screen $desktop ([bool]$was.blind)
    $script:notes.Remove($id)
    $began = (Get-Date).AddSeconds(-2).ToString("HH:mm:ss")
    Start-Terminal $id $folder (Terminal-Words $ini) $screen
    # The EA writes its first status within seconds; the terminal has read the login by then.
    $refused = 0
    for ($i = 0; $i -lt 90 -and -not $ready -and $refused -lt 3; $i++) {
      Start-Sleep -Seconds 1
      $ready = ((Read-Text (Join-Path $files "status.txt")) -match "^S\|$rev\|")
      # Refused its charts: ten seconds more, for the one of the EA, then no more waiting.
      if (-not $screen -and $i % 5 -eq 4 -and (Test-Blind $id $began)) { $refused++ }
    }
    if (-not $ready) {
      $gone = -not (Get-Terminal $folder)
      if (-not $gone) { Stop-Terminal $folder }
      if (-not $screen -and (Test-Blind $id $began)) {
        Set-State $id @{ blind = $true }
        $do = "Sign in to the VPS once and leave it signed in (closing the remote desktop is fine)"
        if (-not (Test-Heap)) { $do = "Restart the VPS once, or sign in to it" }
        if (Test-SignedIn) { $do = "It is started on the VPS's screen instead" }
        throw "Windows gave MetaTrader 5 no room for its charts in the background. $do."
      }
      if ($gone) { throw "MetaTrader 5 closed again at once." }
      $note = Get-Note $id
      if ($note) { $note = " MetaTrader 5 says: $note" }
      throw "MetaTrader 5 started, but its Expert Advisor did not (chart $chart). It is tried again.$note"
    }
    Set-State $id @{ state = "running"; error = ""; rev = $rev; chart = $known }
    Say "${id}: running ($rev)."
  } catch {
    $code = Refusal $_
    $why = $_.Exception.Message
    if ($code -eq 404) { $why = "The website does not run this account any more." }
    Set-State $id @{ state = "failed"; error = $why; rev = $rev; tries = ([int]$was.tries + 1) }
    Say "${id}: $why"
  } finally {
    Remove-Item -LiteralPath $ini -Force -ErrorAction SilentlyContinue # it holds the password
  }
}

function Remove-Account([string]$id) { [void](Use-Lock "account-$id" 60 { Remove-Mt5 $id }) }
function Remove-Mt5([string]$id) {
  Say "${id}: removed on the website; its MetaTrader 5 is taken away."
  Stop-Terminal (Mt5-Of $id)
  Remove-Task "MT5 $id"
  for ($i = 0; $i -lt 10 -and (Test-Path -LiteralPath (Home-Of $id)); $i++) {
    try { Remove-Item -LiteralPath (Home-Of $id) -Recurse -Force } catch { Start-Sleep -Seconds 1 }
  }
}

# ---- the program that always runs ----------------------------------------------------------

$Working = @("installing", "compiling", "starting")
$script:wanted = @{} # what the website wants: account -> the program (rev) it is to run
$script:wantedText = ""
$script:told = @{} # what it was told last, per account
$script:full = @{} # accounts whose messages it does not have
$script:missing = @{} # accounts it has stopped naming: since when
$script:worker = $null # @{ id; process; at }
$script:problem = ""
$script:notes = @{}

function Test-Id([string]$id) { $id -match '^[a-z0-9][a-z0-9._-]{0,39}$' -and $id -notmatch '\.\.' }
function Get-Ids { @(Get-ChildItem -LiteralPath (At "accounts") -Directory -ErrorAction SilentlyContinue | ForEach-Object { $_.Name } | Where-Object { Test-Id $_ }) }

# Did Windows refuse the terminal its chart windows, since that time of today?
function Test-Blind([string]$id, [string]$since) {
  $log = Join-Path (Mt5-Of $id) ("logs\{0:yyyyMMdd}.log" -f (Get-Date))
  foreach ($line in (Read-Text $log "utf-16" 65536) -split "`r?`n") {
    $f = $line -split "`t"
    if ($f.Count -ge 5 -and $f[4] -match "^MDI create failed" -and $f[2] -ge $since) { return $true }
  }
  return $false
}

# The terminal's own words about a sign-in that failed ("Invalid account"), from its journal.
function Get-Note([string]$id) {
  $had = $script:notes[$id]
  if ($had -and (Now-Ms) - $had.at -lt 15000) { return $had.text }
  $log = Join-Path (Mt5-Of $id) ("logs\{0:yyyyMMdd}.log" -f (Get-Date))
  $line = @((Read-Text $log "utf-16" 16384) -split "`r?`n" | Where-Object { $_ -match "failed|not found|invalid|no connection|lost" -and $_ -notmatch "MQL5\.community|`t(Window|Document|Charts)`t|open chart" } | Select-Object -Last 1)
  $text = ""
  if ($line.Count) { $text = ([string]$line[0] -split "`t")[-1] }
  $script:notes[$id] = @{ at = Now-Ms; text = $text }
  return $text
}

function Get-Report([hashtable]$running) {
  $all = @{}
  foreach ($id in @(@($script:wanted.Keys) + @(Get-Ids) | Select-Object -Unique)) {
    $s = Get-State $id
    $one = @{ state = $s.state; error = $s.error }
    if ($s.state -eq "running") {
      $process = $running[(Join-Path (Mt5-Of $id) "terminal64.exe").ToLowerInvariant()]
      if ($process) { $one.usage = Get-Usage $id $process } else { $one.state = "stopped" }
      $text = (Read-Text (Join-Path (Files-Of $id) "status.txt")) -replace "`r", ""
      if ($text -match "^S\|") {
        $f = ($text -split "`n")[0] -split "\|"
        if ($f.Count -ge 13 -and ($f[12] -eq "offline" -or $f[12] -eq "login")) { $one.note = Get-Note $id }
        # Its messages only when there are new ones; its figures every 10 seconds.
        $words = (($text -split "`n") | Where-Object { $_ -match "^L\|" }) -join "`n"
        $mark = "$($f[14])$words"
        $had = $script:told[$id]
        if (-not $had -or $had.mark -ne $mark -or ($script:full[$id] -and $words)) { $one.status = $text; $one.mark = $mark }
        elseif ((Now-Ms) - $had.at -gt 10000) { $one.status = (($text -split "`n") | Where-Object { $_ -notmatch "^L\|" }) -join "`n"; $one.mark = $mark }
      }
    }
    $all[$id] = $one
  }
  return $all
}

# What an account needs now: "" (nothing), "start" or "remove".
function Get-Need([string]$id, [hashtable]$running) {
  $w = $script:wanted[$id]
  if (-not $w) {
    # Not on the website any more: only when it has said so for two minutes on end.
    $since = $script:missing[$id]
    if ($since -and (Now-Ms) - $since -gt 120000) { return "remove" }
    return ""
  }
  $s = Get-State $id
  $age = (Now-Ms) - [int64]$s.at
  if ($Working -contains $s.state -and $age -lt 180000) { return "" } # started by hand (show, restart)
  if ($s.state -eq "failed" -and $s.rev -eq $w) {
    # Tried again after 1, 2, 4 and so on, at most 15 minutes.
    if ($age -lt 60000 * [math]::Min(15, [math]::Pow(2, [math]::Max(0, [int]$s.tries - 1)))) { return "" }
    return "start"
  }
  if ($s.state -ne "running" -or $s.rev -ne $w) { return "start" }
  if (-not $running[(Join-Path (Mt5-Of $id) "terminal64.exe").ToLowerInvariant()]) {
    if ($age -lt 15000) { return "" }
    return "start"
  }
  $status = Join-Path (Files-Of $id) "status.txt"
  $silent = 0
  if (Test-Path -LiteralPath $status) { $silent = ([DateTime]::UtcNow - (Get-Item -LiteralPath $status).LastWriteTimeUtc).TotalSeconds }
  if ($age -gt 180000 -and $silent -gt 180) { Say "${id}: its EA has been silent for $([int]$silent) s; started again."; return "start" }
  if ([int]$s.tries -gt 0 -and $age -gt 600000) { Set-State $id @{ tries = 0 } }
  return ""
}

function Step-Worker([hashtable]$running) {
  $w = $script:worker
  if ($w) {
    if (-not $w.process.HasExited) {
      if ((Now-Ms) - $w.at -lt 1500000) { return }
      try { $w.process.Kill() } catch { }
    }
    $script:worker = $null
    $s = Get-State $w.id
    if ((Test-Path -LiteralPath (Home-Of $w.id)) -and $Working -contains $s.state -and $w.process.ExitCode -ne 0) {
      $rev = [string]$script:wanted[$w.id]
      Set-State $w.id @{ state = "failed"; error = "It stopped in the middle ($($s.state)). It is tried again."; rev = $rev; tries = ([int]$s.tries + 1) }
    }
  }
  # First the ones that ran and stopped, then changed ones, then new ones.
  $jobs = @(foreach ($id in @(@($script:wanted.Keys) + @(Get-Ids) | Select-Object -Unique)) {
    $job = Get-Need $id $running
    if ($job) {
      $s = Get-State $id
      $order = 2
      if ($s.state -eq "running" -and $script:wanted[$id] -and $s.rev -eq $script:wanted[$id]) { $order = 0 } elseif ($s.rev) { $order = 1 }
      [pscustomobject]@{ id = $id; job = $job; order = $order }
    }
  }) | Sort-Object order, id
  if (@($jobs).Count) {
    $next = @($jobs)[0]
    $script:worker = @{ id = $next.id; at = Now-Ms; process = (Start-Worker "work-$($next.job)" $next.id) }
  }
}

function Invoke-Round {
  $running = Get-Terminals
  $report = Get-Report $running
  $send = @{}
  foreach ($id in $report.Keys) {
    $send[$id] = @{}
    foreach ($k in $report[$id].Keys) { if ($k -ne "mark") { $send[$id][$k] = $report[$id][$k] } }
  }
  $machine = Get-Machine
  $order = Try-Get { Get-OrderReport }
  $orderMark = ""
  if ($order -and $order.mark) { $orderMark = $order.mark; $order.Remove("mark") }
  $asked = [Diagnostics.Stopwatch]::StartNew()
  $answer = Ask-Site @{ ask = "work"; now = (Now-Ms); version = $Version; problem = $script:problem; machine = $machine; agent = (Get-Agent); command = $order; accounts = $send }
  $script:answerMs = [int]$asked.ElapsedMilliseconds
  $script:problem = ""
  if ($orderMark) { $script:orderTold = $orderMark }
  foreach ($id in $report.Keys) { if ($report[$id].status) { $script:told[$id] = @{ mark = $report[$id].mark; at = Now-Ms } } }
  $script:full = @{}
  $now = @{}
  foreach ($a in @($answer.accounts)) {
    if (-not $a -or -not (Test-Id ([string]$a.id))) { continue }
    $id = [string]$a.id
    $now[$id] = [string]$a.rev
    $script:full[$id] = [bool]$a.full
    $script:missing.Remove($id)
    $files = Files-Of $id
    if (Test-Path -LiteralPath $files) { Write-Text (Join-Path $files "alerts.txt") "$($a.head)|$(Now-Ms)`n$($a.lines)" }
  }
  foreach ($id in Get-Ids) { if (-not $now[$id] -and -not $script:missing[$id]) { $script:missing[$id] = Now-Ms } }
  $script:wanted = $now
  $text = $now | ConvertTo-Json -Compress
  if ($text -ne $script:wantedText) { Write-Text (At "wanted.json") $text; $script:wantedText = $text }
  Step-Worker $running
  # The admin's command, after everything that has to do with the trades.
  try {
    if ($answer.command) { Start-Order $answer.command }
    if ($answer.stop) { Stop-Order ([string]$answer.stop) }
  } catch { Say "The command from the dashboard: $($_.Exception.Message)" }
  return [math]::Max(1, [int]$answer.every)
}

function Start-Agent {
  Say "Started (version $Version)."
  $said = ""
  # What it was to run before Windows (or this program) stopped, should the website not answer now.
  $text = Read-Text (At "wanted.json")
  if ($text) { try { foreach ($p in ($text | ConvertFrom-Json).PSObject.Properties) { if (Test-Id $p.Name) { $script:wanted[$p.Name] = [string]$p.Value } } } catch { } }
  # What was under way, or had failed, is tried afresh.
  foreach ($id in Get-Ids) {
    if (($Working + "failed") -contains (Get-State $id).state) { Set-State $id @{ state = "stopped"; error = ""; tries = 0; blind = $false } }
    elseif ((Get-State $id).blind) { Set-State $id @{ blind = $false } } # Windows may have more room since
  }
  while ($true) {
    $wait = 2
    try {
      $wait = Invoke-Round
      if ($said) { Say "The website answers again."; $said = "" }
    } catch {
      $code = Refusal $_
      $why = "The website did not answer: $($_.Exception.Message)"
      if ($code -eq 401) { $why = "The website does not know this VPS's key any more: make a new one on the admin dashboard and run the setup again."; $wait = 30 }
      if ($why -ne $said) { Say $why; $said = $why }
      $script:problem = $why
      # The MT5s are looked after all the same.
      try { if ($script:wanted.Count) { Step-Worker (Get-Terminals) } } catch { }
    }
    Start-Sleep -Seconds $wait
  }
}

# ---- by hand -----------------------------------------------------------------------------

function Test-Administrator { (New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator) }

function Read-Key {
  $had = (Read-Text (At "key.txt")).Trim()
  while ($true) {
    $key = $had
    $had = ""
    if (-not $key) {
      $secret = Read-Host "Paste the VPS key from the admin dashboard (MT5 server) and press Enter" -AsSecureString
      $key = (New-Object System.Net.NetworkCredential("", $secret)).Password.Trim()
    }
    if ($key -notmatch '^[A-Za-z0-9_-]{40,60}$') { Write-Host "That is not a VPS key." -ForegroundColor Yellow; continue }
    try {
      [void](Ask-Site @{ ask = "work"; now = (Now-Ms); version = $Version; machine = (Get-Machine); accounts = @{} } $key)
      return $key
    } catch {
      if ((Refusal $_) -ne 401) { throw "The website could not be reached: $($_.Exception.Message)" }
      Write-Host "The website does not know this key." -ForegroundColor Yellow
    }
  }
}

function Install-Agent {
  if (-not (Test-Administrator)) { throw "Open PowerShell with 'Run as administrator' and run the command again." }
  if (-not [Environment]::Is64BitOperatingSystem -or [Environment]::OSVersion.Version.Major -lt 10) { throw "MetaTrader 5 needs a 64-bit Windows 10, Windows Server 2016 or newer." }
  Protect-Folder $Root
  $key = Read-Key
  [IO.File]::WriteAllText((At "key.txt"), $key, $Utf8)
  [IO.File]::WriteAllText((At "apexmt5.cmd"), "@powershell.exe -NoProfile -ExecutionPolicy Bypass -File `"%~dp0apexmt5.ps1`" %*`r`n", [Text.Encoding]::ASCII)
  New-Folder (At "accounts")
  [void](Get-Base "")
  Add-Heap
  Remove-Item -LiteralPath (At "desktop.txt") -Force -ErrorAction SilentlyContinue # the program chooses
  Stop-ScheduledTask -TaskPath $TaskPath -TaskName "Agent" -ErrorAction SilentlyContinue
  $action = New-ScheduledTaskAction -Execute $PowerShell -Argument "-NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$(At 'apexmt5.ps1')`" run" -WorkingDirectory $Root
  # At the start of Windows; and every 5 minutes, should it ever have stopped (it is never started twice).
  $triggers = @((New-ScheduledTaskTrigger -AtStartup), (New-ScheduledTaskTrigger -Once -At (Get-Date) -RepetitionInterval (New-TimeSpan -Minutes 5)))
  $principal = New-ScheduledTaskPrincipal -UserId (My-Name) -LogonType S4U -RunLevel Highest
  Register-ScheduledTask -TaskPath $TaskPath -TaskName "Agent" -Action $action -Trigger $triggers -Principal $principal -Settings (New-Settings) -Force | Out-Null
  Start-ScheduledTask -TaskPath $TaskPath -TaskName "Agent"
  Write-Host ""
  Write-Host "Done. This VPS is connected to the website." -ForegroundColor Green
  Write-Host "Now enter each account's MT5 login on the admin dashboard, under MT5 server:"
  Write-Host "its MetaTrader 5 is made and started here by itself. You can close this window"
  Write-Host "and the remote desktop. To look at one: C:\ApexMT5\apexmt5.cmd show <account>"
  if (-not (Test-Heap)) {
    Write-Host ""
    Write-Host "One thing more: restart this VPS once (Start, Restart)." -ForegroundColor Yellow
    Write-Host "Windows then has room for MetaTrader 5 in the background, and it runs with nobody"
    Write-Host "signed in. Until then stay signed in: the MetaTrader 5 windows open on this screen."
  }
}

function Show-Status {
  $task = Get-ScheduledTask -TaskPath $TaskPath -TaskName "Agent" -ErrorAction SilentlyContinue
  $how = "not installed"
  if ($task) { $how = [string]$task.State }
  Write-Host "Program: $how (version $Version)"
  $room = "on the screen of who is signed in, until this VPS is restarted once"
  if (Test-Heap) { $room = "in the background" }
  Write-Host "MetaTrader 5 runs $room"
  $orders = "off"
  if (Test-Orders) { $orders = "on" }
  Write-Host "Commands from the dashboard: $orders"
  $running = Get-Terminals
  Get-Ids | ForEach-Object {
    $s = Get-State $_
    [pscustomobject]@{ Account = $_; State = $s.state; MT5 = [bool]$running[(Join-Path (Mt5-Of $_) "terminal64.exe").ToLowerInvariant()]; Problem = $s.error }
  } | Format-Table -AutoSize -Wrap | Out-Host
  Write-Host "The last lines of C:\ApexMT5\agent.log:"
  if (Test-Path -LiteralPath (At "agent.log")) { Get-Content -LiteralPath (At "agent.log") -Tail 12 | Out-Host }
}

function Uninstall-All {
  if ((Read-Host "Remove every MetaTrader 5 of this program and the program itself? Open trades stay at the broker. Type yes") -ne "yes") { return }
  Stop-ScheduledTask -TaskPath $TaskPath -TaskName "Agent" -ErrorAction SilentlyContinue
  Remove-Task "Agent"
  Remove-Task "Command"
  foreach ($id in Get-Ids) { Remove-Account $id }
  $had = [int](@((Read-Text (At "heap.txt")).Trim() -split " ") + "0")[0]
  if ($had -ge 256) { [void](Set-Heap $had) } # Windows' setting as it was
  Remove-Item -LiteralPath $Root -Recurse -Force
  Write-Host "Removed. Take the key back on the admin dashboard too."
}

function Invoke-Main {
  $desktop = Test-Path -LiteralPath (At "desktop.txt")
  if ($Who -and $Do -ne "desktop" -and -not (Test-Id $Who)) { throw "That is not an account's name: $Who" }
  switch ($Do) {
    "run" { Start-Agent }
    "work-start" { Start-Account $Who $desktop }
    "work-remove" { Remove-Account $Who }
    "work-command" { Invoke-Order }
    "setup" { Install-Agent }
    "status" { Show-Status }
    "show" { Start-Account $Who $true }
    "restart" { Start-Account $Who $desktop }
    "desktop" { if ($Who -eq "on") { Write-Text (At "desktop.txt") "on" } else { Remove-Item -LiteralPath (At "desktop.txt") -Force -ErrorAction SilentlyContinue }; foreach ($id in Get-Ids) { Start-Account $id ($Who -eq "on") } }
    "commands" {
      if ($Who -eq "off") { Write-Text (At "commands.txt") "off" } elseif ($Who -eq "on") { Remove-Item -LiteralPath (At "commands.txt") -Force -ErrorAction SilentlyContinue }
      if (Test-Orders) { Write-Host "This VPS runs the commands the admin types on the dashboard." } else { Write-Host "This VPS runs no commands from the dashboard." }
    }
    "uninstall" { Uninstall-All }
    default { Write-Host "status | show <account> | restart <account> | desktop on|off | commands on|off | setup | uninstall" }
  }
}

if ($MyInvocation.InvocationName -eq ".") { return } # read by a test, which calls the functions itself
if ($PSCommandPath) {
  if ($Narrow) { & $Wide -NoProfile -ExecutionPolicy Bypass -File $PSCommandPath $Do $Who } else { Invoke-Main }
  return
}

# Run straight from the website (irm ... | iex): kept on the disk first, then started from there.
if (-not (Test-Administrator)) { Write-Host "Open PowerShell with 'Run as administrator' and run the command again." -ForegroundColor Yellow; return }
New-Folder $Root
Protect-Folder $Root
Invoke-WebRequest -Uri "$Site/api/mt5host" -OutFile (At "apexmt5.ps1") -UseBasicParsing -UserAgent "ApexMT5/$Version"
& $Wide -NoProfile -ExecutionPolicy Bypass -File (At "apexmt5.ps1") setup
