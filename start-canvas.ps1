# XHCY Canvas one-click launcher (ASCII only on purpose: no encoding issues)
# Started by start-canvas.bat, or run with: powershell -ExecutionPolicy Bypass -File start-canvas.ps1
param([switch]$NoOpen, [switch]$SkipComfy)

$ErrorActionPreference = "Continue"

$Proj      = "E:\canvas-proj"
$ComfyDir  = "F:\Program Files\ComfyUI-xinghuo\ComfyUI"
$Python    = "F:\Program Files\ComfyUI-xinghuo\python\python.exe"
$Node      = "C:\Program Files\nodejs\node.exe"
$ComfyArgs = @("main.py","--port","8198","--use-sage-attention","--preview-method","latent2rgb","--highvram","--disable-cuda-malloc","--enable-cors-header","*")
$CanvasUrl = "http://127.0.0.1:3000"

function Test-Port([int]$Port) {
    return [bool](Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue)
}

function Get-PortOwner([int]$Port) {
    $conn = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($conn) { return $conn.OwningProcess }
    return 0
}

function Test-Cors([int]$Port) {
    try {
        $resp = Invoke-WebRequest -UseBasicParsing -Uri "http://127.0.0.1:$Port/system_stats" -Headers @{ Origin = $CanvasUrl } -TimeoutSec 4
        return [bool]($resp.Headers["Access-Control-Allow-Origin"])
    } catch {
        return $false
    }
}

function Stop-PortOwner([int]$Port) {
    $owner = Get-PortOwner $Port
    if ($owner -gt 0) {
        try { Stop-Process -Id $owner -Force -ErrorAction SilentlyContinue } catch { }
        Start-Sleep -Seconds 3
    }
}

function Wait-ForPort([int]$Port, [int]$Seconds) {
    for ($i = 0; $i -lt $Seconds; $i++) {
        if (Test-Port $Port) { return $true }
        Start-Sleep -Seconds 1
    }
    return $false
}

Write-Host "=========================================="
Write-Host "  XHCY Canvas - one click startup"
Write-Host "=========================================="
Write-Host ""

# ---------- 1) ComfyUI : must be running AND allow CORS from the canvas ----------
if ($SkipComfy) {
    Write-Host "[1/4] ComfyUI skipped (canvas-only mode: you can edit cards, but generation needs ComfyUI)."
} else {
Write-Host "[1/4] ComfyUI on port 8198 ..."
if (Test-Port 8198) {
    if (Test-Cors 8198) {
        Write-Host "      already running with CORS, skip."
    } else {
        Write-Host "      running WITHOUT cross-origin support (started by the launcher), restarting it ..."
        Stop-PortOwner 8198
        Start-Process -FilePath $Python -ArgumentList $ComfyArgs -WorkingDirectory $ComfyDir -WindowStyle Hidden
        Write-Host "      restarted, loading nodes (1-3 min)."
    }
} else {
    Start-Process -FilePath $Python -ArgumentList $ComfyArgs -WorkingDirectory $ComfyDir -WindowStyle Hidden
    Write-Host "      starting, loading nodes (1-3 min)."
}
}

# ---------- 2) Canvas web (vite dev server) ----------
Write-Host "[2/4] Canvas web on port 3000 ..."
if (Test-Port 3000) {
    Write-Host "      already running, skip."
} else {
    Start-Process -FilePath $Node -ArgumentList "node_modules/vite/bin/vite.js","--host","0.0.0.0","--port","3000" -WorkingDirectory (Join-Path $Proj "web") -WindowStyle Hidden
    Write-Host "      starting."
}

# ---------- 3) Local CORS proxy (required for upstream API access) ----------
Write-Host "[3/4] Local API proxy on port 23210 ..."
if (Test-Port 23210) {
    Write-Host "      already running, skip."
} else {
    Start-Process -FilePath $Node -ArgumentList (Join-Path $Proj "cors-proxy.mjs") -WindowStyle Hidden -RedirectStandardOutput (Join-Path $Proj "_proxy.log") -RedirectStandardError (Join-Path $Proj "_proxy.err.log")
    Write-Host "      starting (canvas uses it to reach your API without CORS blocks)."
}

# ---------- 4) Canvas agent (Codex bridge) ----------
Write-Host "[4/4] Canvas Agent on port 17371 ..."
if (Test-Port 17371) {
    Write-Host "      already running, skip."
} else {
    Start-Process -FilePath $Node -ArgumentList "dist/index.js" -WorkingDirectory (Join-Path $Proj "canvas-agent") -WindowStyle Hidden
    Write-Host "      starting."
}

# ---------- wait + open ----------
Write-Host ""
Write-Host "Waiting for the canvas ..."
$ok = Wait-ForPort 3000 40
if (-not $ok) { Write-Host "      port 3000 did not come up, check the Canvas Web window." }

if (-not $NoOpen) { Start-Process $CanvasUrl }

Write-Host ""
Write-Host "Canvas : $CanvasUrl"
Write-Host "Agent  : http://127.0.0.1:17371"
if ($SkipComfy) {
    Write-Host "ComfyUI: not started (canvas-only mode)"
} else {
    Write-Host "ComfyUI: http://127.0.0.1:8198"
    if (-not (Test-Cors 8198)) {
        Write-Host ""
        Write-Host "NOTE: ComfyUI still has no CORS. If it is still loading, run this launcher again later."
    }
}
Start-Sleep -Seconds 4
