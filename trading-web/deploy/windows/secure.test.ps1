# SPDX-License-Identifier: GPL-3.0-or-later
#
# The decisions of secure.ps1, with stand-ins for Windows' own commands. Runs anywhere:
#   pwsh -NoProfile -File secure.test.ps1
# What the stand-ins cannot tell (that Windows does what it is asked) secure.ps1 checks on
# the machine itself before it changes anything: see Test-WayBack and Test-Door there.
$ErrorActionPreference = "Stop"
. "$PSScriptRoot/secure.ps1"
$Root = Join-Path ([IO.Path]::GetTempPath()) "apexsecure-$([guid]::NewGuid())"
New-Item -ItemType Directory $Root | Out-Null

$script:wrong = 0
function Is([string]$what, $got, $want) {
  if ("$got" -eq "$want") { Write-Host "  ok    $what" } else { Write-Host "  WRONG $what`: '$got', not '$want'"; $script:wrong++ }
}
function Fails([string]$what, [scriptblock]$do, [string]$like) { try { & $do; Is $what "no error" $like } catch { Is $what ($_.Exception.Message -like $like) $true } }

# ---- Windows, as far as it is needed -----------------------------------------------------
$linux = "203.0.113.9"
$first = @{
  "RemoteDesktop-UserMode-In-TCP" = 'v2.33|Action=Allow|Active=TRUE|Dir=In|Protocol=6|LPort=3389|App=%SystemRoot%\system32\svchost.exe|Svc=termservice|Name=@FirewallAPI.dll,-28775|EmbedCtxt=@FirewallAPI.dll,-28752|'
  "FPS-SMB-In-TCP" = 'v2.33|Action=Allow|Active=TRUE|Dir=In|Protocol=6|LPort=445|App=System|Name=@FirewallAPI.dll,-28511|EmbedCtxt=@FirewallAPI.dll,-28502|'
  "WINRM-HTTP-In-TCP" = 'v2.33|Action=Allow|Active=TRUE|Dir=In|Protocol=6|Profile=Domain|Profile=Private|LPort=5985|App=System|Name=@FirewallAPI.dll,-30253|EmbedCtxt=@FirewallAPI.dll,-30267|'
  "Range" = 'v2.33|Action=Allow|Active=TRUE|Dir=In|Protocol=6|LPort2_10=5000-5010|Name=Some range|'
  "Off" = 'v2.33|Action=Allow|Active=FALSE|Dir=In|Protocol=6|LPort=80|Name=Off|'
  "Block" = 'v2.33|Action=Block|Active=TRUE|Dir=In|Protocol=6|LPort=23|Name=Block|'
  "CoreNet-DHCP-In" = 'v2.33|Action=Allow|Active=TRUE|Dir=In|Protocol=17|LPort=68|RPort=67|Svc=dhcp|Name=@FirewallAPI.dll,-25301|EmbedCtxt=@FirewallAPI.dll,-25000|'
  "Store" = 'v2.33|Action=Allow|Active=TRUE|Dir=In|Name=Store|AppPkgId=S-1-15-2-1|'
  "CoreNet-DNS-Out" = 'v2.33|Action=Allow|Active=TRUE|Dir=Out|Protocol=17|RPort=53|Name=@FirewallAPI.dll,-25405|EmbedCtxt=@FirewallAPI.dll,-25000|'
}
$win = @{ rules = $first.Clone(); weak = @("Public"); nla = 0; defender = "off"; expires = $true; admins = @("Administrator"); agent = "Running"; wrongs = 0; tasks = @{}; clock = $true; signins = @(); saved = $null; asleep = $false }
function Same { ((@($win.rules.Keys | Sort-Object) | ForEach-Object { "$_=$($win.rules[$_])" }) -join "`n") -eq ((@($first.Keys | Sort-Object) | ForEach-Object { "$_=$($first[$_])" }) -join "`n") }
function Get-RuleTexts { $win.rules.Clone() }
function Rule-Text($p) { $d = "In"; if ($p.Direction -eq "Outbound") { $d = "Out" }; "v2.33|Action=$($p.Action)|Active=TRUE|Dir=$d|Protocol=6|" + "$(if ($p.LocalPort) { "LPort=$($p.LocalPort)|" })" + ((@($p.RemoteAddress) | Where-Object { $_ -and $_ -ne "Any" } | ForEach-Object { "RA4=$_|" }) -join "") + "Name=$($p.DisplayName)|EmbedCtxt=$($p.Group)|" }
function New-NetFirewallRule($Name, $DisplayName, $Group, $Direction, $Action, $Profile, $Protocol, $LocalPort, $RemotePort, $RemoteAddress) { $win.rules[$Name] = Rule-Text $PSBoundParameters }
function Set-NetFirewallRule($Name, $Enabled, $Action, $Profile, $Protocol, $LocalPort, $RemoteAddress) { $b = @{} + $PSBoundParameters; $b.Group = "ApexSecure"; $b.DisplayName = "ApexSecure: Remote Desktop"; $win.rules[$Name] = Rule-Text $b }
function Get-NetFirewallRule($Name) { if ($win.rules[$Name]) { $Name } }
function Remove-NetFirewallRule($Name) { $win.rules.Remove($Name) }
function Disable-NetFirewallRule($Name) { $win.rules[$Name] = $win.rules[$Name].Replace("Active=TRUE", "Active=FALSE") }
function Set-NetFirewallProfile { $win.weak = @() }
function Get-WeakProfiles { $win.weak }
function Save-Firewall { $win.saved = @($win.rules.Clone(), $win.weak); [IO.File]::WriteAllText((At "before.wfw"), "x") }
function Restore-Firewall { $win.rules = $win.saved[0].Clone(); $win.weak = $win.saved[1] }
function Protect-Folder { }
function Test-Administrator { $true }
function Get-DesktopPort { 3389 }
function Get-Nla { $win.nla }
function Set-ItemProperty($LiteralPath, $Name, $Value, $Type) { $win.nla = $Value }
function Get-Me { [pscustomobject]@{ SID = [pscustomobject]@{ Value = "S-1-5-21-1-500" }; PasswordExpires = $(if ($win.expires) { Get-Date }) } }
function Set-LocalUser($SID, $PasswordNeverExpires) { $win.expires = -not $PasswordNeverExpires }
function Get-Defender { $win.defender }
function Set-MpPreference { $win.defender = "on" }
function Get-Admins { $win.admins }
function Get-Agent { $win.agent }
function Get-Service { [pscustomobject]@{ Status = "Running" } }
function Get-Address { "198.51.100.5" }
function Get-HotFix { }
function Get-WrongPasswords([int]$hours, [int]$most) { [math]::Min($win.wrongs, $most) }
function Get-Signins([string]$since, [int]$most) { @($win.signins | Where-Object { -not $since -or $_.time -gt $since } | Select-Object -First $most) }
function New-ScheduledTaskTrigger($At) { $At }
function Start-Sleep { $win.asleep = $true }
# The clock of Windows: what is due within a minute is done at once; the rest waits.
function Set-Task([string]$name, [string]$words, $triggers) { $win.tasks[$name] = $words; if ($name -eq "Undo" -and $win.clock -and $triggers -lt (Get-Date).AddMinutes(1)) { $Do = $words; Invoke-Main } }
function Remove-Task([string]$name) { $win.tasks.Remove($name) }
$person = @{ says = "yes"; asked = 0; late = $false }
function Ask([string]$text) { $person.asked++; if ($person.late) { $Do = $win.tasks["Undo"]; Invoke-Main }; $person.says }
function Set-Alerts { }
$posts = New-Object Collections.ArrayList
$discord = @{ up = $true }
function Send-Post([string]$text) { if (-not $discord.up) { throw "503" }; [void]$posts.Add($text) }
function Sign-In([string]$from) { $win.signins = @(@{ time = [DateTime]::UtcNow.ToString("yyyy-MM-ddTHH:mm:ss.fffffffZ"); user = "VPS\Administrator"; from = $from }) + $win.signins }
function Say([string]$text) { [void]$script:said.Add($text) }
$script:said = New-Object Collections.ArrayList

# ---- the tests -----------------------------------------------------------------------------
Write-Host "Reading the rules"
Is "openings" ((Get-Openings | ForEach-Object { $_.id } | Sort-Object) -join ",") "FPS-SMB-In-TCP,Range,RemoteDesktop-UserMode-In-TCP,WINRM-HTTP-In-TCP"
Is "one address, however it is written" ((Read-Rule "x" "v2.33|RA4=1.2.3.4/255.255.255.255|RA4=1.2.3.5-1.2.3.5|RA42=LocalSubnet|RA6=2001:db8::1/128|").from -join " ") "1.2.3.4 1.2.3.5 LocalSubnet 2001:db8::1"

Write-Host "On"
Fails "a wrong address" { Turn-On "nonsense" } "That is not an address*"
Fails "no address" { Turn-On "" } "Say where you will come from*"
Is "nothing has changed" (Same) $true
$win.clock = $false
Fails "Windows cannot undo it" { Turn-On $linux } "*nothing was changed*"
Is "so nothing has changed" (Same) $true
Is "and nobody was asked" $person.asked 0
Is "no task is left" $win.tasks.Count 0
$win.clock = $true
$person.says = "no"; Turn-On $linux
Is "'no' puts it back" ((Same) -and $win.nla -eq 0 -and $win.expires -and $win.weak -eq "Public") $true
Is "and it is off" (Get-State).on $false
$person.says = "yes"; $person.late = $true; Turn-On $linux
Is "a 'yes' after Windows undid it" ((Same) -and -not (Get-State).on -and "$said" -match "The time was over") $true
$person.late = $false
$keep = ${function:Set-NetFirewallProfile}; function Set-NetFirewallProfile { throw "access denied" }
Fails "an error in the middle" { Turn-On $linux } "access denied"
Is "is put back too" ((Same) -and -not (Get-State).on -and $win.tasks.Count -eq 0) $true
Set-Item function:Set-NetFirewallProfile $keep
Turn-On $linux
Is "nothing is open" @(Get-Openings).Count 0
Is "but Remote Desktop, to everybody" ((Get-Door).active -and @((Get-Door).from).Count -eq 0 -and "$((Get-Door).ports)" -eq "3389") $true
Is "Windows keeps its address" ($win.rules["CoreNet-DHCP-In"] -match "Active=TRUE") $true
Is "the firewall is on" @($win.weak).Count 0
Is "password first, and it does not run out" ($win.nla -eq 1 -and -not $win.expires) $true
Is "Defender" $win.defender "on"
Is "no undoing waits" $win.tasks.Count 0
$person.asked = 0; $was = $win.saved; Turn-On ""
Is "a second time changes nothing" ($person.asked -eq 0 -and [object]::ReferenceEquals($was, $win.saved) -and (Get-State).door -eq $linux) $true

Write-Host "Lock"
Lock-Door
Is "nobody has signed in yet: refused" ((Get-State).locked -or $person.asked) $false
Sign-In "198.51.100.20"; Lock-Door
Is "from elsewhere: refused" ((Get-State).locked -or $person.asked) $false
Is "the door is open still" @((Get-Door).from).Count 0
Sign-In $linux
$person.says = "no"; Lock-Door
Is "'no' opens it again" ((Get-State).locked -or @((Get-Door).from).Count) $false
$person.says = "yes"; $person.late = $true; Lock-Door
Is "a 'yes' too late" ((Get-State).locked -or @((Get-Door).from).Count) $false
$person.late = $false; Lock-Door
Is "locked" ((Get-State).locked -and ((Get-Door).from -join ",") -eq $linux) $true
Turn-On $linux
Is "'on' does not unlock it" ((Get-Door).from -join ",") $linux
$said.Clear(); Show-Check
Is "the report says so" ("$said" -match "Remote Desktop +only from 203\.0\.113\.9") $true

Write-Host "The look of every minute"
[IO.File]::WriteAllText((At "webhook.txt"), "x")
Start-Watch; Invoke-Watch; Sign-In $linux; Invoke-Watch
Is "nothing to tell" "$posts" ""
function Tells([string]$what, [scriptblock]$do, [string]$like) { $posts.Clear(); Use-State { param($s) $s.sent = @() }; & $do; Invoke-Watch; Invoke-Watch; Is $what ($posts.Count -eq 1 -and $posts[0] -like $like) $true }
Tells "a new address, once" { Sign-In "198.51.100.77" } "*new address: 198.51.100.77 as VPS\Administrator*"
Tells "a new opening, once" { $win.rules["x"] = 'v2.33|Action=Allow|Active=TRUE|Dir=In|Protocol=6|LPort=4444|Name=Some program|' } "*new opening: Some program (port 4444)*"
Tells "the firewall is off" { $win.weak = @("Public") } "*Problem: the firewall is off (Public)*"
Tells "and on again" { $win.weak = @() } "*All right again: it is over that the firewall is off*"
Tells "others may use the door" { Set-Door @("Any") } "*open to others than the Linux VPS*"
Tells "no more" { Set-Door @($linux) } "*All right again*"
Tells "the door is gone" { $win.rules.Remove("ApexSecure-Desktop") } "*rule that lets you in*is gone*"
Tells "it is back" { Set-Door @($linux) } "*All right again*"
Tells "a new administrator" { $win.admins = @("Administrator", "Stranger") } "*New administrator: Stranger*"
Tells "Windows started again" { Use-State { param($s) $s.boot = [int64]$s.boot - 5000 } } "*Windows has started again*"
Use-State { param($s) $s.sent = @() }; $posts.Clear(); $win.agent = "Ready"; $win.wrongs = 500; 1..21 | ForEach-Object { Invoke-Watch }
Is "what is looked at every 10th time" ("$posts" -match "20 or more wrong passwords" -and "$posts" -match "looks after the MT5s does not run") $true
Is "each once" $posts.Count 2
$win.agent = "Running"; $win.wrongs = 0; 1..11 | ForEach-Object { Invoke-Watch }
Use-State { param($s) $s.sent = @() }; $posts.Clear(); $discord.up = $false; Sign-In "198.51.100.78"; Invoke-Watch; $discord.up = $true; Invoke-Watch
Is "Discord was away: told later" ($posts.Count -eq 1 -and $posts[0] -like "*198.51.100.78*") $true
Use-State { param($s) $s.sent = @(1..10 | ForEach-Object { Now-Seconds }) }
$posts.Clear(); Sign-In "198.51.100.79"; Invoke-Watch; Sign-In "198.51.100.80"; Invoke-Watch
Is "no more than 10 an hour" $posts.Count 0
Use-State { param($s) $s.sent = @(1..10 | ForEach-Object { (Now-Seconds) - 3601 }) }; Invoke-Watch
Is "the rest comes as one" ($posts.Count -eq 1 -and $posts[0] -like "*.79*.80*") $true

Write-Host "Back"
Open-Door
Is "open" ((Get-State).locked -or @((Get-Door).from).Count) $false
Undo-Everything
Is "undo" ((Same) -and $win.nla -eq 0 -and $win.expires -and -not (Get-State).on) $true
Undo-Everything
Is "twice does no harm" (Same) $true
$posts.Clear(); $win.weak = @("Public"); Invoke-Watch
Is "off: no complaint about the firewall" $posts.Count 0

Write-Host "What Windows writes down about a sign-in"
. ([scriptblock]::Create(("function Get-Signins " + [regex]::Match([IO.File]::ReadAllText("$PSScriptRoot/secure.ps1"), '(?s)function Get-Signins(\(.*?\n\})').Groups[1].Value)))
function Read-Events([string]$log, [string]$filter, [int]$most) {
  $script:filter = $filter
  $e = [pscustomobject]@{ TimeCreated = New-Object DateTime(2027, 1, 1, 10, 0, 0, [DateTimeKind]::Utc) }
  $e | Add-Member ScriptMethod ToXml { '<Event xmlns="http://schemas.microsoft.com/win/2004/08/events/event"><System><EventID>21</EventID></System><UserData><EventXML xmlns="Event_NS"><User>VPS\Administrator</User><SessionID>2</SessionID><Address>203.0.113.9</Address></EventXML></UserData></Event>' }
  $e
}
$e = @(Get-Signins "2027-01-01T09:00:00.0000000Z" 5)[0]
Is "who, from where, when" "$($e.user) $($e.from) $($e.time)" "VPS\Administrator 203.0.113.9 2027-01-01T10:00:00.0000000Z"
Is "only the newer ones are asked for" $script:filter "*[System[(EventID=21 or EventID=25) and TimeCreated[@SystemTime>'2027-01-01T09:00:00.0000000Z']]]"

Write-Host "Reading what Windows writes down"
foreach ($f in "Read-Events", "Get-WrongPasswords") { . ([scriptblock]::Create(("function $f" + [regex]::Match([IO.File]::ReadAllText("$PSScriptRoot/secure.ps1"), "(?s)function $f(\(.*?\n\})").Groups[1].Value))) }
$book = @{ ages = @(); asked = ""; read = 0; closed = 0 }
function Open-Events([string]$log, [string]$filter) { # newest first, 'ages': hours ago
  $book.asked = "$log $filter"; $book.read = 0
  $r = [pscustomobject]@{}
  $r | Add-Member ScriptMethod ReadEvent { if ($book.read -ge $book.ages.Count) { return $null }; $e = [pscustomobject]@{ TimeCreated = (Get-Date).AddHours(-$book.ages[$book.read]) }; $e | Add-Member ScriptMethod Dispose { }; $book.read++; $e }
  $r | Add-Member ScriptMethod Dispose { $book.closed++ }
  $r
}
Is "no wrong password at all" (Get-WrongPasswords 24 5000) 0
$book.ages = @(0.1, 0.5, 3, 23, 25, 26, 700)
Is "those of the last day" (Get-WrongPasswords 24 5000) 4
Is "and no further back than needed" $book.read 5
Is "of the last hour" (Get-WrongPasswords 1 20) 2
Is "no more than asked for" (Get-WrongPasswords 24 3) 3
Is "only wrong passwords" $book.asked "Security *[System[(EventID=4625)]]"
Is "the newest events" @(Read-Events "x" "y" 3).Count 3
Is "or as many as there are" @(Read-Events "x" "y" 500).Count 7
Is "each reader is closed" $book.closed 6

Write-Host "Two at a time"
$held = [IO.File]::Open((At "lock"), "OpenOrCreate", "ReadWrite", "None")
Fails "the other one waits, then says so" { Use-State { } } "Another window*"
$held.Dispose(); Use-State { }
Is "and goes on afterwards" (Test-Path (At "state.json")) $true

Remove-Item -LiteralPath $Root -Recurse -Force
if ($script:wrong) { Write-Host "$($script:wrong) WRONG"; exit 1 }
Write-Host "all right"
