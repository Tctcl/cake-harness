param(
  [string]$SourceBundle = "",
  [string]$InstallRoot = "",
  [switch]$SkipPathUpdate
)

$ErrorActionPreference = "Stop"

if (-not $SourceBundle -or $SourceBundle.Trim() -eq "") {
  $SourceBundle = Join-Path $PSScriptRoot "cake-worker.mjs"
}

if (-not (Test-Path -LiteralPath $SourceBundle -PathType Leaf)) {
  throw "Bundled cake-worker.mjs not found at '$SourceBundle'"
}

if (-not $InstallRoot -or $InstallRoot.Trim() -eq "") {
  $InstallRoot = Join-Path $env:USERPROFILE ".cake-worker"
}

$binDir = Join-Path $InstallRoot "bin"
$destBundle = Join-Path $InstallRoot "cake-worker.mjs"
$cmdShim = Join-Path $binDir "cake-worker.cmd"

New-Item -ItemType Directory -Path $InstallRoot -Force | Out-Null
New-Item -ItemType Directory -Path $binDir -Force | Out-Null

Copy-Item -LiteralPath $SourceBundle -Destination $destBundle -Force

$cmdContent = @"
@echo off
setlocal
set "CAKE_WORKER_MJS=%~dp0..\cake-worker.mjs"
if not exist "%CAKE_WORKER_MJS%" (
  echo [cake-worker] Bundle not found at "%CAKE_WORKER_MJS%". Reinstall from Cake Desktop. 1>&2
  exit /b 1
)
where node >nul 2>nul
if %errorlevel%==0 (
  node "%CAKE_WORKER_MJS%" %*
  exit /b %errorlevel%
)
if exist "%ProgramFiles%\nodejs\node.exe" (
  "%ProgramFiles%\nodejs\node.exe" "%CAKE_WORKER_MJS%" %*
  exit /b %errorlevel%
)
if exist "%LOCALAPPDATA%\Programs\Cake\Cake.exe" (
  set "ELECTRON_RUN_AS_NODE=1"
  "%LOCALAPPDATA%\Programs\Cake\Cake.exe" "%CAKE_WORKER_MJS%" %*
  exit /b %errorlevel%
)
echo [cake-worker] Node.js 20+ was not found in PATH. Install Node.js 20+ or launch via Cake Desktop. 1>&2
exit /b 1
"@

# Write without UTF-8 BOM so cmd.exe executes @echo off cleanly on Windows 11.
[System.IO.File]::WriteAllText($cmdShim, $cmdContent, (New-Object System.Text.UTF8Encoding($false)))

if (-not $SkipPathUpdate) {
  $regPath = "HKCU:\Environment"
  if (-not (Test-Path $regPath)) {
    New-Item -Path $regPath -Force | Out-Null
  }
  $existingPath = (Get-ItemProperty -Path $regPath -Name Path -ErrorAction SilentlyContinue).Path
  $entries = @()
  if ($existingPath) {
    $entries = @($existingPath -split ";" | Where-Object { $_ -and $_.Trim() -ne "" })
  }
  $normalizedBin = $binDir.TrimEnd("\")
  $alreadyPresent = $entries | Where-Object { $_.TrimEnd("\") -ieq $normalizedBin }
  if (-not $alreadyPresent) {
    $updatedPath = if ($entries.Count -gt 0) { ($entries + $binDir) -join ";" } else { $binDir }
    Set-ItemProperty -Path $regPath -Name Path -Value $updatedPath

    # Best-effort broadcast so newly launched shells see the updated User PATH immediately.
    try {
      Add-Type -Namespace Win32 -Name NativeMethods -MemberDefinition @"
[System.Runtime.InteropServices.DllImport("user32.dll", SetLastError = true, CharSet = System.Runtime.InteropServices.CharSet.Auto)]
public static extern System.IntPtr SendMessageTimeout(
  System.IntPtr hWnd,
  uint Msg,
  System.UIntPtr wParam,
  string lParam,
  uint fuFlags,
  uint uTimeout,
  out System.UIntPtr lpdwResult
);
"@ -ErrorAction SilentlyContinue
      $result = [System.UIntPtr]::Zero
      [void][Win32.NativeMethods]::SendMessageTimeout([System.IntPtr]0xffff, 0x001A, [System.UIntPtr]::Zero, "Environment", 2, 1000, [ref]$result)
    } catch {
      # Non-fatal if desktop window broadcast is unavailable.
    }
  }
}

# Verify installation cleanly.
if (-not (Test-Path -LiteralPath $destBundle -PathType Leaf)) {
  throw "Verification failed: '$destBundle' was not created"
}
if (-not (Test-Path -LiteralPath $cmdShim -PathType Leaf)) {
  throw "Verification failed: '$cmdShim' was not created"
}

$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if ($nodeCmd) {
  & $nodeCmd.Source $destBundle help *> $null
  if ($LASTEXITCODE -ne 0) {
    throw "Verification failed: cake-worker.mjs exited with code $LASTEXITCODE"
  }
}

Write-Output "Installed cake-worker CLI to $binDir"
