# SPDX-License-Identifier: GPL-3.0-or-later
#
# Locks the Windows VPS that runs MetaTrader 5: nobody on the internet can reach it
# any more, not even the sign-in page of Remote Desktop. Remote Desktop opens only
# through the Linux VPS, where the SSH key is needed.
#
#   secure.cmd check            how everything stands; changes nothing
#   secure.cmd on <address>     close everything but Remote Desktop (address: the Linux VPS)
#   secure.cmd lock             Remote Desktop only from the Linux VPS; refuses unless you
#                               are signed in that way at that moment
#   secure.cmd open             Remote Desktop from everywhere again
#   secure.cmd alerts [off]     messages in Discord
#   secure.cmd undo             everything as it was before
#
# "on" and "lock" undo themselves after 10 minutes, unless you answer that you can
# still see the screen. Before they change anything, they have Windows prove on this very
# machine that the undoing works. What programs send out is left alone (MetaTrader 5, updates),
# except for the ports that break-ins use to get to other machines.
#
# Written for Windows PowerShell 5.1 (every Windows since 2016 has it).
param([string]$Do = "", [string]$Who = "")

$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
$Version = "1.1"
$Root = "C:\ApexSecure"
$TaskPath = "\ApexSecure\"
$Group = "ApexSecure"
$Minutes = 10 # to answer, before a change is undone
$PowerShell = "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe"
$Policy = "HKLM:\SYSTEM\CurrentControlSet\Services\SharedAccess\Parameters\FirewallPolicy"
$Rdp = "HKLM:\SYSTEM\CurrentControlSet\Control\Terminal Server\WinStations\RDP-Tcp"
$CoreNetworking = "@FirewallAPI.dll,-25000" # the group that Windows needs to have an address at all
$Utf8 = New-Object System.Text.UTF8Encoding($false)
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

function At([string]$name) { Join-Path $Root $name }
function Say([string]$text, [string]$colour = "Gray") { Write-Host $text -ForegroundColor $colour }
function Ask([string]$text) { Read-Host $text }
function Now-Seconds { [int64]([DateTime]::UtcNow - (New-Object DateTime(1970, 1, 1, 0, 0, 0, [DateTimeKind]::Utc))).TotalSeconds }
function Write-Log([string]$text) {
  $file = At "secure.log"
  if ((Test-Path -LiteralPath $file) -and (Get-Item -LiteralPath $file).Length -gt 500KB) { Move-Item -LiteralPath $file -Destination "$file.old" -Force }
  [IO.File]::AppendAllText($file, "$([DateTime]::UtcNow.ToString('yyyy-MM-dd HH:mm:ss')) $text`r`n", $Utf8)
}

# What this program has to remember. Written next to the old file and then put in its place.
function Get-State {
  $s = @{ on = $false; locked = $false; door = @(); nla = -1; expiry = ""; looks = 0; since = ""; boot = 0; seen = @(); known = @(); admins = @(); problems = @{}; slow = @{}; agent = 0; pending = @(); sent = @() }
  if (Test-Path -LiteralPath (At "state.json")) {
    $had = [IO.File]::ReadAllText((At "state.json")) | ConvertFrom-Json
    foreach ($p in $had.PSObject.Properties) {
      if ($p.Value -is [Management.Automation.PSCustomObject]) { $h = @{}; foreach ($q in $p.Value.PSObject.Properties) { $h[$q.Name] = $q.Value }; $s[$p.Name] = $h }
      elseif ($p.Value -is [DateTime]) { $s[$p.Name] = $p.Value.ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ss.fffffffZ") } # a newer PowerShell makes dates of them
      elseif ($s[$p.Name] -is [array]) { $s[$p.Name] = @($p.Value | Where-Object { $null -ne $_ }) }
      else { $s[$p.Name] = $p.Value }
    }
  }
  return $s
}
function Set-State([hashtable]$s) {
  [IO.File]::WriteAllText((At "state.new"), ($s | ConvertTo-Json -Depth 5), $Utf8)
  Move-Item -LiteralPath (At "state.new") -Destination (At "state.json") -Force
}
# The look of every minute and a command by hand must not write over each other. A file, as
# a mutex made by Windows itself would not open for an administrator.
function Use-State([scriptblock]$work) {
  $lock = $null
  for ($i = 0; -not $lock; $i++) {
    try { $lock = [IO.File]::Open((At "lock"), "OpenOrCreate", "ReadWrite", "None") }
    catch [IO.IOException] { if ($i -ge 150) { throw "Another window of this program is at work. Try again in a minute." }; Start-Sleep -Milliseconds 200 }
  }
  try {
    $s = Get-State
    & $work $s
    Set-State $s
  } finally { $lock.Dispose() }
}

# ---- what Windows says --------------------------------------------------------------------

# The rules straight from where Windows keeps them: a look every minute through its own
# commands would cost the MetaTraders several seconds of the processor each time.
function Read-Rule([string]$id, [string]$text) {
  $r = @{ id = $id; allow = $false; active = $false; in = $false; protocol = ""; ports = @(); from = @(); name = ""; group = ""; app = $false }
  foreach ($part in $text.Split("|")) {
    $at = $part.IndexOf("=")
    if ($at -lt 1) { continue }
    $value = $part.Substring($at + 1)
    switch -Regex ($part.Substring(0, $at)) {
      '^Action$' { $r.allow = $value -eq "Allow" }
      '^Active$' { $r.active = $value -eq "TRUE" }
      '^Dir$' { $r.in = $value -eq "In" }
      '^Protocol$' { $r.protocol = $value }
      '^LPort' { $r.ports += $value }
      '^RA[46]' { $r.from += $value -replace '/(255\.255\.255\.255|32|128)$', '' -replace '^(.+)-\1$', '$1' }
      '^Name$' { $r.name = $value }
      '^EmbedCtxt$' { $r.group = $value }
      '^AppPkgId$' { $r.app = $true } # an app in a box of its own, such as the Store
    }
  }
  return $r
}
function Get-RuleTexts { $key = Get-Item -LiteralPath "$Policy\FirewallRules"; $all = @{}; foreach ($id in $key.GetValueNames()) { $all[$id] = [string]$key.GetValue($id) }; $all }
function Get-Rules { $all = Get-RuleTexts; foreach ($id in @($all.Keys)) { Read-Rule $id $all[$id] } }
# What lets somebody in from outside, apart from our own door and Windows' own needs.
function Get-Openings { @(Get-Rules | Where-Object { $_.in -and $_.active -and $_.allow -and -not $_.app -and $_.group -ne $CoreNetworking -and $_.group -ne $Group }) }
function Get-Door { @(Get-Rules | Where-Object { $_.id -eq "ApexSecure-Desktop" })[0] }

# The profiles that are off, or that let in whatever no rule speaks about.
function Get-WeakProfiles {
  foreach ($p in @(@("DomainProfile", "Domain"), @("StandardProfile", "Private"), @("PublicProfile", "Public"))) {
    $v = Get-ItemProperty -LiteralPath "$Policy\$($p[0])" -ErrorAction SilentlyContinue
    if (-not $v -or $v.EnableFirewall -ne 1 -or ($null -ne $v.DefaultInboundAction -and $v.DefaultInboundAction -ne 1)) { $p[1] }
  }
}
function Get-DesktopPort { [int](Get-ItemProperty -LiteralPath $Rdp).PortNumber }
function Get-Nla { [int](Get-ItemProperty -LiteralPath $Rdp).UserAuthentication }
function Get-BootTime { [int64]((Now-Seconds) - [Diagnostics.Stopwatch]::GetTimestamp() / [Diagnostics.Stopwatch]::Frequency) }

# Windows' own reader, newest first. (Get-WinEvent also writes out the text of every
# event: with thousands of wrong passwords that takes minutes, without a word.)
function Open-Events([string]$log, [string]$filter) {
  $query = New-Object System.Diagnostics.Eventing.Reader.EventLogQuery($log, [System.Diagnostics.Eventing.Reader.PathType]::LogName, $filter)
  $query.ReverseDirection = $true
  New-Object System.Diagnostics.Eventing.Reader.EventLogReader($query)
}
function Read-Events([string]$log, [string]$filter, [int]$most) {
  $reader = Open-Events $log $filter
  try { for ($i = 0; $i -lt $most; $i++) { $e = $reader.ReadEvent(); if ($null -eq $e) { break }; $e } } finally { $reader.Dispose() }
}
# Who has come to the desktop (21: signed in, 25: came back to an open one), newest first.
function Get-Signins([string]$since, [int]$most) {
  $when = ""
  if ($since) { $when = " and TimeCreated[@SystemTime>'$since']" }
  foreach ($e in Read-Events "Microsoft-Windows-TerminalServices-LocalSessionManager/Operational" "*[System[(EventID=21 or EventID=25)$when]]" $most) {
    $x = ([xml]$e.ToXml()).Event.UserData.EventXML
    @{ time = $e.TimeCreated.ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ss.fffffffZ"); user = [string]$x.User; from = [string]$x.Address }
  }
}
function Get-WrongPasswords([int]$hours, [int]$most) {
  $after = [DateTime]::UtcNow.AddHours(-$hours)
  $reader = Open-Events "Security" "*[System[(EventID=4625)]]"
  $n = 0
  try {
    while ($n -lt $most) {
      $e = $reader.ReadEvent()
      if ($null -eq $e) { break }
      $time = $e.TimeCreated.ToUniversalTime()
      $e.Dispose()
      if ($time -lt $after) { break }
      $n++
    }
  } finally { $reader.Dispose() }
  return $n
}

function Get-Admins {
  $name = ((New-Object Security.Principal.SecurityIdentifier("S-1-5-32-544")).Translate([Security.Principal.NTAccount]).Value -split '\\')[-1]
  $members = ([ADSI]"WinNT://$env:COMPUTERNAME/$name,group").psbase.Invoke("Members")
  @($members | ForEach-Object { ([string]$_.GetType().InvokeMember("ADsPath", "GetProperty", $null, $_, $null) -split '/')[-1] } | Sort-Object)
}
# "" when it cannot be said: a Windows without Defender, or with another scanner.
function Get-Defender {
  try { $d = Get-MpComputerStatus -ErrorAction Stop } catch { return "" }
  if ($d.AMRunningMode -and $d.AMRunningMode -ne "Normal") { return "" }
  if ($d.RealTimeProtectionEnabled) { "on" } else { "off" }
}
function Get-Agent { [string](Get-ScheduledTask -TaskPath "\ApexMT5\" -TaskName "Agent" -ErrorAction SilentlyContinue).State }
function Get-Me { Get-LocalUser -SID ([Security.Principal.WindowsIdentity]::GetCurrent().User) -ErrorAction SilentlyContinue }

# The address on the internet, if this machine knows it itself.
function Get-Address {
  @(Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue | ForEach-Object { $_.IPAddress } | Where-Object { $_ -notmatch '^(0|10|127|169\.254|192\.168|172\.(1[6-9]|2\d|3[01])|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\.' })[0]
}

# ---- changes ------------------------------------------------------------------------------

function Test-Administrator { (New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator) }

# Windows itself runs this file every minute: nobody but the administrators may change it.
function Protect-Folder {
  $icacls = "$env:SystemRoot\System32\icacls.exe"
  & $icacls $Root /setowner "*S-1-5-32-544" /T /C /Q | Out-Null
  & $icacls $Root /inheritance:r /grant:r "*S-1-5-32-544:(OI)(CI)F" "*S-1-5-18:(OI)(CI)F" | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "The rights of $Root could not be set." }
}

function Set-Task([string]$name, [string]$words, $triggers) {
  $action = New-ScheduledTaskAction -Execute $PowerShell -Argument "-NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$(At 'secure.ps1')`" $words" -WorkingDirectory $Root
  $settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit (New-TimeSpan -Minutes 5) -MultipleInstances IgnoreNew -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -Priority 7
  $principal = New-ScheduledTaskPrincipal -UserId "S-1-5-18" -LogonType ServiceAccount -RunLevel Highest
  Register-ScheduledTask -TaskPath $TaskPath -TaskName $name -Action $action -Trigger $triggers -Principal $principal -Settings $settings -Force | Out-Null
}
function Remove-Task([string]$name) { Unregister-ScheduledTask -TaskPath $TaskPath -TaskName $name -Confirm:$false -ErrorAction SilentlyContinue }

function Save-Firewall {
  Remove-Item -LiteralPath (At "before.wfw") -Force -ErrorAction SilentlyContinue
  & "$env:SystemRoot\System32\netsh.exe" advfirewall export (At "before.wfw") | Out-Null
  if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath (At "before.wfw"))) { throw "The firewall's present settings could not be saved. Nothing was changed." }
}
function Restore-Firewall {
  & "$env:SystemRoot\System32\netsh.exe" advfirewall import (At "before.wfw") | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "The firewall's earlier settings could not be put back." }
}

# The undoing, done once while there is nothing to undo yet, and exactly as Windows would do
# it if you were shut out: started by the clock, with nobody at the keyboard.
function Test-WayBack([string]$words) {
  Say "Trying out first that Windows can undo it by itself (up to 90 seconds) ..."
  Remove-Item -LiteralPath (At "done.txt") -Force -ErrorAction SilentlyContinue
  Set-Task "Undo" $words (New-ScheduledTaskTrigger -Once -At (Get-Date).AddSeconds(10))
  try {
    for ($i = 0; $i -lt 90; $i++) {
      if ((Test-Path -LiteralPath (At "done.txt")) -and [IO.File]::ReadAllText((At "done.txt")) -eq $words) { Say "It can." "Green"; return }
      Start-Sleep -Seconds 1
    }
  } finally { Remove-Task "Undo" }
  throw "Windows did not do it, so nothing was changed. Tell Claude."
}

# Makes a change that could shut you out, and takes it back unless you answer.
function Invoke-Trial([string]$undo, [scriptblock]$change, [scriptblock]$back, [string]$flag) {
  Set-Task "Undo" $undo (New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes($Minutes))
  try { & $change } catch { & $back; Remove-Task "Undo"; throw }
  Say ""
  Say "Can you still see and use this window? Without an answer it is undone in $Minutes minutes." "Yellow"
  $answer = Ask "Type yes and press Enter"
  Remove-Task "Undo"
  if (-not (Get-State)[$flag]) { Say "The time was over: it had already been undone. Nothing is changed." "Yellow"; return $false }
  if ($answer.Trim() -notmatch '^y(es)?$') { & $back; Say "Undone. Nothing is changed." "Yellow"; return $false }
  return $true
}

# The one door: Remote Desktop, from these addresses ("Any": everybody).
function Set-Door([string[]]$from) {
  if (Get-Door) { Set-NetFirewallRule -Name "ApexSecure-Desktop" -Enabled True -Action Allow -Profile Any -Protocol TCP -LocalPort (Get-DesktopPort) -RemoteAddress $from }
  else { New-NetFirewallRule -Name "ApexSecure-Desktop" -DisplayName "ApexSecure: Remote Desktop" -Group $Group -Direction Inbound -Action Allow -Profile Any -Protocol TCP -LocalPort (Get-DesktopPort) -RemoteAddress $from | Out-Null }
}

# Whether the rule stands where Windows keeps them, as this program reads it.
function Test-Door([string[]]$from) {
  for ($i = 0; $i -lt 25; $i++) {
    $door = Get-Door
    if ($door -and $door.active -and $door.allow -and @($door.ports) -contains "$(Get-DesktopPort)" -and (@($door.from | Sort-Object) -join " ") -eq (@($from | Sort-Object) -join " ")) { return }
    Start-Sleep -Milliseconds 200
  }
  throw "The rule for Remote Desktop is not as it should be. It is undone."
}

function Close-Everything {
  # The door first, so that the connection you are on is never without one.
  Set-Door @("Any")
  Test-Door @()
  Set-NetFirewallProfile -Profile Domain, Private, Public -Enabled True -DefaultInboundAction Block
  $closed = 0
  foreach ($r in Get-Openings) { Disable-NetFirewallRule -Name $r.id -ErrorAction SilentlyContinue; $closed++ }
  $left = @(Get-Openings)
  if ($left.Count) { Say "$($left.Count) could not be closed: $(($left | ForEach-Object { $_.id } | Select-Object -First 5) -join ', ')" "Yellow" }
  # File sharing, remote administration and Remote Desktop of others: what a stolen Windows attacks with.
  if (-not (Get-NetFirewallRule -Name "ApexSecure-Attacks" -ErrorAction SilentlyContinue)) {
    New-NetFirewallRule -Name "ApexSecure-Attacks" -DisplayName "ApexSecure: no attacks on other machines" -Group $Group -Direction Outbound -Action Block -Profile Any -Protocol TCP -RemotePort 23, 25, 135, 139, 445, 3389, 5985, 5986 | Out-Null
  }
  # The password is asked for before Windows shows anything.
  Set-ItemProperty -LiteralPath $Rdp -Name UserAuthentication -Value 1 -Type DWord
  # With that, an expired password cannot be renewed from outside: it would shut you out.
  $me = Get-Me
  if ($me -and $me.PasswordExpires) { Set-LocalUser -SID $me.SID -PasswordNeverExpires $true }
  if ((Get-Defender) -eq "off") { try { Set-MpPreference -DisableRealtimeMonitoring $false } catch { Say "Microsoft Defender could not be turned on: $($_.Exception.Message)" "Yellow" } }
  Say "Closed: $closed openings. Open: only Remote Desktop." "Green"
}

function Undo-Everything {
  Use-State {
    param($s)
    if (-not (Test-Path -LiteralPath (At "before.wfw"))) { Say "Nothing to undo."; return }
    Restore-Firewall
    if ([int]$s.nla -ge 0) { Set-ItemProperty -LiteralPath $Rdp -Name UserAuthentication -Value ([int]$s.nla) -Type DWord }
    if ($s.expiry) { Set-LocalUser -SID $s.expiry -PasswordNeverExpires $false -ErrorAction SilentlyContinue }
    $s.on = $false; $s.locked = $false; $s.nla = -1; $s.expiry = ""
    Move-Item -LiteralPath (At "before.wfw") -Destination (At "before.old.wfw") -Force
    Write-Log "Undone: the firewall is as it was before."
  }
}
function Open-Door { Set-Door @("Any"); Use-State { param($s) $s.locked = $false }; Write-Log "Remote Desktop is open to everybody." }

# ---- by hand ------------------------------------------------------------------------------

function Show-Check {
  $s = Get-State
  $line = { param($name, $good, $text) $c = "Yellow"; if ($good) { $c = "Green" }; Say ("  {0,-26}{1}" -f $name, $text) $c }
  Say ""
  Say "This Windows VPS"
  $weak = @(Get-WeakProfiles)
  $text = "on"; if ($weak.Count) { $text = "OFF for: $($weak -join ', ')" }
  & $line "Firewall" (-not $weak.Count) $text
  $door = Get-Door
  $only = $s.locked -and $door -and $door.active -and @($door.from).Count
  $text = "open to the whole internet (port $(Get-DesktopPort))"; if ($only) { $text = "only from $($door.from -join ', ')" }
  & $line "Remote Desktop" $only $text
  $open = @(Get-Openings)
  $text = "nothing"; if ($open.Count) { $text = "$($open.Count) openings" }
  & $line "Open besides" (-not $open.Count) $text
  $nla = Get-Nla
  $text = "asked for first"; if ($nla -ne 1) { $text = "asked for only after Windows has shown itself" }
  & $line "Password" ($nla -eq 1) $text
  $d = Get-Defender
  if ($d) { & $line "Microsoft Defender" ($d -eq "on") $d }
  try { & $line "Administrators" $true (@(Get-Admins) -join ", ") } catch { & $line "Administrators" $false "could not be read: $($_.Exception.Message)" }
  try {
    $fix = @(Get-HotFix | Where-Object { $_.InstalledOn } | Sort-Object InstalledOn)[-1]
    if ($fix) { $days = [int]((Get-Date) - $fix.InstalledOn).TotalDays; & $line "Last Windows update" ($days -le 45) "$days days ago" }
  } catch { }
  Say "  (reading who tried to sign in ...)"
  try {
    $wrong = Get-WrongPasswords 24 5000
    $text = "$wrong"; if ($wrong -ge 5000) { $text = "more than 5000" }
    & $line "Wrong passwords, 24 hours" ($wrong -lt 20) $text
  } catch { & $line "Wrong passwords, 24 hours" $false "could not be read: $($_.Exception.Message)" }
  $text = "off"; if (Test-Path -LiteralPath (At "webhook.txt")) { $text = "on" }
  & $line "Messages in Discord" ($text -eq "on") $text
  Say ""
  Say "Who signed in to the desktop, by address (the newest 500 times):"
  $by = @{}
  foreach ($e in @(Get-Signins "" 500)) { $k = $e.from; if (-not $k) { $k = "LOCAL" }; if (-not $by[$k]) { $by[$k] = @{ n = 0; last = $e.time; user = $e.user } }; $by[$k].n++ }
  foreach ($k in $by.Keys | Sort-Object { $by[$_].last } -Descending | Select-Object -First 15) { Say ("  {0,-40} {1,4} times, last {2} as {3}" -f $k, $by[$k].n, $by[$k].last.Substring(0, 16).Replace("T", " "), $by[$k].user) }
  if (-not $by.Count) { Say "  nobody yet" }
  Say "  (LOCAL is the screen of the machine itself. An address you do not know: tell Claude.)"
  Say "That is everything."
  Say ""
}

function Show-Next {
  $a = Get-Address
  if (-not $a) { $a = "THE-ADDRESS-OF-THIS-WINDOWS-VPS" }
  Say "Address of this VPS: $a   Remote Desktop port: $(Get-DesktopPort)" "Cyan"
  Say "Next: send these two to Claude, and keep this window open until the new way in works."
}

function Turn-On([string]$address) {
  $s = Get-State
  $door = @($s.door)
  if ($address) {
    $ip = $null
    if (-not [Net.IPAddress]::TryParse($address, [ref]$ip)) { throw "That is not an address: $address" }
    $door = @($ip.ToString())
  }
  if (-not $door.Count) { throw "Say where you will come from: secure.cmd on <address of the Linux VPS>" }
  if ((Get-Service mpssvc).Status -ne "Running") { throw "The Windows Firewall service does not run on this machine. Nothing was changed: tell Claude." }
  Show-Check
  if ($s.on) {
    Use-State { param($s) $s.door = $door }
    Say "It is on already. To undo it: $(At 'secure.cmd') undo" "Green"
    Show-Next
    return
  }
  Save-Firewall
  Test-WayBack "rehearse"
  $me = Get-Me
  Use-State {
    param($s)
    $s.on = $true; $s.locked = $false; $s.door = $door; $s.nla = Get-Nla; $s.expiry = ""
    if ($me -and $me.PasswordExpires) { $s.expiry = $me.SID.Value }
  }
  if (-not (Invoke-Trial "undo" { Close-Everything } { Undo-Everything } "on")) { return }
  Write-Log "On: everything is closed but Remote Desktop."
  Say "Kept." "Green"
  if (-not (Test-Path -LiteralPath (At "webhook.txt"))) { Set-Alerts }
  Say ""
  Show-Next
}

function Lock-Door {
  $s = Get-State
  if (-not $s.on) { throw "First: $(At 'secure.cmd') on <address of the Linux VPS>" }
  $last = @(Get-Signins "" 1)[0]
  if (-not $last -or @($s.door) -notcontains $last.from) {
    $from = "nobody"; if ($last) { $from = $last.from }
    Say "Not locked: the last to sign in came from $from, not through the Linux VPS ($($s.door -join ', '))." "Yellow"
    Say "Sign in through the Linux VPS first and run this again in that window. So it can never shut you out."
    return
  }
  Test-WayBack "open" # it is open still: this changes nothing
  $change = { Set-Door @((Get-State).door); Test-Door @((Get-State).door); Use-State { param($s) $s.locked = $true }; Say "Remote Desktop now opens only through the Linux VPS." "Green" }
  if (Invoke-Trial "open" $change { Open-Door } "locked") { Write-Log "Locked: Remote Desktop only from $($s.door -join ', ')."; Say "Locked." "Green"; Show-Check }
}

# ---- messages -----------------------------------------------------------------------------

function Send-Post([string]$text) {
  $link = [IO.File]::ReadAllText((At "webhook.txt")).Trim()
  $body = @{ content = $text; allowed_mentions = @{ parse = @() } } | ConvertTo-Json -Depth 4 -Compress
  Invoke-RestMethod -Uri $link -Method Post -ContentType "application/json" -Body $Utf8.GetBytes($body) -TimeoutSec 15 | Out-Null
}

function Set-Alerts {
  Say ""
  Say "Messages in Discord: in the channel's settings, Integrations, Webhooks, copy the webhook's link."
  while ($true) {
    $secret = Read-Host "Paste it here (it stays hidden) and press Enter, or only Enter for no messages" -AsSecureString
    $link = (New-Object Net.NetworkCredential("", $secret)).Password.Trim()
    if (-not $link) { Say "No messages. Later: $(At 'secure.cmd') alerts"; return }
    if ($link -notmatch '^https://(discord|discordapp)\.com/api/webhooks/\d+/[A-Za-z0-9_-]+$') { Say "That is not the link of a webhook." "Yellow"; continue }
    [IO.File]::WriteAllText((At "webhook.txt"), $link, $Utf8)
    try { Send-Post "Windows VPS: messages are on. You will hear about sign-ins from a new address, many wrong passwords, changes to the firewall or the administrators, and when the MT5 program stops."; break }
    catch { Remove-Item -LiteralPath (At "webhook.txt") -Force; Say "Discord did not take it: $($_.Exception.Message)" "Yellow" }
  }
  Start-Watch
  Say "A test message is in the channel." "Green"
}
function Start-Watch {
  Use-State {
    param($s)
    # From now on. The one who sits here and the Linux VPS are known; every other address is new.
    $s.since = [DateTime]::UtcNow.ToString("yyyy-MM-ddTHH:mm:ss.fffffffZ")
    $s.seen = @(@($s.door) + @(Get-Signins "" 1 | ForEach-Object { $_.from }) | Where-Object { $_ } | Select-Object -Unique)
    $s.known = @(Get-Openings | ForEach-Object { $_.id }); $s.admins = @(Get-Admins); $s.boot = Get-BootTime
    $s.problems = @{}; $s.slow = @{}; $s.pending = @(); $s.agent = 0; $s.looks = 0
  }
  Set-Task "Watch" "watch" @((New-ScheduledTaskTrigger -AtStartup), (New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 1)))
}

# What is wrong at this moment: @{ name = sentence }.
function Get-Problems([hashtable]$s) {
  $bad = @{}
  if ($s.on) {
    $weak = @(Get-WeakProfiles)
    if ($weak.Count) { $bad["firewall"] = "the firewall is off ($($weak -join ', '))" }
    $door = Get-Door
    if ($s.locked -and $door -and $door.active -and (@($door.from | Sort-Object) -join " ") -ne (@($s.door | Sort-Object) -join " ")) { $bad["door"] = "Remote Desktop is open to others than the Linux VPS" }
    if (-not $door -or -not $door.active) { $bad["nodoor"] = "the rule that lets you in through the Linux VPS is gone" }
  }
  # These cost more, or need time to tell: every 10th look.
  if (([int]$s.looks % 10) -eq 0) {
    $s.slow = @{}
    if ((Get-Defender) -eq "off") { $s.slow["defender"] = "Microsoft Defender is off" }
    if ((Get-WrongPasswords 1 20) -ge 20) { $s.slow["passwords"] = "20 or more wrong passwords within an hour" }
    $agent = Get-Agent
    if ($agent -and $agent -ne "Running") { $s.agent = [int]$s.agent + 1 } else { $s.agent = 0 }
    if ($s.agent -ge 2) { $s.slow["mt5"] = "the program that looks after the MT5s does not run" }
  }
  foreach ($k in $s.slow.Keys) { $bad[$k] = $s.slow[$k] }
  return $bad
}

function Invoke-Watch {
  Use-State {
    param($s)
    $tell = @()
    $came = @(Get-Signins ([string]$s.since) 200)
    if ($came.Count) { $s.since = $came[0].time }
    foreach ($e in $came) {
      if (-not $e.from -or $e.from -eq "LOCAL" -or @($s.seen) -contains $e.from) { continue }
      $s.seen = @($s.seen) + $e.from
      $tell += "Somebody signed in from a new address: $($e.from) as $($e.user). If that was not you, change the password now."
    }
    $boot = Get-BootTime
    if ([math]::Abs($boot - [int64]$s.boot) -gt 120) { if ([int64]$s.boot) { $tell += "Windows has started again." }; $s.boot = $boot }
    $admins = @(Get-Admins)
    $new = @($admins | Where-Object { @($s.admins) -notcontains $_ })
    if ($new.Count) { $tell += "New administrator: $($new -join ', ')." }
    $s.admins = $admins
    if ($s.on) {
      foreach ($r in Get-Openings) {
        if (@($s.known) -contains $r.id) { continue }
        $s.known = @($s.known) + $r.id
        $tell += "The firewall has a new opening: $($r.name) (port $(if ($r.ports) { $r.ports -join ', ' } else { 'any' }))."
      }
    }
    $bad = Get-Problems $s
    foreach ($k in $bad.Keys) { if (-not $s.problems[$k]) { $tell += "Problem: $($bad[$k])." } }
    foreach ($k in $s.problems.Keys) { if (-not $bad[$k]) { $tell += "All right again: it is over that $($s.problems[$k])." } }
    $s.problems = $bad
    $s.looks = [int]$s.looks + 1
    $s.pending = @(@($s.pending) + $tell | Where-Object { $_ } | Select-Object -Last 30)

    # Everything that waits goes as one message, and no more than 10 within an hour.
    $now = Now-Seconds
    $s.sent = @($s.sent | Where-Object { [int64]$_ -gt $now - 3600 })
    if (@($s.pending).Count -and @($s.sent).Count -lt 10 -and (Test-Path -LiteralPath (At "webhook.txt"))) {
      $text = "Windows VPS`n" + (@($s.pending) -join "`n")
      if ($text.Length -gt 1900) { $text = $text.Substring(0, 1900) + " ..." }
      try { Send-Post $text; $s.pending = @(); $s.sent = @($s.sent) + $now } catch { Write-Log "Discord did not take a message: $($_.Exception.Message)" }
    }
  }
}

function Invoke-Main {
  if (-not (Test-Administrator)) { throw "Open PowerShell with 'Run as administrator' and run the command again." }
  if ([Environment]::Is64BitOperatingSystem -and -not [Environment]::Is64BitProcess) { # the small PowerShell (x86) does not see all of Windows: the ordinary one does it, in this window
    & "$env:SystemRoot\Sysnative\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File (At "secure.ps1") $Do $Who
    exit $LASTEXITCODE
  }
  Protect-Folder
  [IO.File]::WriteAllText((At "secure.cmd"), "@powershell.exe -NoProfile -ExecutionPolicy Bypass -File `"%~dp0secure.ps1`" %*`r`n", [Text.Encoding]::ASCII)
  switch ($Do) {
    "check" { Show-Check }
    "on" { Turn-On $Who }
    "lock" { Lock-Door }
    "open" { Open-Door; Say "Remote Desktop is open to everybody again." "Yellow" }
    "rehearse" { Restore-Firewall } # the same rules once more
    "undo" { Undo-Everything; Say "Everything is as it was before." "Yellow" }
    "alerts" { if ($Who -eq "off") { Remove-Task "Watch"; Remove-Item -LiteralPath (At "webhook.txt") -Force -ErrorAction SilentlyContinue; Say "No more messages." } else { Set-Alerts } }
    "watch" { try { Invoke-Watch } catch { Write-Log "A look failed: $($_.Exception.Message)"; exit 1 } }
    default { $Do = ""; Say "check | on <address of the Linux VPS> | lock | open | alerts [off] | undo   (version $Version)" }
  }
  if ($Do -in "rehearse", "open") { [IO.File]::WriteAllText((At "done.txt"), $Do, $Utf8) }
}

if ($MyInvocation.InvocationName -eq ".") { return } # read by a test, which calls the functions itself
try { Invoke-Main } catch { Say $_.Exception.Message "Red"; exit 1 }
