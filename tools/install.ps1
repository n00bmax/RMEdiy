<#
    Install or update RMEdiy as a per-user app that starts at logon.

    Run it again to update: the binary is replaced, config.yaml is kept.

    Why a Scheduled Task and not a Windows Service:
    RMEdiy samples the screen (github.com/kbinani/screenshot) to drive the
    ADI-2 meter colour. A Windows Service runs in session 0 and cannot see the
    interactive desktop, so the sampler would return black forever with no
    error. A logon task runs in the user's own session, where the screen
    exists. It also means no admin rights are needed for any of this.

    Why the install directory holds config.yaml:
    config.go reads "config.yaml" from the *working directory* and rewrites it
    whenever the console saves. So the task sets its working directory to the
    install folder, and an update never copies over a config that is already
    there.
#>
[CmdletBinding()]
param(
    [string]$InstallDir = "$env:LOCALAPPDATA\Programs\RMEdiy",
    [string]$TaskName   = 'RMEdiy',
    [switch]$NoStart,
    [switch]$Uninstall,
    # Build the variant that can sample a display for the ADI-2 meter colour.
    # Off by default: it links github.com/kbinani/screenshot, which is what
    # makes Defender score the binary as Trojan:Win32/Bearfoos.A!ml. You only
    # need it for sync.rgb.source = "screen"; the signalrgb and manual sources
    # work in the default build.
    [switch]$ScreenCapture,

    # Measures a true average and a spectrum from Windows' audio. Off until it is
    # switched on in Setup.
    [switch]$AudioCapture,
    # Start at boot as SYSTEM instead of at your logon, so RMEdiy is up
    # before anyone signs in. Needs an elevated shell. Cannot be combined
    # with -ScreenCapture: a boot-time task has no desktop session, so the
    # sampler would return nothing for ever with nothing in the log to say
    # why. This is the closest Windows equivalent of a service without
    # teaching the binary the Service Control Manager protocol, which it does
    # not speak - a real service would be stopped by the SCM for failing to
    # report started.
    [switch]$AtStartup
)

$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot

if ($AtStartup -and $ScreenCapture) {
    Write-Output '-AtStartup and -ScreenCapture cannot be combined.'
    Write-Output ''
    Write-Output 'A boot-time task runs as SYSTEM with no desktop session, so there is'
    Write-Output 'no display to sample: the capture build would start, run, and return'
    Write-Output 'nothing for ever. Pick one:'
    Write-Output '  -ScreenCapture  runs at your logon, in your session, can sample'
    Write-Output '  -AtStartup      runs at boot, no sign-in needed, no screen capture'
    exit 2
}
if ($AtStartup) {
    $admin = ([Security.Principal.WindowsPrincipal] `
        [Security.Principal.WindowsIdentity]::GetCurrent()
    ).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
    if (-not $admin) {
        Write-Output '-AtStartup registers a SYSTEM task and needs an elevated shell.'
        Write-Output 'Re-run this from "Windows PowerShell (Admin)", or drop -AtStartup'
        Write-Output 'to install it as an ordinary logon task instead.'
        exit 2
    }
}

function Write-Step($m) { Write-Output "==> $m" }

if ($Uninstall) {
    Write-Step "removing the logon task"
    try { Stop-ScheduledTask -TaskName $TaskName -ErrorAction Stop } catch {}
    try { Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction Stop } catch {}
    Get-Process -Name 'rmediy' -ErrorAction SilentlyContinue | Stop-Process -Force
    Write-Output "Removed the task and stopped the process."
    Write-Output "Left in place (delete by hand if you mean it): $InstallDir"
    exit 0
}

# ---------------------------------------------------------------- build
Write-Step $(if ($ScreenCapture) { "build (with screen capture)" } else { "build (default, no screen capture)" })
Push-Location $repo
try {
    $out = Join-Path $repo '.tmp\rmediy.exe'
    if (Test-Path $out) { Remove-Item $out -Force }
    # 2>&1 on a native command wraps each stderr line in an ErrorRecord, and
    # under ErrorActionPreference=Stop that throws before we can read the
    # message - which is how the Defender guidance below went unprinted.
    $prev = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    $tags = @()
    $features = @()
    if ($ScreenCapture) { $features += 'screencapture' }
    if ($AudioCapture) { $features += 'audiocapture' }
    if ($features) { $tags = @('-tags', ($features -join ',')) }
    $log = (& go build @tags -o $out . 2>&1 | Out-String)
    $code = $LASTEXITCODE
    $ErrorActionPreference = $prev
    if ($code -ne 0 -or -not (Test-Path $out)) {
        Write-Output $log
        if ("$log" -match 'virus or potentially unwanted') {
            Write-Output ''
            Write-Output 'Windows Defender quarantined the binary as it was written.'
            Write-Output 'This is a known false positive on Go executables'
            Write-Output '(Trojan:Win32/Bearfoos.A!ml), made more likely here because'
            Write-Output 'RMEdiy captures the screen and opens network listeners.'
            Write-Output ''
            Write-Output 'To allow it, in Windows Security -> Virus & threat protection:'
            Write-Output '  - Protection history: find the detection and choose Allow; or'
            Write-Output "  - Exclusions: add the folder $InstallDir"
            Write-Output ''
            Write-Output 'That is a change to your security settings, so make it yourself'
            Write-Output 'rather than having it scripted.'
            if ($ScreenCapture) {
                Write-Output ''
                Write-Output 'Or drop -ScreenCapture: the default build does not link the'
                Write-Output 'capture library and is not flagged. You lose only the "screen"'
                Write-Output 'colour source; signalrgb and manual still work.'
            }
        }
        throw "build failed"
    }
} finally { Pop-Location }

# -------------------------------------------------------------- install
Write-Step "install to $InstallDir"
New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null

$wasRunning = $false
if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) {
    $wasRunning = $true
    try { Stop-ScheduledTask -TaskName $TaskName -ErrorAction Stop } catch {}
}
Get-Process -Name 'rmediy' -ErrorAction SilentlyContinue | Stop-Process -Force
Start-Sleep -Milliseconds 800   # let Windows release the file handle

Copy-Item (Join-Path $repo '.tmp\rmediy.exe') (Join-Path $InstallDir 'rmediy.exe') -Force

# config.yaml is yours once it exists; an update must never overwrite it.
$cfg = Join-Path $InstallDir 'config.yaml'
if (-not (Test-Path $cfg) -and -not (Test-Path (Join-Path $repo 'config.yaml'))) {
    # A fresh clone has none. RMEdiy writes one for this machine only.
    Write-Output "    RMEdiy will write a starting config.yaml on its first run"
} elseif (-not (Test-Path $cfg)) {
    Copy-Item (Join-Path $repo 'config.yaml') $cfg
    Write-Output "    seeded config.yaml from the repo (edit it in $InstallDir)"
} else {
    Write-Output "    kept the existing config.yaml"
}

# ----------------------------------------------------------- logon task
Write-Step "register the logon task '$TaskName'"
$action  = New-ScheduledTaskAction -Execute (Join-Path $InstallDir 'rmediy.exe') `
                                   -Argument '-headless' -WorkingDirectory $InstallDir
if ($AtStartup) {
    $trigger   = New-ScheduledTaskTrigger -AtStartup
    $principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' `
                                            -LogonType ServiceAccount -RunLevel Highest
} else {
    $trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
    # Interactive session, ordinary rights: it needs the desktop, not privilege.
    $principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" `
                                            -LogonType Interactive -RunLevel Limited
}
$settings  = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries `
                -DontStopIfGoingOnBatteries -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1) `
                -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew

Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger `
    -Principal $principal -Settings $settings -Force | Out-Null

if (-not $NoStart) {
    Write-Step "start"
    Start-ScheduledTask -TaskName $TaskName
    # The HTTP port is device.server.port, and it is quoted in config.yaml.
    # A bare /^\s*port:/ scan finds totalmix's 7001 first and then reports the
    # server unhealthy while it is running perfectly well on 3333.
    $port = 3333
    $lines = Get-Content $cfg
    $inServer = $false
    foreach ($line in $lines) {
        if ($line -match '^\s*server:\s*$') { $inServer = $true; continue }
        if ($inServer) {
            if ($line -match '^\s*port:\s*"?(\d+)"?\s*$') { $port = [int]$Matches[1]; break }
            # Left the block: a key at the same or shallower indent than "server:".
            if ($line -match '^\S') { break }
        }
    }
    $ok = $false
    foreach ($i in 1..30) {
        Start-Sleep -Milliseconds 700
        try {
            Invoke-WebRequest "http://127.0.0.1:$port/api/status" -UseBasicParsing -TimeoutSec 3 | Out-Null
            $ok = $true; break
        } catch {}
    }
    if ($ok) { Write-Output "    healthy on http://127.0.0.1:$port" }
    else {
        Write-Output "    did NOT answer on port $port."
        Write-Output "    With require_auth_for_reads on, loopback must be in auth.trusted_networks."
        Write-Output "    Check the task's Last Run Result in Task Scheduler."
    }
}

Write-Output ""
Write-Output "Installed : $InstallDir"
Write-Output "Config    : $cfg"
Write-Output ("Variant   : " + $(if ($ScreenCapture) { "screen capture included" } else { "default, no screen capture" }))
Write-Output ("Starts    : " + $(if ($AtStartup) { "at boot as SYSTEM (no sign-in needed)" } else { "at your logon, in your session" }))
Write-Output "Update    : run this script again (keep the same -ScreenCapture and -AudioCapture choice)"
Write-Output "Remove    : tools\install.ps1 -Uninstall"
