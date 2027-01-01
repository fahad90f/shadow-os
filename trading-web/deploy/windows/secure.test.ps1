# SPDX-License-Identifier: GPL-3.0-or-later
#
# Runs secure.ps1 for real on a Windows Server that is thrown away afterwards (see
# .github/workflows/windows-vps.yml). Not for a VPS that is in use: it changes the firewall.
$ErrorActionPreference = "Stop"
if (-not $env:CI) { throw "Only on a test machine." }
New-Item -ItemType Directory -Force -Path C:\ApexSecure | Out-Null
Copy-Item -LiteralPath "$PSScriptRoot\secure.ps1" -Destination C:\ApexSecure\secure.ps1 -Force
. C:\ApexSecure\secure.ps1

$script:wrong = 0
function Is([string]$what, $got, $want) {
  if ("$got" -eq "$want") { Write-Host "  ok    $what" } else { Write-Host "  WRONG $what`: '$got', not '$want'"; $script:wrong++ }
}
function Rules-Text { $k = Get-Item "$Policy\FirewallRules"; ($k.GetValueNames() | Sort-Object | ForEach-Object { "$_ $($k.GetValue($_))" }) -join "`n" }
function Look { Start-ScheduledTask -TaskPath $TaskPath -TaskName $args[0]; do { Start-Sleep -Milliseconds 300 } while ((Get-ScheduledTask -TaskPath $TaskPath -TaskName $args[0]).State -eq "Running"); (Get-ScheduledTaskInfo -TaskPath $TaskPath -TaskName $args[0]).LastTaskResult }
# What the person would do: the answer, and where they come from.
$script:answer = "yes"; $script:from = "198.51.100.20"; $script:posts = @()
function Ask([string]$text) { Write-Host "  ($text) $script:answer"; $script:answer }
function Set-Alerts { }
function Send-Post([string]$text) { $script:posts += $text }
function Get-Signins([string]$since, [int]$most) { @{ time = [DateTime]::UtcNow.ToString("yyyy-MM-ddTHH:mm:ss.fffffffZ"); user = "VPS\Administrator"; from = $script:from } }
$linux = "203.0.113.9"

Write-Host "Before"
Protect-Folder
$before = Rules-Text; $open = @(Get-Openings).Count; $nla = Get-Nla
Write-Host "  $open openings, $(@(Get-Rules).Count) rules, $([Environment]::OSVersion.Version), PowerShell $($PSVersionTable.PSVersion)"
# The same count from Windows' own commands, so that reading the registry is right.
$own = @(Get-NetFirewallRule -Direction Inbound -Enabled True -Action Allow | Where-Object { $_.Group -ne $CoreNetworking -and -not ($_ | Get-NetFirewallApplicationFilter).Package })
Is "openings, as Windows counts them" $open $own.Count
Set-ItemProperty -LiteralPath $Rdp -Name UserAuthentication -Value 0 -Type DWord
Is "administrators" (@(Get-Admins) -contains $env:USERNAME) $true
Is "the folder is for administrators only" ((icacls C:\ApexSecure\secure.ps1 | Out-String) -match "Users|Everyone|Authenticated") $false

Write-Host "On, and no answer but 'no'"
$script:answer = "no"
Turn-On $linux
Is "rules are as before" ((Rules-Text) -eq $before) $true
Is "password setting is as before" (Get-Nla) 0
Is "state" (Get-State).on $false
Is "no undo is waiting" @(Get-ScheduledTask -TaskPath $TaskPath -ErrorAction SilentlyContinue).Count 0

Write-Host "On, and the window has gone: Windows undoes it by itself"
Use-State { param($s) $s.on = $true; $s.nla = 0; $s.door = @($linux) }
netsh advfirewall export C:\ApexSecure\before.wfw | Out-Null
Set-Task "Undo" "undo" (New-ScheduledTaskTrigger -Once -At (Get-Date).AddSeconds(20))
Close-Everything
Is "closed in the meantime" @(Get-Openings).Count 0
for ($i = 0; $i -lt 60 -and (Get-State).on; $i++) { Start-Sleep 1 }
Is "rules are as before" ((Rules-Text) -eq $before) $true
Is "state" (Get-State).on $false
Remove-Task "Undo"

Write-Host "On"
$script:answer = "yes"
Turn-On $linux
Is "openings" @(Get-Openings).Count 0
Is "the door is open to everybody" @((Get-Door).from).Count 0
Is "its port" (Get-Door).ports 3389
Is "weak profiles" @(Get-WeakProfiles).Count 0
Is "password first" (Get-Nla) 1
Is "nobody attacks from here" (Test-NetConnection 1.1.1.1 -Port 445 -WarningAction SilentlyContinue).TcpTestSucceeded $false
Is "the web still answers" ((Invoke-WebRequest https://github.com -UseBasicParsing).StatusCode) 200
Turn-On $linux
Is "on twice keeps the way back" (Test-Path C:\ApexSecure\before.wfw) $true

Write-Host "Lock"
Lock-Door
Is "refused to one who came another way" (Get-State).locked $false
Is "the door is still open to everybody" @((Get-Door).from).Count 0
$script:from = $linux
Lock-Door
Is "locked" (Get-State).locked $true
Is "only the Linux VPS" ((Get-Door).from -join ",") $linux
Is "Windows says the same" (Get-NetFirewallRule -Name ApexSecure-Desktop | Get-NetFirewallAddressFilter).RemoteAddress $linux
Turn-On $linux
Is "on again does not unlock it" ((Get-Door).from -join ",") $linux

Write-Host "The look of every minute"
[IO.File]::WriteAllText("C:\ApexSecure\webhook.txt", "https://discord.com/api/webhooks/1/x")
Start-Watch
Invoke-Watch
Is "nothing to tell" $script:posts.Count 0
$script:from = "198.51.100.77"; Invoke-Watch; Invoke-Watch
Is "a new address, once" $script:posts.Count 1
Is "it says which" ($script:posts[0] -match "198\.51\.100\.77 as VPS") $true
New-NetFirewallRule -Name t1 -DisplayName "Some program" -Direction Inbound -Action Allow -Protocol TCP -LocalPort 4444 | Out-Null
Invoke-Watch; Invoke-Watch
Is "a new opening, once" $script:posts.Count 2
Is "it says which" ($script:posts[1] -match "Some program \(port 4444\)") $true
Set-NetFirewallProfile -Profile Public -Enabled False; Invoke-Watch; Invoke-Watch
Is "the firewall is off" ($script:posts.Count -eq 3 -and $script:posts[2] -match "Problem: the firewall is off \(Public\)") $true
Set-NetFirewallProfile -Profile Public -Enabled True; Invoke-Watch; Invoke-Watch
Is "and on again" ($script:posts.Count -eq 4 -and $script:posts[3] -match "All right again") $true
Set-NetFirewallRule -Name ApexSecure-Desktop -RemoteAddress Any; Invoke-Watch
Is "the door is open to others" ($script:posts.Count -eq 5) $true
Set-Door @($linux); Invoke-Watch
net user Stranger "Aa1!$([guid]::NewGuid())".Substring(0, 14) /add | Out-Null; net localgroup Administrators Stranger /add | Out-Null
Invoke-Watch
Is "a new administrator" ($script:posts[-1] -match "New administrator: Stranger") $true
net user Stranger /delete | Out-Null
Use-State { param($s) $s.sent = @(1..10 | ForEach-Object { Now-Seconds }) }
$n = $script:posts.Count; $script:from = "198.51.100.78"; Invoke-Watch
Is "no more than 10 an hour" $script:posts.Count $n
Is "the rest waits" @((Get-State).pending).Count 2

Write-Host "The look, started by Windows itself"
$looks = (Get-State).looks
Is "it ends with" (Look "Watch") 0
Is "it looked" ((Get-State).looks -gt $looks) $true
$t = [Diagnostics.Stopwatch]::StartNew(); Invoke-Watch; Write-Host "  one look: $($t.ElapsedMilliseconds) ms"
Get-Content C:\ApexSecure\secure.log | ForEach-Object { Write-Host "  log: $_" }

Write-Host "Undo"
Remove-NetFirewallRule -Name t1
Undo-Everything
Is "rules are as before" ((Rules-Text) -eq $before) $true
Is "password setting is as before" (Get-Nla) 0
Is "state" ((Get-State).on -or (Get-State).locked) $false
Set-ItemProperty -LiteralPath $Rdp -Name UserAuthentication -Value $nla -Type DWord

Write-Host "As a person starts it"
$text = & $PowerShell -NoProfile -ExecutionPolicy Bypass -File C:\ApexSecure\secure.ps1 check | Out-String
Write-Host $text
Is "check" ($LASTEXITCODE -eq 0 -and $text -match "Remote Desktop +open to the whole internet") $true
$text = & C:\ApexSecure\secure.cmd on nonsense | Out-String
Is "a wrong address" ($text -match "That is not an address") $true
$text = & C:\ApexSecure\secure.cmd lock | Out-String
Is "lock before on" ($text -match "First: ") $true

if ($script:wrong) { Write-Host "$($script:wrong) WRONG"; exit 1 }
Write-Host "all right"
