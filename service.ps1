<#
.SYNOPSIS
    PCB 鑽孔機裝配 SOP 系統 - 背景服務與開機自動啟動管理器 (service.ps1)

.DESCRIPTION
    指令：
      .\service.ps1 install    註冊 Windows 登入自動啟動（含 watchdog）並啟動背景服務
      .\service.ps1 uninstall  移除 Windows 自動啟動並停止背景服務 + watchdog
      .\service.ps1 start      啟動背景服務（pythonw.exe 無視窗）— 手動啟動，不含 watchdog
      .\service.ps1 stop       停止背景服務 + watchdog（完全停止；要再啟動用 start 或 install）
      .\service.ps1 restart    重新啟動背景服務（若已註冊自動啟動，會恢復 watchdog）
      .\service.ps1 status     顯示自動啟動 / 服務 / watchdog 狀態、port 8600 與最新日誌
      .\service.ps1 watch      運行 watchdog：每 15 秒檢查服務，停掉就自動重啟（自動啟動會註冊此指令）
#>

param(
    [Parameter(Position = 0)]
    [ValidateSet("install", "uninstall", "start", "stop", "restart", "status", "watch")]
    [string]$Action = "status"
)

$ErrorActionPreference = "Stop"
$ProjectDir = $PSScriptRoot
$PythonwExe = Join-Path $ProjectDir ".venv\Scripts\pythonw.exe"
$RunScript  = Join-Path $ProjectDir "run.py"
$PidFile    = Join-Path $ProjectDir "server.pid"
$LogFile    = Join-Path $ProjectDir "server.log"
$Port       = 8600
$WatchInterval = 15   # watchdog 檢查間隔（秒）

# 啟動前等待相依埠（8599/moto）先 listen，確保 8600 排在 8599 之後啟動；0 = 不等待
$WaitForPort    = 8599
$WaitTimeoutSec = 120  # 最長等待秒數（超時後照常啟動，避免永久卡住）
$WaitPollSec    = 2    # 等待輪詢間隔（秒）

$RunRegPath = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run"
$RegName    = "PcbSopService"
$TaskName   = "PcbSopService"

# 自動啟動指令：隱藏視窗執行 watchdog（服務當掉會自動重啟）
$WatchCmd = 'powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + $ProjectDir + '\service.ps1" watch'

function Get-ListeningPid {
    $conn = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($conn) { return $conn.OwningProcess }
    return $null
}

function Get-LanIp {
    # 動態取得本機 LAN IPv4（排除迴圈 / APIPA），避免硬編碼 IP
    $ip = Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
        Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' } |
        Select-Object -First 1 -ExpandProperty IPAddress
    return $ip
}

function Test-PortListening {
    param([int]$TestPort)
    $conn = Get-NetTCPConnection -LocalPort $TestPort -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
    return ($null -ne $conn)
}

function Wait-ForDependencyPort {
    # 等待相依埠（例如 8599/moto）listen 之後才啟動，確保本服務排在它後面
    if (-not $WaitForPort) { return }
    if (Test-PortListening $WaitForPort) { return }
    Write-Host "[WAIT] Port $WaitForPort (dependency) not listening; waiting up to ${WaitTimeoutSec}s before starting..." -ForegroundColor Yellow
    $elapsed = 0
    while ($elapsed -lt $WaitTimeoutSec) {
        Start-Sleep -Seconds $WaitPollSec
        $elapsed += $WaitPollSec
        if (Test-PortListening $WaitForPort) {
            Write-Host "[WAIT] Port $WaitForPort listening after ${elapsed}s; starting now." -ForegroundColor Green
            return
        }
    }
    Write-Host "[WARN] Port $WaitForPort still not listening after ${WaitTimeoutSec}s; starting anyway." -ForegroundColor Yellow
}

function Get-WatchdogProcess {
    # 辨識 watchdog：本專案目錄下執行 "service.ps1 watch" 的 PowerShell 程序
    try {
        Get-CimInstance Win32_Process -Filter "Name = 'powershell.exe' OR Name = 'pwsh.exe'" -ErrorAction Stop |
            Where-Object {
                $_.CommandLine -and
                $_.CommandLine -match [regex]::Escape("$ProjectDir\service.ps1") -and
                $_.CommandLine -match '\bwatch\b'
            }
    } catch {
        return $null
    }
}

function Get-ServiceProcess {
    if (Test-Path $PidFile) {
        $rawPid = (Get-Content $PidFile -ErrorAction SilentlyContinue | Select-Object -First 1)
        if ($null -ne $rawPid) {
            $rawPid = $rawPid.Trim()
            if ($rawPid -match '^\d+$') {
                $proc = Get-Process -Id ([int]$rawPid) -ErrorAction SilentlyContinue
                if ($proc -and $proc.ProcessName -like "python*") {
                    return $proc
                }
            }
        }
    }
    $listenPid = Get-ListeningPid
    if ($listenPid) {
        $proc = Get-Process -Id $listenPid -ErrorAction SilentlyContinue
        if ($proc) {
            return $proc
        }
    }
    return $null
}

function Start-PcbSopService {
    $existing = Get-ServiceProcess
    if ($existing) {
        Write-Host "[OK] PcbSop service is already running (PID: $($existing.Id), Port: $Port)" -ForegroundColor Green
        return
    }
    Wait-ForDependencyPort
    if (-not (Test-Path $PythonwExe)) {
        throw "Virtualenv pythonw.exe not found: $PythonwExe"
    }
    try {
        $null = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{
            CommandLine      = "$PythonwExe $RunScript"
            CurrentDirectory = $ProjectDir
        } -ErrorAction Stop
    } catch {
        Start-Process -FilePath $PythonwExe -ArgumentList $RunScript -WorkingDirectory $ProjectDir
    }
    # 輪詢等待服務啟動完成（最多等 8 秒），避免 Flask 載入耗時而誤報 [WARN]
    $proc = $null
    for ($i = 0; $i -lt 16; $i++) {
        Start-Sleep -Milliseconds 500
        $proc = Get-ServiceProcess
        if ($proc) { break }
    }
    if ($proc) {
        Write-Host "[OK] PcbSop background service started! (PID: $($proc.Id))" -ForegroundColor Green
        Write-Host "     Local URL : http://localhost:$Port" -ForegroundColor Cyan
        $lanIp = Get-LanIp
        if ($lanIp) {
            Write-Host "     LAN URL   : http://${lanIp}:${Port}" -ForegroundColor Cyan
        }
    } else {
        Write-Host "[WARN] Start command issued. Check log file: $LogFile" -ForegroundColor Yellow
    }
}

function Stop-PcbSopWatchdog {
    $wd = Get-WatchdogProcess
    if ($wd) {
        $pids = ($wd | ForEach-Object { $_.ProcessId }) -join ', '
        foreach ($p in $wd) {
            Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
        }
        Write-Host "[OK] Stopped watchdog (PID: $pids)." -ForegroundColor Green
    }
}

function Start-PcbSopWatchdog {
    $existing = Get-WatchdogProcess
    if ($existing) {
        Write-Host "[OK] Watchdog is already running (PID: $(($existing | ForEach-Object { $_.ProcessId }) -join ', '))." -ForegroundColor Green
        return
    }
    try {
        $null = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{
            CommandLine      = $WatchCmd
            CurrentDirectory = $ProjectDir
        } -ErrorAction Stop
    } catch {
        $null = Start-Process -FilePath "powershell.exe" -ArgumentList @(
            "-NoProfile", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden",
            "-File", (Join-Path $ProjectDir "service.ps1"), "watch"
        ) -WindowStyle Hidden
    }
    Start-Sleep -Seconds 2
    $wd = Get-WatchdogProcess
    if ($wd) {
        Write-Host "[OK] Watchdog started (PID: $(($wd | ForEach-Object { $_.ProcessId }) -join ', '))." -ForegroundColor Green
    } else {
        Write-Host "[WARN] Watchdog start failed. Run .\service.ps1 status to check." -ForegroundColor Yellow
    }
}

function Watch-PcbSopService {
    Write-Host "[WATCH] Watchdog running: checks every $WatchInterval s, auto-restarts if service is down (Ctrl+C to exit)." -ForegroundColor Cyan
    while ($true) {
        $proc = Get-ServiceProcess
        if (-not $proc) {
            if (Get-ListeningPid) {
                # port 被「其他」程序佔用 → 別重複啟動（避免 crash loop）
                Write-Host "[WATCH] $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') Port $Port held by another process; skipping restart." -ForegroundColor Yellow
            } else {
                Write-Host "[WATCH] $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') Service not running, restarting..." -ForegroundColor Yellow
                try {
                    Start-PcbSopService
                } catch {
                    Write-Host "[WATCH] Restart failed: $_ (will retry next round)" -ForegroundColor Red
                }
            }
        }
        Start-Sleep -Seconds $WatchInterval
    }
}

function Stop-PcbSopService {
    # 先停 watchdog，避免它把我們正在停的服務又自動重啟
    Stop-PcbSopWatchdog
    $proc = Get-ServiceProcess
    if (-not $proc) {
        Write-Host "[INFO] PcbSop service is not running." -ForegroundColor Gray
        if (Test-Path $PidFile) { Remove-Item $PidFile -Force -ErrorAction SilentlyContinue }
        return
    }
    $targetPid = $proc.Id
    & taskkill.exe /PID $targetPid /T /F 2>$null | Out-Null
    Stop-Process -Id $targetPid -Force -ErrorAction SilentlyContinue
    for ($i = 0; $i -lt 15; $i++) {
        Start-Sleep -Milliseconds 300
        if (-not (Get-ListeningPid)) { break }
    }
    if (Test-Path $PidFile) { Remove-Item $PidFile -Force -ErrorAction SilentlyContinue }
    Write-Host "[OK] Stopped PcbSop background service (PID: $targetPid)." -ForegroundColor Green
}

function Install-AutoStart {
    Set-ItemProperty -Path $RunRegPath -Name $RegName -Value $WatchCmd -Type String
    Write-Host "[OK] Registered Windows Auto-Start (with watchdog): HKCU Run -> $RegName" -ForegroundColor Green
    Write-Host "     Command : $WatchCmd" -ForegroundColor Gray

    Start-PcbSopService
    Start-PcbSopWatchdog
}

function Uninstall-AutoStart {
    $prop = Get-ItemProperty -Path $RunRegPath -Name $RegName -ErrorAction SilentlyContinue
    if ($null -ne $prop) {
        Remove-ItemProperty -Path $RunRegPath -Name $RegName -ErrorAction SilentlyContinue
        Write-Host "[OK] Removed Registry Auto-Start entry ($RegName)" -ForegroundColor Green
    }
    try {
        $null = & schtasks.exe /Delete /TN $TaskName /F 2>&1
    } catch {}
    Stop-PcbSopService
}

function Show-Status {
    $proc = Get-ServiceProcess
    $wd = Get-WatchdogProcess
    $prop = Get-ItemProperty -Path $RunRegPath -Name $RegName -ErrorAction SilentlyContinue
    $regVal = if ($null -ne $prop) { $prop.$RegName } else { $null }

    Write-Host "====================================================" -ForegroundColor DarkCyan
    Write-Host " PcbSop (PCB 鑽孔機裝配 SOP) Service Status" -ForegroundColor Cyan
    Write-Host "====================================================" -ForegroundColor DarkCyan

    if ($regVal) {
        Write-Host " Auto-Start : ENABLED (HKCU\...\Run\$RegName)" -ForegroundColor Green
        Write-Host " Command    : $regVal" -ForegroundColor Gray
    } else {
        Write-Host " Auto-Start : DISABLED (Run '.\service.ps1 install' to enable)" -ForegroundColor Yellow
    }

    if ($proc) {
        Write-Host " Service    : RUNNING" -ForegroundColor Green
        Write-Host " Process    : PID $($proc.Id) ($($proc.ProcessName))" -ForegroundColor Gray
        $lanIp = Get-LanIp
        $lanPart = if ($lanIp) { " (LAN: http://${lanIp}:${Port})" } else { "" }
        Write-Host " URL        : http://localhost:$Port$lanPart" -ForegroundColor Cyan
    } else {
        Write-Host " Service    : STOPPED" -ForegroundColor Red
    }

    if ($wd) {
        Write-Host " Watchdog   : RUNNING (PID $(($wd | ForEach-Object { $_.ProcessId }) -join ', '))" -ForegroundColor Green
    } else {
        Write-Host " Watchdog   : STOPPED" -ForegroundColor Gray
    }

    if (Test-Path $LogFile) {
        Write-Host "----------------------------------------------------" -ForegroundColor DarkGray
        Write-Host " Recent Logs ($LogFile):" -ForegroundColor Gray
        Get-Content $LogFile -Encoding UTF8 -Tail 5 | ForEach-Object { Write-Host "   $_" -ForegroundColor DarkGray }
    }
    Write-Host "====================================================" -ForegroundColor DarkCyan
}

switch ($Action) {
    "install"   { Install-AutoStart }
    "uninstall" { Uninstall-AutoStart }
    "start"     { Start-PcbSopService }
    "stop"      { Stop-PcbSopService }
    "restart"   {
        Stop-PcbSopService
        Start-PcbSopService
        $reg = Get-ItemProperty -Path $RunRegPath -Name $RegName -ErrorAction SilentlyContinue
        if ($null -ne $reg) {
            Start-PcbSopWatchdog
        }
    }
    "status"    { Show-Status }
    "watch"     { Watch-PcbSopService }
}