# 星火画布一键启动（由 start-canvas.bat 启动，或手动：powershell -ExecutionPolicy Bypass -File start-canvas.ps1）
# 注意：本文件含中文，必须存成 UTF-8 带 BOM，否则 Windows PowerShell 5.1 读中文会乱码。
param([switch]$NoOpen, [switch]$SkipComfy)

$ErrorActionPreference = "Continue"

# 项目根目录 = 本脚本所在目录。整个文件夹搬到任何位置都能用，不要再写死盘符路径。
$Proj = $PSScriptRoot
if (-not $Proj) { $Proj = Split-Path -Parent $MyInvocation.MyCommand.Path }

# ComfyUI 装在项目之外，路径按你自己机器的安装位置改这两行就行。
$ComfyDir  = "F:\Program Files\ComfyUI-xinghuo\ComfyUI"
$Python    = "F:\Program Files\ComfyUI-xinghuo\python\python.exe"

# Node 优先用 PATH 里的，找不到再用默认安装位置。
$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if ($nodeCmd) { $Node = $nodeCmd.Source } else { $Node = "C:\Program Files\nodejs\node.exe" }

$ComfyArgs = @("main.py","--port","8198","--use-sage-attention","--preview-method","latent2rgb","--highvram","--disable-cuda-malloc","--enable-cors-header","*")
$CanvasUrl = "http://127.0.0.1:3000"
$AgentUrl  = "http://127.0.0.1:17371"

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

function Test-AgentHealth {
    try {
        $resp = Invoke-WebRequest -UseBasicParsing -Uri "$AgentUrl/health" -TimeoutSec 3
        return $resp.StatusCode -eq 200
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

# ---------- 4) Canvas agent: start in a VISIBLE window so errors are seen ----------
Write-Host "[4/4] Canvas Agent on port 17371 ..."
$AgentDir = Join-Path $Proj "canvas-agent"
if (Test-Port 17371) {
    Write-Host "      port 17371 is already in use, will health-check it below."
} elseif (-not (Test-Path (Join-Path $AgentDir "dist\index.js"))) {
    Write-Host "      canvas-agent is not built yet (dist\index.js missing), will report below."
} else {
    $agentCmd = "`$Host.UI.RawUI.WindowTitle = '星火画布 Agent — 不要关这个窗口，关了画布就连不上'; & '$Node' 'dist/index.js'"
    Start-Process -FilePath "powershell.exe" -ArgumentList @("-NoExit", "-NoProfile", "-Command", $agentCmd) -WorkingDirectory $AgentDir
    Write-Host "      started in its own window (title: 星火画布 Agent). Keep that window OPEN."
}

# ---------- wait for canvas + agent health check ----------
Write-Host ""
Write-Host "Waiting for the canvas ..."
$ok = Wait-ForPort 3000 40
if (-not $ok) { Write-Host "      port 3000 did not come up, check the Canvas Web window." }

Write-Host "Checking the local Agent (up to 30s) ..."
$agentOk = $false
for ($i = 0; $i -lt 30; $i++) {
    if (Test-AgentHealth) { $agentOk = $true; break }
    Start-Sleep -Seconds 1
}

if (-not $agentOk) {
    Write-Host ""
    Write-Host "==== 本地 Agent 没连上，画布打开了也用不了 Agent，先别急着开网页 ===="
    Write-Host "按顺序排查："
    Write-Host "1) 看标题为「星火画布 Agent」的窗口里的报错，那是最准的原因；关掉重开本脚本前，先把那个窗口关掉。"
    Write-Host "2) 如果 Agent 窗口压根没弹出来，或者里面提示找不到模块/文件：多半是依赖没装或还没构建。到 canvas-agent 目录依次运行："
    Write-Host "     npm install"
    Write-Host "     npm run build"
    Write-Host "   然后重新运行本脚本。"
    if (Test-Port 17371) {
        Write-Host "3) 17371 端口已经被别的程序占用了（占用的不是能正常应答的 Agent）：关掉占用端口的程序，或重启电脑后再运行本脚本。"
    }
    Write-Host ""
    Read-Host "排查完按回车关闭本窗口"
    return
}

Write-Host "Agent 已就绪，再去打开画布网页。"
if (-not $NoOpen) { Start-Process $CanvasUrl }

Write-Host ""
Write-Host "Canvas : $CanvasUrl"
Write-Host "Agent  : $AgentUrl"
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
