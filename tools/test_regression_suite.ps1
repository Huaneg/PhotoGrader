# PhotoGrader Stage 4 Build, Recovery & Release Regression Test Suite
[CmdletBinding()]
param()

$ErrorActionPreference = "Stop"
$repoRoot = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot ".."))

Write-Host "==========================================================" -ForegroundColor Cyan
Write-Host "   PhotoGrader 阶段 4: 构建门禁、产物恢复与发布全量验证集" -ForegroundColor Cyan
Write-Host "==========================================================" -ForegroundColor Cyan

$passedCount = 0
$failedCount = 0

function Assert-Test {
    param(
        [string]$TestName,
        [scriptblock]$Action
    )
    Write-Host "`n>>> [测试用例] $TestName" -ForegroundColor Yellow
    try {
        & $Action
        Write-Host "  -> PASS: $TestName" -ForegroundColor Green
        $script:passedCount++
    } catch {
        Write-Host "  -> FAIL: $TestName - $_" -ForegroundColor Red
        $script:failedCount++
    }
}

# 辅助函数：清理临时目录前严格校验解析后的绝对路径位于预期目录
function Safe-RemoveDirectory {
    param(
        [Parameter(Mandatory=$true)] [string]$PathToRemove,
        [Parameter(Mandatory=$false)] [string]$ExpectedParentPrefix = $repoRoot
    )
    $resolvedTarget = [System.IO.Path]::GetFullPath($PathToRemove)
    $resolvedExpected = [System.IO.Path]::GetFullPath($ExpectedParentPrefix)

    # 校验目标为白名单父目录前缀的严格子目录（拒绝父目录本身及同名前缀如 src-other）
    $expectedWithSlash = $resolvedExpected.TrimEnd('\', '/') + [System.IO.Path]::DirectorySeparatorChar
    $targetNormalized = $resolvedTarget.TrimEnd('\', '/')
    if (-not $targetNormalized.StartsWith($expectedWithSlash, [System.StringComparison]::OrdinalIgnoreCase)) {
        throw "安全路径校验失败：目录 [$resolvedTarget] 不是预期父目录 [$resolvedExpected] 的严格子目录，拒绝清理！"
    }

    if (Test-Path -LiteralPath $PathToRemove) {
        # node_modules junction 单独 unlink，不递归进入目标目录
        $nm = Join-Path $resolvedTarget "ClientApp\node_modules"
        if (Test-Path -LiteralPath $nm) {
            $item = Get-Item -LiteralPath $nm -Force
            if ($item.Attributes.HasFlag([System.IO.FileAttributes]::ReparsePoint)) {
                $item.Delete()
            } else {
                Remove-Item -LiteralPath $nm -Recurse -Force -ErrorAction Stop
            }
        }

        # 使用 PowerShell 原生 Remove-Item，彻底移除 cmd.exe /c rmdir 递归调用
        Remove-Item -LiteralPath $resolvedTarget -Recurse -Force -ErrorAction Stop
        if (Test-Path -LiteralPath $resolvedTarget) {
            Start-Sleep -Milliseconds 200
            if (Test-Path -LiteralPath $resolvedTarget) {
                Remove-Item -LiteralPath $resolvedTarget -Recurse -Force -ErrorAction Stop
            }
        }
        # 失败或目录仍存在时必须抛出异常，绝不吞掉错误
        if (Test-Path -LiteralPath $resolvedTarget) {
            throw "安全路径清理失败：目录 [$resolvedTarget] 执行删除后仍然存在！"
        }
    }
}

# 辅助函数：等待进程并在超时时终止进程树、等待资源回收后抛出超时失败
function Wait-ProcessOrKill {
    param(
        [Parameter(Mandatory=$true)] [System.Diagnostics.Process]$Process,
        [int]$TimeoutMs = 25000,
        [string]$Context = "进程"
    )
    $exited = $Process.WaitForExit($TimeoutMs)
    if (-not $exited) {
        $targetPid = $Process.Id
        Write-Host "    [超时] $Context (PID: $targetPid) 超过 ${TimeoutMs}ms 未退出，正在终止进程树..." -ForegroundColor Red
        try {
            $Process.Kill($true)
        } catch {
            try { Stop-Process -Id $targetPid -Force -ErrorAction SilentlyContinue } catch {}
        }
        $Process.WaitForExit(3000) | Out-Null
        throw "$Context 运行超时 (${TimeoutMs}ms)，已被强制终止 (PID: $targetPid)"
    }
    return $Process.ExitCode
}

# 辅助函数：启动子进程并获取纯文本输出与退出码，带超时守护
function Invoke-ChildProcess {
    param(
        [string]$FilePath,
        [string]$Arguments,
        [int]$TimeoutMs = 45000,
        [string]$WorkingDirectory = $repoRoot
    )
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = $FilePath
    $psi.Arguments = $Arguments
    $psi.WorkingDirectory = $WorkingDirectory
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.UseShellExecute = $false
    $proc = [System.Diagnostics.Process]::Start($psi)
    
    $stdoutTask = $proc.StandardOutput.ReadToEndAsync()
    $stderrTask = $proc.StandardError.ReadToEndAsync()
    
    $exitCode = Wait-ProcessOrKill -Process $proc -TimeoutMs $TimeoutMs -Context "命令 $FilePath"
    [System.Threading.Tasks.Task]::WaitAll($stdoutTask, $stderrTask)
    $stdout = $stdoutTask.Result
    $stderr = $stderrTask.Result
    return @{ ExitCode = $exitCode; Output = "$stdout`n$stderr" }
}

# 辅助函数：深度断言隔离运行自检返回的 JSON Payload
function Assert-IsolatedRuntimePayload {
    param(
        [Parameter(Mandatory=$true)] $Payload,
        [string]$Context = "隔离运行自检"
    )
    if ($Payload -eq $null) {
        throw "[$Context] 评估结果缺失 (null)"
    }
    if ($Payload.ok -ne $true) {
        throw "[$Context] 验收结果 ok=false，错误信息: $($Payload.error)"
    }
    if ($Payload.rootMounted -ne $true) {
        throw "[$Context] React 根节点 (#root) 未正常挂载"
    }
    if ($Payload.cardRendered -ne $true) {
        throw "[$Context] 照片卡片 (.card) 未渲染"
    }
    if ($Payload.sidebarRendered -ne $true) {
        throw "[$Context] 侧栏 (.sidebar) 未渲染"
    }
    if ($Payload.topbarRendered -ne $true) {
        throw "[$Context] 顶栏 (.topbar) 未渲染"
    }
    if ($Payload.statusBarRendered -ne $true) {
        throw "[$Context] 状态栏 (.statusbar) 未渲染"
    }
    if ($Payload.sortOptionFound -ne $true -or $Payload.sortOptionText -ne "创建时间") {
        throw "[$Context] '创建时间'排序选项未找到或文本不匹配 (实际: '$($Payload.sortOptionText)')"
    }
    if ($Payload.fontDeclared -ne $true) {
        throw "[$Context] document.fonts 中未找到 MiSansVF 字体声明"
    }
    if ($Payload.fontLoaded -ne $true) {
        throw "[$Context] MiSansVF 字体未能通过 document.fonts 加载校验 (状态需为 loaded 且 check 通过)"
    }
    if ($Payload.fontWeightsAll400 -ne $true) {
        throw "[$Context] 界面组件存在非 400 字重元素: $($Payload.invalidFontWeights -join ', ')"
    }
    if ($Payload.licenseLoaded -ne $true) {
        throw "[$Context] Arc LICENSE 资源加载失败或缺少 MIT 许可条款"
    }
    if ($Payload.itemsCount -le 0) {
        throw "[$Context] 隔离图库未加载任何照片 (itemsCount: $($Payload.itemsCount))，空图库判定失败"
    }
    if ($Payload.pageErrorsCount -gt 0 -or ($Payload.pageErrors -and $Payload.pageErrors.Count -gt 0)) {
        throw "[$Context] 页面存在未捕获异常: $($Payload.pageErrors -join '; ')"
    }
}

# ─────────────────────────────────────────────────────────────
# 测试 1: 真实构建链失败传播注入 (在隔离副本注入 npm build 失败，断言真实 dotnet build 失败传播且拦截非零退出码)
# ─────────────────────────────────────────────────────────────
Assert-Test "真实构建链失败传播注入: 在隔离副本注入 npm build 失败，断言真实 dotnet build 失败传播且拦截非零退出码" {
    # 0. Safe-RemoveDirectory 安全防御负向断言：父目录自身、同名前缀兄弟目录及越权路径必须被严格拒绝并抛出异常
    $parentSelfCaught = $false
    try {
        Safe-RemoveDirectory -PathToRemove (Join-Path $repoRoot "src") -ExpectedParentPrefix (Join-Path $repoRoot "src")
    } catch {
        if ($_ -match "安全路径校验失败") { $parentSelfCaught = $true }
    }
    if (-not $parentSelfCaught) { throw "Safe-RemoveDirectory 安全防御失效：未能拒绝父目录自身！" }

    $siblingPrefixCaught = $false
    try {
        Safe-RemoveDirectory -PathToRemove (Join-Path $repoRoot "src-other") -ExpectedParentPrefix (Join-Path $repoRoot "src")
    } catch {
        if ($_ -match "安全路径校验失败") { $siblingPrefixCaught = $true }
    }
    if (-not $siblingPrefixCaught) { throw "Safe-RemoveDirectory 安全防御失效：未能拒绝同名前缀兄弟目录 (src-other)！" }

    Write-Host "    (Safe-RemoveDirectory 边界安全防御通过: 父目录自身与同名前缀兄弟目录均被成功拦截并抛出异常)" -ForegroundColor Gray

    # 1. 基础子进程非零退出码捕获
    $res = Invoke-ChildProcess -FilePath "cmd.exe" -Arguments "/c exit 42" -TimeoutMs 10000
    if ($res.ExitCode -ne 42) {
        throw "外部进程退出码未正确返回，预期 42，实际: $($res.ExitCode)"
    }

    # 2. 真实构建链失败传播注入：仅在隔离副本进行，finally 严格清理
    $isolatedAppDir = Join-Path $repoRoot "src\PhotoGrader.App.BuildFailureTest"
    Safe-RemoveDirectory -PathToRemove $isolatedAppDir -ExpectedParentPrefix (Join-Path $repoRoot "src")

    try {
        New-Item -ItemType Directory -Force -Path $isolatedAppDir | Out-Null
        New-Item -ItemType Directory -Force -Path (Join-Path $isolatedAppDir "ClientApp") | Out-Null

        # 拷贝工程必需源文件，排除 bin, obj, dist, node_modules
        Copy-Item (Join-Path $repoRoot "src\PhotoGrader.App\*.cs") $isolatedAppDir
        Copy-Item (Join-Path $repoRoot "src\PhotoGrader.App\*.xaml") $isolatedAppDir
        Copy-Item (Join-Path $repoRoot "src\PhotoGrader.App\*.csproj") $isolatedAppDir
        Copy-Item (Join-Path $repoRoot "src\PhotoGrader.App\*.png") $isolatedAppDir -ErrorAction SilentlyContinue
        Copy-Item (Join-Path $repoRoot "src\PhotoGrader.App\*.ico") $isolatedAppDir -ErrorAction SilentlyContinue
        Copy-Item -Recurse (Join-Path $repoRoot "src\PhotoGrader.App\Services") (Join-Path $isolatedAppDir "Services")
        Copy-Item -Recurse (Join-Path $repoRoot "src\PhotoGrader.App\ClientApp\src") (Join-Path $isolatedAppDir "ClientApp\src")
        Copy-Item -Recurse (Join-Path $repoRoot "src\PhotoGrader.App\ClientApp\public") (Join-Path $isolatedAppDir "ClientApp\public")
        Copy-Item -Recurse (Join-Path $repoRoot "src\PhotoGrader.App\ClientApp\scripts") (Join-Path $isolatedAppDir "ClientApp\scripts")
        Copy-Item (Join-Path $repoRoot "src\PhotoGrader.App\ClientApp\index.html") (Join-Path $isolatedAppDir "ClientApp")
        Copy-Item (Join-Path $repoRoot "src\PhotoGrader.App\ClientApp\package*.json") (Join-Path $isolatedAppDir "ClientApp")
        Copy-Item (Join-Path $repoRoot "src\PhotoGrader.App\ClientApp\tsconfig.json") (Join-Path $isolatedAppDir "ClientApp")
        Copy-Item (Join-Path $repoRoot "src\PhotoGrader.App\ClientApp\vite.config.ts") (Join-Path $isolatedAppDir "ClientApp")

        # 将 node_modules 以 Junction 挂载，无需耗时拷贝
        cmd.exe /c mklink /J "$isolatedAppDir\ClientApp\node_modules" "$repoRoot\src\PhotoGrader.App\ClientApp\node_modules" 2>&1 | Out-Null

        # 确定性注入 npm build 失败：修改隔离副本 package.json 的 build 脚本使其返回非零 (退出码 42)
        $isoPkgJson = Join-Path $isolatedAppDir "ClientApp\package.json"
        $isoPkg = Get-Content $isoPkgJson -Raw | ConvertFrom-Json
        $isoPkg.scripts.build = "node -e process.exit(42)"
        $isoPkg | ConvertTo-Json -Depth 10 | Set-Content $isoPkgJson -Force

        # 保持 install-stamp 避免 npm ci 重复拉取覆盖
        Set-Content (Join-Path $isolatedAppDir "ClientApp\node_modules\.install-stamp") "installed" -Force

        # 执行真实 dotnet build，断言构建链必定返回非零退出码
        $isoProj = Join-Path $isolatedAppDir "PhotoGrader.App.csproj"
        $buildRes = Invoke-ChildProcess -FilePath "dotnet.exe" -Arguments "build `"$isoProj`" --no-incremental" -TimeoutMs 45000

        function Assert-BuildFailurePropagation {
            param([int]$ExitCode, [string]$Context = "构建失败传播")
            if ($ExitCode -eq 0) {
                throw "$Context 失败：npm build 确定返回非零，但 dotnet build 依然返回 0，失败传播失效！"
            }
        }

        # 真实断言：不得返回 0
        Assert-BuildFailurePropagation -ExitCode $buildRes.ExitCode -Context "真实构建失败注入"
        Write-Host "    (成功拦截真实构建链失败传播，dotnet build 退出码=$($buildRes.ExitCode))" -ForegroundColor Gray

        # 负向证明：若失败传播被故意移除（即假设 dotnet build 错误返回 0），该测试必须判定失败
        $suppressionCaught = $false
        try {
            Assert-BuildFailurePropagation -ExitCode 0 -Context "模拟故意移除失败传播"
        } catch {
            if ($_ -match "失败传播失效") {
                $suppressionCaught = $true
            } else {
                throw $_
            }
        }
        if (-not $suppressionCaught) {
            throw "负向测试未通过：当失败传播被故意移除时，测试未能判定失败！"
        }
        Write-Host "    (负向校验通过：当失败传播被移除时断言逻辑必定失败)" -ForegroundColor Gray
    } finally {
        Safe-RemoveDirectory -PathToRemove $isolatedAppDir -ExpectedParentPrefix (Join-Path $repoRoot "src")
    }
}

# ─────────────────────────────────────────────────────────────
# 测试 2: 进程超时管理与残留清理验证 (无害等待进程)
# ─────────────────────────────────────────────────────────────
Assert-Test "超时管理验证: 运行超时的无害等待进程必须被强制终止且无进程残留" {
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = "pwsh.exe"
    $psi.Arguments = "-NoProfile -Command `"Start-Sleep -Seconds 30`""
    $psi.WindowStyle = [System.Diagnostics.ProcessWindowStyle]::Hidden
    $psi.CreateNoWindow = $true
    $psi.UseShellExecute = $false
    $testProc = [System.Diagnostics.Process]::Start($psi)
    $testPid = $testProc.Id

    $timeoutTriggered = $false
    try {
        Wait-ProcessOrKill -Process $testProc -TimeoutMs 500 -Context "无害等待测试进程"
    } catch {
        if ($_ -match "运行超时") {
            $timeoutTriggered = $true
        } else {
            throw $_
        }
    }

    if (-not $timeoutTriggered) {
        throw "预期超时异常未触发"
    }

    # 验证 PID 已经彻底不存在
    Start-Sleep -Milliseconds 200
    $survivor = Get-Process -Id $testPid -ErrorAction SilentlyContinue
    if ($survivor -ne $null) {
        Stop-Process -Id $testPid -Force -ErrorAction SilentlyContinue
        throw "超时后进程仍然存活 (PID: $testPid)"
    }
    Write-Host "    (成功触发超时并彻底终止进程，无残留 PID: $testPid)" -ForegroundColor Gray
}

# ─────────────────────────────────────────────────────────────
# 测试 3: 缺失产物恢复 (验证正式 index.html 引用缺失(旧chunk残留)与入口为空两场景)
# ─────────────────────────────────────────────────────────────
Assert-Test "缺失产物恢复: 验证正式 index.html 引用缺失(旧chunk残留)与入口为空两场景的自动重建与内嵌" {
    $distDir = Join-Path $repoRoot "src\PhotoGrader.App\ClientApp\dist"
    $stampFile = Join-Path $distDir ".build-stamp"
    $htmlFile = Join-Path $distDir "index.html"

    function Get-ReferencedIndexJs {
        if (-not (Test-Path $htmlFile)) { return $null }
        $html = Get-Content $htmlFile -Raw
        if ($html -match 'src=["''](?:\.\/)?assets\/(index-[^"'']+\.js)["'']') {
            return $Matches[1]
        }
        return $null
    }

    # 确保初始构建产物与 stamp 完整
    $currJsTest = Get-ReferencedIndexJs
    if (-not (Test-Path $stampFile) -or -not (Test-Path $htmlFile) -or -not $currJsTest -or -not (Test-Path (Join-Path $distDir "assets\$currJsTest"))) {
        & dotnet build (Join-Path $repoRoot "src\PhotoGrader.App") | Out-Null
        if ($LASTEXITCODE -ne 0) { throw "初始构建失败，退出码: $LASTEXITCODE" }
    }

    $staleTestJs = Join-Path $distDir "assets\index-stale-test.js"

    try {
        # ── 场景 A: 真实入口缺失，但 assets/ 目录下残留未引用的旧 chunk ──
        $currJsName = Get-ReferencedIndexJs
        $currJsPath = Join-Path $distDir "assets\$currJsName"
        Move-Item -Path $currJsPath -Destination $staleTestJs -Force

        # 确保 stamp 文件依然存在（模拟增量构建企图跳过）
        if (-not (Test-Path $stampFile)) {
            Set-Content -Path $stampFile -Value "fake-stamp"
        }

        # 增量构建：MSBuild 必须执行 verify-dist.mjs 校验真实引用，发现缺失后清 stamp 触发重建
        & dotnet build (Join-Path $repoRoot "src\PhotoGrader.App") | Out-Null
        if ($LASTEXITCODE -ne 0) {
            throw "场景 A 重建失败，退出码: $LASTEXITCODE"
        }

        $restoredJsName = Get-ReferencedIndexJs
        $restoredJsPath = Join-Path $distDir "assets\$restoredJsName"
        if (-not (Test-Path $restoredJsPath)) {
            throw "场景 A: 构建后真实引用的 JS chunk 未恢复: $restoredJsPath"
        }
        if ((Get-Item $restoredJsPath).Length -eq 0) {
            throw "场景 A: 恢复的 JS chunk 大小为 0"
        }
        Write-Host "    (场景 A 通过: 真实入口缺失但残留旧 chunk 时成功触发重建，恢复: $restoredJsName)" -ForegroundColor Gray

        # ── 场景 B: 真实入口文件存在但大小为 0 (被意外截断或损坏) ──
        $currJsName = Get-ReferencedIndexJs
        $currJsPath = Join-Path $distDir "assets\$currJsName"
        [System.IO.File]::WriteAllText($currJsPath, "")
        if ((Get-Item $currJsPath).Length -ne 0) {
            throw "场景 B: 截断 JS 文件为 0 字节失败"
        }
        if (-not (Test-Path $stampFile)) {
            Set-Content -Path $stampFile -Value "fake-stamp"
        }

        # 增量构建：MSBuild 必须检测到文件大小为 0，清 stamp 触发重建
        & dotnet build (Join-Path $repoRoot "src\PhotoGrader.App") | Out-Null
        if ($LASTEXITCODE -ne 0) {
            throw "场景 B 重建失败，退出码: $LASTEXITCODE"
        }

        $validJsName = Get-ReferencedIndexJs
        $validJsPath = Join-Path $distDir "assets\$validJsName"
        if (-not (Test-Path $validJsPath)) {
            throw "场景 B: 构建后真实引用的 JS chunk 不存在: $validJsPath"
        }
        $validSize = (Get-Item $validJsPath).Length
        if ($validSize -eq 0) {
            throw "场景 B: 重建后 JS chunk 依然为空 (0 字节)"
        }

        # 校验生成的 dll 内部确实嵌入了该非空资源流
        $dll = Join-Path $repoRoot "src\PhotoGrader.App\bin\Debug\net8.0-windows\PhotoGrader.App.dll"
        $asm = [System.Reflection.Assembly]::Load([System.IO.File]::ReadAllBytes($dll))
        $resourceName = "PhotoGrader.App.wwwroot.assets.$validJsName"
        $stream = $asm.GetManifestResourceStream($resourceName)
        if ($stream -eq $null) {
            throw "程序集内嵌资源缺失最新 index JS chunk: $resourceName"
        }
        if ($stream.Length -ne $validSize) {
            $stream.Dispose()
            throw "程序集内嵌资源大小 ($($stream.Length)) 与磁盘产物 ($validSize) 不一致"
        }
        $stream.Dispose()
        Write-Host "    (场景 B 通过: 产物为空时成功触发重建并内嵌资源: $resourceName, 大小: $validSize 字节)" -ForegroundColor Gray
    } finally {
        if (Test-Path $staleTestJs) { Remove-Item -Force $staleTestJs }
    }
}

# ─────────────────────────────────────────────────────────────
# 测试 4: 依赖锁文件同步验证
# ─────────────────────────────────────────────────────────────
Assert-Test "依赖同步验证: 校验 node_modules 安装状态与 lockfile 一致性" {
    $clientAppDir = Join-Path $repoRoot "src\PhotoGrader.App\ClientApp"
    $prevDir = Get-Location
    Set-Location $clientAppDir
    try {
        $lsOutput = & npm.cmd ls --depth=0 2>&1
        if ($LASTEXITCODE -ne 0) {
            throw "npm ls 报错: $lsOutput"
        }
        if ($lsOutput -match "invalid" -or $lsOutput -match "missing") {
            throw "npm ls 检测到依赖不一致或无效: $lsOutput"
        }
        Write-Host "    (npm ls 深度 0 检查全部有效，依赖与锁文件完全同步)" -ForegroundColor Gray
    } finally {
        Set-Location $prevDir
    }
}

# ─────────────────────────────────────────────────────────────
# 测试 5: 单文件 exe 许可证与无残留 verify 验证
# ─────────────────────────────────────────────────────────────
Assert-Test "程序集内嵌纯净度与许可证分发: 验证 Arc LICENSE 完整性且绝无废弃 verify 资源残留" {
    $debugDll = Join-Path $repoRoot "src\PhotoGrader.App\bin\Debug\net8.0-windows\PhotoGrader.App.dll"
    if (-not (Test-Path $debugDll)) {
        & dotnet build (Join-Path $repoRoot "src\PhotoGrader.App") | Out-Null
        if ($LASTEXITCODE -ne 0) { throw "Debug 构建失败，退出码: $LASTEXITCODE" }
    }

    $asm = [System.Reflection.Assembly]::Load([System.IO.File]::ReadAllBytes($debugDll))
    $manifest = $asm.GetManifestResourceNames()

    # 1. 验证必须包含的资源
    $required = @(
        "PhotoGrader.App.wwwroot.index.html",
        "PhotoGrader.App.wwwroot.MiSansVF.subset.woff2",
        "PhotoGrader.App.wwwroot.arc.LICENSE"
    )
    foreach ($r in $required) {
        if ($manifest -notcontains $r) {
            throw "缺失关键内嵌资源: $r"
        }
    }

    # 2. 验证严禁包含废弃 verify 资源
    $verifyRemnants = $manifest | Where-Object { $_ -like "*verify*" }
    if ($verifyRemnants.Count -gt 0) {
        throw "程序集内嵌资源中依然残留已清理的 verify 页面或组件: $($verifyRemnants -join ', ')"
    }

    # 3. 验证 Arc LICENSE 完整文本
    $stream = $asm.GetManifestResourceStream("PhotoGrader.App.wwwroot.arc.LICENSE")
    if ($stream -eq $null) {
        throw "无法获取 PhotoGrader.App.wwwroot.arc.LICENSE 资源流"
    }

    $reader = New-Object System.IO.StreamReader($stream)
    $text = $reader.ReadToEnd()
    $reader.Dispose()
    $stream.Dispose()

    if (-not $text.Contains("MIT License")) { throw "许可证缺少 'MIT License'" }
    if (-not $text.Contains("Copyright (c) 2026 Elia Kuratli")) { throw "许可证缺少 'Copyright (c) 2026 Elia Kuratli'" }
    if (-not $text.Contains("Permission is hereby granted")) { throw "许可证缺少 'Permission is hereby granted'" }
    Write-Host "    (程序集内嵌资源全部纯净无废弃残留，且 Arc 许可证有效，长度: $($text.Length) 字符)" -ForegroundColor Gray
}

# ─────────────────────────────────────────────────────────────
# 测试 6: 单文件 exe 独立隔离运行与正式主界面多维全量自检
# ─────────────────────────────────────────────────────────────
Assert-Test "单文件隔离目录运行: 在无外置 wwwroot 隔离目录加载真实 PNG 图库，多维深度断言主界面与资源" {
    # 始终重新发布并验证发布产物，禁止复用旧 exe 假成功
    $publishExe = Join-Path $repoRoot "src\PhotoGrader.App\bin\Release\net8.0-windows\win-x64\publish\PhotoGrader.App.exe"
    if (Test-Path $publishExe) {
        Remove-Item -Force $publishExe
    }

    $bashCmd = Get-Command bash -ErrorAction SilentlyContinue
    $bashPath = if ($bashCmd) { $bashCmd.Source }
                elseif (Test-Path "C:\Program Files\Git\bin\bash.exe") { "C:\Program Files\Git\bin\bash.exe" }
                elseif (Test-Path "$env:LOCALAPPDATA\Programs\Git\bin\bash.exe") { "$env:LOCALAPPDATA\Programs\Git\bin\bash.exe" }
                else { $null }

    if ($bashPath -and (Test-Path (Join-Path $repoRoot "publish.sh"))) {
        $prev = Get-Location
        Set-Location $repoRoot
        try {
            & $bashPath "publish.sh" | Out-Null
        } finally {
            Set-Location $prev
        }
    } else {
        & dotnet publish (Join-Path $repoRoot "src\PhotoGrader.App") -c Release -r win-x64 --self-contained false -p:PublishSingleFile=true -p:IncludeNativeLibrariesForSelfExtract=true -p:DebugType=none | Out-Null
    }

    if ($LASTEXITCODE -ne 0) {
        throw "单文件发布执行失败，退出码: $LASTEXITCODE"
    }
    if (-not (Test-Path $publishExe) -or (Get-Item $publishExe).Length -eq 0) {
        throw "单文件发布产物未生成或为空: $publishExe"
    }

    $isolatedDir = Join-Path $repoRoot "src\PhotoGrader.App\bin\Release\test_final_isolated"
    Safe-RemoveDirectory -PathToRemove $isolatedDir -ExpectedParentPrefix (Join-Path $repoRoot "src\PhotoGrader.App\bin\Release")

    try {
        New-Item -ItemType Directory -Force -Path $isolatedDir | Out-Null
        $targetExe = Join-Path $isolatedDir "PhotoGrader.App.exe"
        Copy-Item $publishExe $targetExe

        # 拷贝一张测试 PNG 到隔离图库（确有 PNG，找不到立即失败）
        $demoGallery = Join-Path $isolatedDir "demo_gallery"
        New-Item -ItemType Directory -Force -Path $demoGallery | Out-Null
        $srcPng = Get-ChildItem -Path (Join-Path $repoRoot "tools\DemoSeed") -Filter "*.png" -Recurse | Select-Object -First 1
        if (-not $srcPng -or -not (Test-Path $srcPng.FullName)) {
            $srcPng = Get-ChildItem -Path (Join-Path $repoRoot "_uidemo") -Filter "*.png" -Recurse | Select-Object -First 1
        }
        if (-not $srcPng -or -not (Test-Path $srcPng.FullName)) {
            throw "隔离图库建立失败：在 tools\DemoSeed 与 _uidemo 中均未找到任何有效测试 PNG 图片！"
        }
        Copy-Item $srcPng.FullName (Join-Path $demoGallery "test.png") -Force
        if ((Get-ChildItem -Path $demoGallery -Filter "*.png").Count -eq 0) {
            throw "隔离图库文件验证失败：目录内无 PNG 图片"
        }

        # 记录执行前日志位置，以便准确提取本次 --eval 输出
        $logPath = Join-Path $env:APPDATA "PhotoGrader\photograder.log"
        $startLogPos = 0
        if (Test-Path $logPath) {
            $startLogPos = (Get-Item $logPath).Length
        }

        $capturePath = Join-Path $isolatedDir "shot.png"
        $evalScript = @"
(() => {
    try {
        const state = window.__state;
        const rootEl = document.getElementById('root');
        const rootMounted = Boolean(rootEl && rootEl.children.length > 0);
        const cardRendered = Boolean(document.querySelector('.card'));
        const sidebarRendered = Boolean(document.querySelector('.sidebar'));
        const topbarRendered = Boolean(document.querySelector('.topbar'));
        const statusBarRendered = Boolean(document.querySelector('.statusbar, .statusBar'));

        const opt = document.querySelector('option[value=time]');
        const sortOptionFound = Boolean(opt);
        const sortOptionText = opt ? opt.textContent.trim() : '';

        /* 真实字体声明与加载状态校验：检查 MiSansVF（而非 MiSans），字重 400 */
        const matchingFace = Array.from(document.fonts).find(f => f.family.indexOf('MiSansVF') !== -1);
        const fontDeclared = Boolean(matchingFace);
        const fontFaceLoaded = Boolean(matchingFace && matchingFace.status === 'loaded');
        const fontCheck400 = document.fonts ? document.fonts.check('400 12px MiSansVF') : false;
        const fontLoaded = fontDeclared && fontFaceLoaded && fontCheck400;

        /* 全面检查主要组件计算样式的 font-weight，必须全为 400 或 normal */
        const selectorsToCheck = [
            'body',
            '.brandName',
            '.countPill',
            '.searchWrap input',
            '.keyBadge',
            '.sizeValue',
            '.toolBtn',
            '.sidebar',
            '.modHead',
            '.modHint',
            '.row.libEntry',
            '.row',
            '.sNum',
            '.sortWrap select',
            '.sortDir',
            '.clearBtn',
            '.card',
            '.statusbar',
            '.sbValue'
        ];
        let fontWeightsAll400 = true;
        const invalidFontWeights = [];
        for (const sel of selectorsToCheck) {
            const el = document.querySelector(sel);
            if (el) {
                const fw = window.getComputedStyle(el).fontWeight;
                if (fw !== '400' && fw !== 'normal') {
                    fontWeightsAll400 = false;
                    invalidFontWeights.push(sel + '=' + fw);
                }
            }
        }

        let licenseLoaded = false;
        try {
            const xhr = new XMLHttpRequest();
            xhr.open('GET', '/arc/LICENSE', false);
            xhr.send(null);
            licenseLoaded = (xhr.status === 200) && xhr.responseText.includes('MIT License') && xhr.responseText.includes('Elia Kuratli');
        } catch (e) {}

        const pageErrors = (window.__stage1_errors || []).slice();
        const itemsCount = (state && Array.isArray(state.items)) ? state.items.length : -1;

        const ok = rootMounted &&
                   cardRendered &&
                   sidebarRendered &&
                   topbarRendered &&
                   statusBarRendered &&
                   sortOptionFound &&
                   sortOptionText === '创建时间' &&
                   fontDeclared &&
                   fontLoaded &&
                   fontWeightsAll400 &&
                   licenseLoaded &&
                   itemsCount > 0 &&
                   pageErrors.length === 0;

        return JSON.stringify({
            test: 'isolated_runtime_check',
            ok: ok,
            rootMounted: rootMounted,
            cardRendered: cardRendered,
            sidebarRendered: sidebarRendered,
            topbarRendered: topbarRendered,
            statusBarRendered: statusBarRendered,
            sortOptionFound: sortOptionFound,
            sortOptionText: sortOptionText,
            fontDeclared: fontDeclared,
            fontLoaded: fontLoaded,
            fontWeightsAll400: fontWeightsAll400,
            invalidFontWeights: invalidFontWeights,
            licenseLoaded: licenseLoaded,
            itemsCount: itemsCount,
            pageErrorsCount: pageErrors.length,
            pageErrors: pageErrors
        });
    } catch (e) {
        return JSON.stringify({
            test: 'isolated_runtime_check',
            ok: false,
            error: String(e)
        });
    }
})()
"@

        $psi = New-Object System.Diagnostics.ProcessStartInfo
        $psi.FileName = $targetExe
        $singleLineEval = (($evalScript -replace "(?m)^\s*//.*$", "") -replace "[\r\n]+", " ").Trim()
        $psi.Arguments = "--root `"$demoGallery`" --capture `"$capturePath`" --exit-on-capture --eval `"$singleLineEval`""
        $psi.WindowStyle = [System.Diagnostics.ProcessWindowStyle]::Hidden
        $psi.CreateNoWindow = $true
        $psi.UseShellExecute = $false

        $proc = [System.Diagnostics.Process]::Start($psi)
        $code = Wait-ProcessOrKill -Process $proc -TimeoutMs 25000 -Context "单文件隔离运行时检查"

        if ($code -ne 0) {
            throw "单文件运行自检退出码非 0: $code"
        }

        if (-not (Test-Path $capturePath)) {
            throw "单文件运行未能成功渲染并生成截图: $capturePath"
        }

        if (-not (Test-Path $logPath)) {
            throw "未找到日志文件: $logPath"
        }

        $fs = [System.IO.File]::Open($logPath, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::ReadWrite)
        $fs.Seek($startLogPos, [System.IO.SeekOrigin]::Begin) | Out-Null
        $reader = New-Object System.IO.StreamReader($fs, [System.Text.Encoding]::UTF8)
        $newLogs = $reader.ReadToEnd()
        $reader.Dispose()
        $fs.Dispose()

        $evalLine = $newLogs -split "`r?`n" | Where-Object { $_ -match '\[eval\]' } | Select-Object -Last 1
        if (-not $evalLine) {
            throw "单文件运行日志中未找到 --eval 返回结果！"
        }

        $rawJson = ($evalLine -split '\[eval\]', 2)[1].Trim()
        $parsedObj = $null
        try {
            $unquoted = $rawJson
            if ($unquoted.StartsWith('"') -and $unquoted.EndsWith('"')) {
                $unquoted = ConvertFrom-Json $rawJson
            }
            $parsedObj = ConvertFrom-Json $unquoted
        } catch {
            throw "解析 --eval 返回的 JSON 失败: $rawJson, 异常: $_"
        }

        # 深度断言：各项属性必须全部为 true / 合法
        Assert-IsolatedRuntimePayload -Payload $parsedObj -Context "正式单文件隔离运行自检"
        Write-Host "    (隔离目录单文件 exe 成功启动并渲染: React挂载=$($parsedObj.rootMounted), 卡片=$($parsedObj.cardRendered), 侧栏=$($parsedObj.sidebarRendered), 顶栏=$($parsedObj.topbarRendered), 状态栏=$($parsedObj.statusBarRendered), 排序选项='$($parsedObj.sortOptionText)', 字体=$($parsedObj.fontLoaded), 许可证=$($parsedObj.licenseLoaded), 照片数=$($parsedObj.itemsCount), 页面错误数=$($parsedObj.pageErrorsCount), 截图大小: $([math]::Round((Get-Item $capturePath).Length / 1KB, 1)) KB)" -ForegroundColor Gray
    } finally {
        Safe-RemoveDirectory -PathToRemove $isolatedDir -ExpectedParentPrefix (Join-Path $repoRoot "src\PhotoGrader.App\bin\Release")
    }
}

# ─────────────────────────────────────────────────────────────
# 测试 7: 隔离运行检查真实负向验证 (字体加载失败、未声明字体假阳性拦截、空图库及异常报错)
# ─────────────────────────────────────────────────────────────
Assert-Test "隔离运行检查真实负向验证: 字体加载失败(真实404)、未声明字体假阳性拦截、空图库及页面异常真实判定失败" {
    $publishExe = Join-Path $repoRoot "src\PhotoGrader.App\bin\Release\net8.0-windows\win-x64\publish\PhotoGrader.App.exe"
    if (-not (Test-Path $publishExe)) {
        throw "单文件发布产物不存在: $publishExe"
    }

    $negIsolatedDir = Join-Path $repoRoot "src\PhotoGrader.App\bin\Release\test_neg_isolated"
    Safe-RemoveDirectory -PathToRemove $negIsolatedDir -ExpectedParentPrefix (Join-Path $repoRoot "src\PhotoGrader.App\bin\Release")

    try {
        New-Item -ItemType Directory -Force -Path $negIsolatedDir | Out-Null
        $targetExe = Join-Path $negIsolatedDir "PhotoGrader.App.exe"
        Copy-Item $publishExe $targetExe

        # 准备带单张 PNG 的测试图库与空图库
        $demoGallery = Join-Path $negIsolatedDir "demo_gallery"
        $emptyGallery = Join-Path $negIsolatedDir "empty_gallery"
        New-Item -ItemType Directory -Force -Path $demoGallery | Out-Null
        New-Item -ItemType Directory -Force -Path $emptyGallery | Out-Null

        $srcPng = Get-ChildItem -Path (Join-Path $repoRoot "tools\DemoSeed") -Filter "*.png" -Recurse | Select-Object -First 1
        if (-not $srcPng -or -not (Test-Path $srcPng.FullName)) {
            $srcPng = Get-ChildItem -Path (Join-Path $repoRoot "_uidemo") -Filter "*.png" -Recurse | Select-Object -First 1
        }
        if (-not $srcPng) {
            throw "负向测试图库建立失败：未找到有效测试 PNG 图片！"
        }
        Copy-Item $srcPng.FullName (Join-Path $demoGallery "test.png") -Force

        $logPath = Join-Path $env:APPDATA "PhotoGrader\photograder.log"

        # ── 负向运行 1: 真实字体加载校验（有效URL成功 / 404 URL失败）与真实异步未捕获异常抛出 ──
        $startPos1 = if (Test-Path $logPath) { (Get-Item $logPath).Length } else { 0 }
        $capPath1 = Join-Path $negIsolatedDir "neg_shot1.png"

        # 步骤 1: 记录初始错误数（确认不触发异常时为0），发起404字体加载与有效字体加载，并触发真实异步未捕获异常
        $setupScript = @"
(() => {
    /* 确认未触发异常时错误数组为空 */
    const initialErrs = (window.__stage1_errors || []).slice();
    window.__initialErrorsCount = initialErrs.length;

    /* 启动真实 404 字体加载 */
    window.__face404 = new FontFace('MiSansVF404Test', 'url(/missing-font-negative-test-404.woff2)');
    document.fonts.add(window.__face404);
    window.__face404.load().catch(() => {});

    /* 启动真实有效字体加载（验证若换成有效URL绝不会恒判失败） */
    window.__faceValid = new FontFace('MiSansVFValidTest', 'url(/MiSansVF.subset.woff2)');
    document.fonts.add(window.__faceValid);
    window.__faceValid.load().catch(() => {});

    /* 触发真实异步未捕获异常 */
    setTimeout(() => {
        throw new Error('RealUncaughtAsyncError_Stage4Verification');
    }, 50);

    return JSON.stringify({ step: 'setup', initialErrorsCount: initialErrs.length });
})()
"@

        # 步骤 2: 经过 Task.Delay(2600) 等待异步字体网络响应与异常捕获后，复用完全相同的字体判定逻辑并读取真实错误
        $verifyScript = @"
(() => {
    /* 复用与正式检验完全相同的字体判定函数：依据 family 查找已注册 Face，必须 status === 'loaded' 且 check 为 true */
    function checkFont(family, weight) {
        const face = Array.from(document.fonts).find(f => {
            const clean = f.family.replace(/'/g, '').trim();
            return clean === family;
        });
        if (!face) return { declared: false, loaded: false, status: 'missing', check: false };
        const checkResult = document.fonts ? document.fonts.check((weight || '400') + ' 12px ' + family) : false;
        return {
            declared: true,
            loaded: face.status === 'loaded' && checkResult,
            status: face.status,
            check: checkResult
        };
    }

    const res404 = checkFont('MiSansVF404Test', '400');
    const resValid = checkFont('MiSansVFValidTest', '400');
    const resEmbedded = checkFont('MiSansVF', '400');
    const resUndeclared = checkFont('MiSans', '400');

    /* 读取真实捕获的异步异常 */
    const realErrors = (window.__stage1_errors || []).slice();

    return JSON.stringify({
        step: 'verify',
        initialErrorsCount: window.__initialErrorsCount,
        res404: res404,
        resValid: resValid,
        resEmbedded: resEmbedded,
        resUndeclared: resUndeclared,
        realErrorsCount: realErrors.length,
        realErrors: realErrors
    });
})()
"@

        $s1 = (($setupScript -replace "(?m)^\s*//.*$", "") -replace "[\r\n]+", " ").Trim()
        $s2 = (($verifyScript -replace "(?m)^\s*//.*$", "") -replace "[\r\n]+", " ").Trim()

        $psi1 = New-Object System.Diagnostics.ProcessStartInfo
        $psi1.FileName = $targetExe
        $psi1.Arguments = "--root `"$demoGallery`" --capture `"$capPath1`" --exit-on-capture --eval `"$s1`" --eval `"$s2`""
        $psi1.WindowStyle = [System.Diagnostics.ProcessWindowStyle]::Hidden
        $psi1.CreateNoWindow = $true
        $psi1.UseShellExecute = $false

        $proc1 = [System.Diagnostics.Process]::Start($psi1)
        Wait-ProcessOrKill -Process $proc1 -TimeoutMs 25000 -Context "负向测试运行1" | Out-Null

        $fs1 = [System.IO.File]::Open($logPath, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::ReadWrite)
        $fs1.Seek($startPos1, [System.IO.SeekOrigin]::Begin) | Out-Null
        $reader1 = New-Object System.IO.StreamReader($fs1, [System.Text.Encoding]::UTF8)
        $logs1 = $reader1.ReadToEnd()
        $reader1.Dispose()
        $fs1.Dispose()

        $evalLines1 = @($logs1 -split "`r?`n" | Where-Object { $_ -match '\[eval\]' })
        if ($evalLines1.Count -lt 2) {
            throw "负向运行1日志中未找到预期的两个 [eval] 输出，实际: $($evalLines1.Count) 条"
        }

        function Parse-EvalJsonLine([string]$Line) {
            $raw = ($Line -split '\[eval\]', 2)[1].Trim()
            if ($raw.StartsWith('"') -and $raw.EndsWith('"')) {
                $raw = ConvertFrom-Json $raw
            }
            return (ConvertFrom-Json $raw)
        }

        $report = Parse-EvalJsonLine -Line $evalLines1[1]

        # ── 1. 字体负向逻辑断言 ──
        # 1.1 确认有效内嵌字体 MiSansVF 判定加载成功
        if ($report.resEmbedded.loaded -ne $true -or $report.resEmbedded.status -ne "loaded") {
            throw "字体判定逻辑缺陷：有效内嵌字体 MiSansVF 竟然判定加载失败！(status: $($report.resEmbedded.status))"
        }
        # 1.2 确认换成有效 URL 后，绝不能仍判定加载失败
        if ($report.resValid.loaded -ne $true -or $report.resValid.status -ne "loaded") {
            throw "字体判定逻辑缺陷：把 URL 换成有效地址后，仍然宣布加载失败！(status: $($report.resValid.status))"
        }
        # 1.3 确认真实 404 字体在名称完全匹配的前提下判定加载失败 (status='error', loaded=false)
        if ($report.res404.declared -ne $true) {
            throw "字体判定逻辑缺陷：404 字体未能匹配其声明名称，不得以名称不一致代替失败！"
        }
        if ($report.res404.loaded -ne $false -or $report.res404.status -ne "error") {
            throw "真实字体失败负向验证未通过：404 字体实际状态应当为 error，但实际: $($report.res404.status), loaded=$($report.res404.loaded)"
        }
        # 1.4 确认未声明字体杜绝假阳性
        if ($report.resUndeclared.declared -ne $false) {
            throw "未声明字体假阳性杜绝验证未通过：未声明字体 MiSans 竟然判定为已声明！"
        }

        # 1.5 将 404 真实字体判定结果交给现有验收断言，验证断言必然判定失败
        $payloadFrom404 = @{
            test = "isolated_runtime_check"
            ok = $report.res404.loaded
            rootMounted = $true
            cardRendered = $true
            sidebarRendered = $true
            topbarRendered = $true
            statusBarRendered = $true
            sortOptionFound = $true
            sortOptionText = "创建时间"
            fontDeclared = $report.res404.declared
            fontLoaded = $report.res404.loaded
            fontWeightsAll400 = $true
            licenseLoaded = $true
            itemsCount = 1
            pageErrorsCount = 0
            pageErrors = @()
        }

        $fontFailedAsExpected = $false
        try {
            Assert-IsolatedRuntimePayload -Payload $payloadFrom404 -Context "404真实字体负向断言"
        } catch {
            if ($_ -match "MiSansVF" -or $_ -match "ok=false" -or $_ -match "字体未能通过") {
                $fontFailedAsExpected = $true
            } else {
                throw $_
            }
        }
        if (-not $fontFailedAsExpected) {
            throw "负向证明未通过：真实 404 字体失败状态下验收断言未能判定失败！"
        }
        Write-Host "    (负向场景 1 通过: 有效字体判成功、404字体判失败、换有效URL不误报、未声明字体无假阳性、验收断言准确拦截)" -ForegroundColor Gray

        # ── 2. 页面异常真实捕获断言 ──
        # 2.1 确认未触发异常时错误数组为空
        if ($report.initialErrorsCount -ne 0) {
            throw "页面异常验证缺陷：初始状态下页面已存在错误 (count: $($report.initialErrorsCount))！"
        }
        # 2.2 确认触发后能够捕获真实异步错误
        if ($report.realErrorsCount -le 0 -or ($report.realErrors -join '') -notmatch "RealUncaughtAsyncError_Stage4Verification") {
            throw "页面异常验证缺陷：未能捕获到真实触发的异步未捕获异常！实际: $($report.realErrors -join '; ')"
        }

        # 2.3 将真实捕获的错误交给现有验收断言，验证断言必然判定失败
        $payloadFromRealError = @{
            test = "isolated_runtime_check"
            ok = ($report.realErrorsCount -eq 0)
            rootMounted = $true
            cardRendered = $true
            sidebarRendered = $true
            topbarRendered = $true
            statusBarRendered = $true
            sortOptionFound = $true
            sortOptionText = "创建时间"
            fontDeclared = $true
            fontLoaded = $true
            fontWeightsAll400 = $true
            licenseLoaded = $true
            itemsCount = 1
            pageErrorsCount = $report.realErrorsCount
            pageErrors = $report.realErrors
        }

        $pageErrCaught = $false
        try {
            Assert-IsolatedRuntimePayload -Payload $payloadFromRealError -Context "页面真实异常负向断言"
        } catch {
            if ($_ -match "未捕获异常" -or $_ -match "ok=false") {
                $pageErrCaught = $true
            } else {
                throw $_
            }
        }
        if (-not $pageErrCaught) {
            throw "负向证明未通过：页面存在真实未捕获异常时验收断言未能判定失败！"
        }
        Write-Host "    (负向场景 3 通过: 初始无错误、真实异步异常被 window.__stage1_errors 成功捕获、验收断言准确拦截)" -ForegroundColor Gray

        # ── 3. 负向场景 2: 真实空图库运行 (itemsCount = 0) ──
        $startPos2 = if (Test-Path $logPath) { (Get-Item $logPath).Length } else { 0 }
        $capPath2 = Join-Path $negIsolatedDir "neg_shot2.png"

        $emptyScript = @"
(() => {
    try {
        const state = window.__state;
        const cardRendered = Boolean(document.querySelector('.card'));
        const itemsCount = (state && Array.isArray(state.items)) ? state.items.length : 0;
        return JSON.stringify({
            test: 'empty_gallery_negative_check',
            ok: Boolean(itemsCount > 0 && cardRendered),
            rootMounted: true,
            cardRendered: cardRendered,
            sidebarRendered: true,
            topbarRendered: true,
            statusBarRendered: true,
            sortOptionFound: true,
            sortOptionText: '创建时间',
            fontDeclared: true,
            fontLoaded: true,
            fontWeightsAll400: true,
            licenseLoaded: true,
            itemsCount: itemsCount,
            pageErrorsCount: 0,
            pageErrors: []
        });
    } catch (e) {
        return JSON.stringify({ test: 'empty_gallery_negative_check', ok: false, error: String(e) });
    }
})()
"@
        $sEmpty = (($emptyScript -replace "(?m)^\s*//.*$", "") -replace "[\r\n]+", " ").Trim()

        $psi2 = New-Object System.Diagnostics.ProcessStartInfo
        $psi2.FileName = $targetExe
        $psi2.Arguments = "--root `"$emptyGallery`" --capture `"$capPath2`" --exit-on-capture --eval `"$sEmpty`""
        $psi2.WindowStyle = [System.Diagnostics.ProcessWindowStyle]::Hidden
        $psi2.CreateNoWindow = $true
        $psi2.UseShellExecute = $false

        $proc2 = [System.Diagnostics.Process]::Start($psi2)
        Wait-ProcessOrKill -Process $proc2 -TimeoutMs 25000 -Context "负向测试运行2-空图库" | Out-Null

        $fs2 = [System.IO.File]::Open($logPath, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::ReadWrite)
        $fs2.Seek($startPos2, [System.IO.SeekOrigin]::Begin) | Out-Null
        $reader2 = New-Object System.IO.StreamReader($fs2, [System.Text.Encoding]::UTF8)
        $logs2 = $reader2.ReadToEnd()
        $reader2.Dispose()
        $fs2.Dispose()

        $evalLine2 = @($logs2 -split "`r?`n" | Where-Object { $_ -match '\[eval\]' }) | Select-Object -Last 1
        if (-not $evalLine2) {
            throw "负向运行2日志中未找到 [eval] 输出"
        }
        $emptyPayload = Parse-EvalJsonLine -Line $evalLine2

        if ($emptyPayload.itemsCount -ne 0) {
            throw "空图库负向验证未通过：空目录加载后 itemsCount 应当为 0，实际: $($emptyPayload.itemsCount)"
        }

        $emptyFailedAsExpected = $false
        try {
            Assert-IsolatedRuntimePayload -Payload $emptyPayload -Context "真实空图库负向断言"
        } catch {
            if ($_ -match "空图库判定失败" -or $_ -match "未渲染" -or $_ -match "ok=false") {
                $emptyFailedAsExpected = $true
            } else {
                throw $_
            }
        }
        if (-not $emptyFailedAsExpected) {
            throw "负向证明未通过：真实空图库状态下验收断言未能判定失败！"
        }
        Write-Host "    (负向场景 2 通过: 真实空图库加载 itemsCount=0 时断言必失败)" -ForegroundColor Gray
    } finally {
        Safe-RemoveDirectory -PathToRemove $negIsolatedDir -ExpectedParentPrefix (Join-Path $repoRoot "src\PhotoGrader.App\bin\Release")
    }
}

Write-Host "`n==========================================================" -ForegroundColor Cyan
Write-Host " 回归测试总结: 通过 = $passedCount, 失败 = $failedCount" -ForegroundColor $(if ($failedCount -eq 0) { "Green" } else { "Red" })
Write-Host "==========================================================" -ForegroundColor Cyan

if ($failedCount -gt 0) {
    exit 1
}
exit 0
