# 星火画布一键启动（由 start-canvas.bat 启动，或手动：powershell -ExecutionPolicy Bypass -File start-canvas.ps1）
# 注意：本文件含中文，必须存成 UTF-8 带 BOM，否则 Windows PowerShell 5.1 读中文会乱码。
# 模式：默认 dev（开发版，行为与以前一致）；-Prod 启动生产版（vite preview，打开更快，
# 源码更新后首次启动会先在本机构建约 1 分钟）；-Dev 显式回退开发版。双击入口：
# start-canvas-only.bat = dev，start-canvas-prod.bat = prod（都跳过 ComfyUI）。
param([switch]$NoOpen, [switch]$SkipComfy, [switch]$Prod, [switch]$Dev)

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
$WebDir    = Join-Path $Proj "web"

# 默认 dev：不带参数双击的习惯不变。-Prod 才切生产版。
$Mode = "dev"
if ($Prod) { $Mode = "prod" }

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

# ---- 模式判定（纯逻辑）：dev 首页引 /src/main.tsx，prod 首页引 /assets/index-<hash>.js ----
function Get-CanvasModeFromHtml([string]$Html) {
    if (-not $Html) { return "unknown" }
    if ($Html -match '/src/main\.tsx') { return "dev" }
    if ($Html -match '/assets/index-[^"\s]+\.js') { return "prod" }
    return "unknown"
}

# 抓 3000 首页判断当前跑的是哪个模式；识别不了/抓不到一律 "unknown"，绝不当成已启动。
function Get-RunningCanvasMode {
    for ($attempt = 0; $attempt -lt 3; $attempt++) {
        try {
            $resp = Invoke-WebRequest -UseBasicParsing -Uri $CanvasUrl -TimeoutSec 5
            $found = Get-CanvasModeFromHtml $resp.Content
            if ($found -ne "unknown") { return $found }
        } catch {
            # 端口在监听但 HTTP 没正常应答，稍等重试，最终仍按 unknown 处理。
        }
        if ($attempt -lt 2) { Start-Sleep -Seconds 1 }
    }
    return "unknown"
}

# ---- 构建新鲜度（纯逻辑）：dist 缺失/构建戳缺失或损坏/源码比构建戳新，都要重建 ----
function Test-BuildNeeded([datetime]$SourceLatest, [string]$StampText, [bool]$HasDistIndex) {
    if (-not $HasDistIndex) { return $true }
    if (-not $StampText) { return $true }
    $stamp = [datetime]::MinValue
    $styles = [System.Globalization.DateTimeStyles]::AssumeUniversal -bor [System.Globalization.DateTimeStyles]::AdjustToUniversal
    $parsed = [datetime]::TryParse($StampText.Trim(), [System.Globalization.CultureInfo]::InvariantCulture, $styles, [ref]$stamp)
    if (-not $parsed) { return $true }
    return ($SourceLatest.ToUniversalTime() -gt $stamp)
}

# 源码最新修改时间：web/src + web/public 全部文件，外加会影响构建产物的配置文件。
# vite.config.ts 构建时会读 ../VERSION 和 ../CHANGELOG.md，所以一并算进去。
function Get-SourceLatestTime {
    $files = @()
    $files += Get-ChildItem -LiteralPath (Join-Path $WebDir "src") -Recurse -File -ErrorAction SilentlyContinue
    $files += Get-ChildItem -LiteralPath (Join-Path $WebDir "public") -Recurse -File -ErrorAction SilentlyContinue
    $configNames = @("index.html", "package.json", "package-lock.json", "vite.config.ts", "tsconfig.json", "postcss.config.mjs", "components.json")
    foreach ($name in $configNames) {
        $path = Join-Path $WebDir $name
        if (Test-Path -LiteralPath $path) { $files += Get-Item -LiteralPath $path }
    }
    $files += Get-ChildItem -LiteralPath $WebDir -Filter ".env*" -File -Force -ErrorAction SilentlyContinue
    foreach ($name in @("VERSION", "CHANGELOG.md")) {
        $path = Join-Path $Proj $name
        if (Test-Path -LiteralPath $path) { $files += Get-Item -LiteralPath $path }
    }
    if ($files.Count -eq 0) { return $null }
    return ($files | Measure-Object -Property LastWriteTime -Maximum).Maximum
}

function Read-BuildStamp {
    $stampPath = Join-Path $WebDir "dist\.build-stamp"
    if (-not (Test-Path -LiteralPath $stampPath)) { return "" }
    try {
        return [string](Get-Content -LiteralPath $stampPath -Raw -ErrorAction Stop)
    } catch {
        return ""
    }
}

function Show-LogTail([string]$LogPath, [string]$ErrLogPath) {
    foreach ($path in @($LogPath, $ErrLogPath)) {
        if (Test-Path -LiteralPath $path) {
            Write-Host "---- $path（最后 40 行）----"
            Get-Content -LiteralPath $path -Tail 40 -Encoding UTF8 -ErrorAction SilentlyContinue | ForEach-Object { Write-Host "    $_" }
        }
    }
}

# 生产版构建：先构建到 dist-next，成功才换名上线（旧 dist 留 dist-prev）；
# 失败/超时保留旧 dist 原样不动并返回 $false，调用方停下报错，绝不假启动。
function Invoke-ProdBuild([datetime]$SourceLatest) {
    $distDir = Join-Path $WebDir "dist"
    $nextDir = Join-Path $WebDir "dist-next"
    $prevDir = Join-Path $WebDir "dist-prev"
    $buildLog = Join-Path $Proj "_build.log"
    $buildErrLog = Join-Path $Proj "_build.err.log"

    # 删目录前先确认删的确实是本脚本管的两个目录，防止路径拼错误删。
    if ((Split-Path $nextDir -Leaf) -ne "dist-next" -or (Split-Path $prevDir -Leaf) -ne "dist-prev") {
        Write-Host "      构建目录路径异常（$nextDir），已停下，没有动任何文件。"
        return $false
    }

    $npmCmd = Get-Command npm.cmd -ErrorAction SilentlyContinue
    if ($npmCmd) {
        $Npm = $npmCmd.Source
    } else {
        $Npm = Join-Path (Split-Path -Parent $Node) "npm.cmd"
    }
    if (-not (Test-Path -LiteralPath $Npm)) {
        Write-Host "      找不到 npm（$Npm），没法构建生产版。先装好 Node.js（含 npm）再重试，或双击 start-canvas-only.bat 用开发版。"
        return $false
    }

    try {
        if (Test-Path -LiteralPath $nextDir) { Remove-Item -LiteralPath $nextDir -Recurse -Force -ErrorAction Stop }
    } catch {
        Write-Host "      旧的 dist-next 删不掉：$($_.Exception.Message)"
        Write-Host "      可能有程序正占着它。关掉相关窗口后重新运行。"
        return $false
    }

    Write-Host "      源码有更新（或还没构建过），先在本机构建生产版。"
    Write-Host "      构建大约需要 1 分钟（慢一点的机器几分钟），期间不要关这个窗口，也不要重复双击。"
    $startedAt = Get-Date
    try {
        $proc = Start-Process -FilePath $Npm -ArgumentList @("run", "build", "--", "--outDir", "dist-next") -WorkingDirectory $WebDir -WindowStyle Hidden -PassThru -RedirectStandardOutput $buildLog -RedirectStandardError $buildErrLog -ErrorAction Stop
    } catch {
        Write-Host "      构建进程没能启动：$($_.Exception.Message)"
        return $false
    }
    $null = $proc.Handle
    $deadline = $startedAt.AddSeconds(600)
    $lastReport = 0
    while (-not $proc.HasExited) {
        $elapsed = [int]((Get-Date) - $startedAt).TotalSeconds
        if ((Get-Date) -gt $deadline) {
            Write-Host "      构建超过 10 分钟还没结束，按卡死处理，正在结束构建进程 ..."
            try { & taskkill.exe /PID $proc.Id /T /F | Out-Null } catch { }
            Show-LogTail $buildLog $buildErrLog
            return $false
        }
        if ($elapsed -ge ($lastReport + 15)) {
            $lastReport = $elapsed
            Write-Host "      还在构建，已等待约 $elapsed 秒 ..."
        }
        Start-Sleep -Seconds 2
    }
    $proc.WaitForExit()
    $elapsed = [int]((Get-Date) - $startedAt).TotalSeconds

    if ($proc.ExitCode -ne 0) {
        Write-Host "      构建失败（退出码 $($proc.ExitCode)，用时约 $elapsed 秒），报错原文如下："
        Show-LogTail $buildLog $buildErrLog
        return $false
    }
    if (-not (Test-Path -LiteralPath (Join-Path $nextDir "index.html"))) {
        Write-Host "      构建命令说成功了，但 dist-next\index.html 不存在，按失败处理。日志如下："
        Show-LogTail $buildLog $buildErrLog
        return $false
    }

    # 构建戳记的是这次构建吃进去的源码最新时间；构建期间源码再变，下次启动会再重建。
    try {
        $SourceLatest.ToUniversalTime().ToString("o") | Set-Content -LiteralPath (Join-Path $nextDir ".build-stamp") -Encoding ASCII -ErrorAction Stop
    } catch {
        Write-Host "      构建戳写不进去：$($_.Exception.Message)，按失败处理，旧 dist 未动。"
        return $false
    }

    # 换名上线：dist -> dist-prev，dist-next -> dist。第二步失败就把旧的换回来。
    try {
        if (Test-Path -LiteralPath $prevDir) { Remove-Item -LiteralPath $prevDir -Recurse -Force -ErrorAction Stop }
        if (Test-Path -LiteralPath $distDir) { Move-Item -LiteralPath $distDir -Destination $prevDir -ErrorAction Stop }
        try {
            Move-Item -LiteralPath $nextDir -Destination $distDir -ErrorAction Stop
        } catch {
            $swapError = $_.Exception.Message
            if ((Test-Path -LiteralPath $prevDir) -and -not (Test-Path -LiteralPath $distDir)) {
                try { Move-Item -LiteralPath $prevDir -Destination $distDir -ErrorAction Stop } catch { }
            }
            Write-Host "      新构建换名上线失败：$swapError（已尝试把旧 dist 换回原位）。"
            return $false
        }
    } catch {
        Write-Host "      换名上线失败：$($_.Exception.Message)。旧 dist 仍在原位或 dist-prev 里，没有被覆盖。"
        return $false
    }

    Write-Host "      构建成功（用时约 $elapsed 秒），旧版本保留在 web\dist-prev。"
    return $true
}

function Show-Fatal([string[]]$Lines) {
    Write-Host ""
    foreach ($line in $Lines) { Write-Host $line }
    Write-Host ""
    Read-Host "按回车关闭本窗口"
}

Write-Host "=========================================="
Write-Host "  XHCY Canvas - one click startup"
Write-Host "=========================================="
Write-Host ""

if ($Prod -and $Dev) {
    Show-Fatal @("==== -Prod 和 -Dev 不能同时传 ====", "想用生产版就只传 -Prod（或双击 start-canvas-prod.bat），想用开发版就不传参（或双击 start-canvas-only.bat）。")
    return
}
if ($Mode -eq "prod") {
    Write-Host "模式：生产版 prod（打开更快；源码更新后首次启动会先构建约 1 分钟）"
} else {
    Write-Host "模式：开发版 dev（默认；生产版双击 start-canvas-prod.bat）"
}
Write-Host ""

# ---------- 0) 3000 已被占时先验模式：对不上就停下，禁止静默 skip 假启动 ----------
$WebAlreadyRunning = $false
if (Test-Port 3000) {
    $runningMode = Get-RunningCanvasMode
    if ($runningMode -ne $Mode) {
        if ($runningMode -eq "unknown") {
            $runningText = "占着 3000 的程序不是能识别的星火画布（或没正常应答）"
        } elseif ($runningMode -eq "prod") {
            $runningText = "3000 上已经跑着生产版 prod"
        } else {
            $runningText = "3000 上已经跑着开发版 dev"
        }
        Show-Fatal @(
            "==== 3000 端口已被占用，这次没有启动 ====",
            "$runningText，而这次要启动的是 $Mode 模式。",
            "先把旧的画布窗口关掉（开发版/生产版的 web 窗口，或占着 3000 的那个程序），再重新双击运行。",
            "脚本不会假装启动成功，也不会自动结束不认识的进程。"
        )
        return
    }
    if ($Mode -eq "prod") {
        # 生产版已在跑但源码更新过：它服务的还是旧 dist，刷新也看不到新版。
        $sourceLatest = Get-SourceLatestTime
        $hasDistIndex = Test-Path -LiteralPath (Join-Path $WebDir "dist\index.html")
        if ($sourceLatest -and (Test-BuildNeeded $sourceLatest (Read-BuildStamp) $hasDistIndex)) {
            Show-Fatal @(
                "==== 生产版已在运行，但源码已经更新 ====",
                "现在 3000 上跑的是旧构建，刷新页面看到的仍是旧版。",
                "先关掉旧的生产版窗口，再重新双击 start-canvas-prod.bat，它会自动重新构建（约 1 分钟）后启动新版。"
            )
            return
        }
    }
    $WebAlreadyRunning = $true
}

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

# ---------- 2) Canvas web：dev = vite dev server，prod = 构建后 vite preview ----------
Write-Host "[2/4] Canvas web on port 3000 ($Mode) ..."
if ($WebAlreadyRunning) {
    Write-Host "      already running in $Mode mode, skip."
} else {
    $viteJs = Join-Path $WebDir "node_modules\vite\bin\vite.js"
    if (-not (Test-Path -LiteralPath $Node)) {
        Show-Fatal @("==== 找不到 Node.js ====", "脚本找的 Node 在：$Node", "先装好 Node.js 再重新运行；装在别的位置就改 start-canvas.ps1 里 Node 那一行。")
        return
    }
    if (-not (Test-Path -LiteralPath $viteJs)) {
        Show-Fatal @("==== web 依赖还没装 ====", "找不到 $viteJs", "到 web 目录运行一次 npm install，再重新运行本脚本。")
        return
    }
    if ($Mode -eq "prod") {
        $sourceLatest = Get-SourceLatestTime
        $hasDistIndex = Test-Path -LiteralPath (Join-Path $WebDir "dist\index.html")
        if (-not $sourceLatest) {
            Show-Fatal @("==== 读不到 web 源码 ====", "web\src 里没找到文件，没法判断要不要构建。确认项目文件夹完整后再重试。")
            return
        }
        if (Test-BuildNeeded $sourceLatest (Read-BuildStamp) $hasDistIndex) {
            if (-not (Invoke-ProdBuild $sourceLatest)) {
                Show-Fatal @(
                    "==== 生产版构建没成功，已停下，没有启动 ====",
                    "旧的 web\dist 原样保留、没有被覆盖，上面是构建报错原文（完整日志在 _build.log / _build.err.log）。",
                    "修好后重新双击 start-canvas-prod.bat；急着用可以先双击 start-canvas-only.bat 用开发版，数据不受影响。"
                )
                return
            }
        } else {
            Write-Host "      生产版构建已是最新，跳过构建。"
        }
        $webArgs = @("node_modules/vite/bin/vite.js", "preview", "--host", "0.0.0.0", "--port", "3000", "--strictPort")
    } else {
        $webArgs = @("node_modules/vite/bin/vite.js", "--host", "0.0.0.0", "--port", "3000", "--strictPort")
    }
    Start-Process -FilePath $Node -ArgumentList $webArgs -WorkingDirectory $WebDir -WindowStyle Hidden -RedirectStandardOutput (Join-Path $Proj "_web.log") -RedirectStandardError (Join-Path $Proj "_web.err.log")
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

# ---------- wait for canvas + verify mode + agent health check ----------
Write-Host ""
Write-Host "Waiting for the canvas ..."
$ok = Wait-ForPort 3000 40
if (-not $ok) {
    Write-Host "      port 3000 did not come up in 40s. Web log tail:"
    Show-LogTail (Join-Path $Proj "_web.log") (Join-Path $Proj "_web.err.log")
    Show-Fatal @("==== 画布网页没起来，已停下 ====", "上面是 web 的报错原文（完整日志在 _web.log / _web.err.log）。修好后重新运行本脚本。")
    return
}
$runningMode = Get-RunningCanvasMode
if ($runningMode -ne $Mode) {
    Show-Fatal @(
        "==== 3000 上跑的不是 $Mode 模式，已停下 ====",
        "实际识别到的是：$runningMode。可能是旧窗口抢先占了 3000，或新进程没起来。",
        "关掉旧的画布窗口后重新运行；web 报错看 _web.log / _web.err.log。"
    )
    return
}
Write-Host "Canvas web is up in $Mode mode."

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
Write-Host "Canvas : $CanvasUrl ($Mode)"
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
if ($Mode -eq "prod") {
    Write-Host "生产版没有热更新：源码更新后关掉旧窗口、重新双击 start-canvas-prod.bat（会自动重新构建），再刷新页面。"
}
Start-Sleep -Seconds 4
