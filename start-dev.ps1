# FocusFlow AI - start backend + frontend for local development.
# Usage (PowerShell, in this folder):  .\start-dev.ps1
# If scripts are blocked:              powershell -ExecutionPolicy Bypass -File .\start-dev.ps1

$root = $PSScriptRoot
$nodeDir = Join-Path $root '.tools\node'

# Prefer an installed Node; fall back to the portable copy in .tools\node.
$pathPrefix = ''
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    if (-not (Test-Path (Join-Path $nodeDir 'node.exe'))) {
        Write-Host 'Node.js not found. Install Node 20.19+ from https://nodejs.org and run again.' -ForegroundColor Red
        exit 1
    }
    $pathPrefix = "`$env:PATH = '$nodeDir;' + `$env:PATH; "
}

$backend = Join-Path $root 'backend'
$frontend = Join-Path $root 'frontend\focus-flow'

foreach ($dir in @($backend, $frontend)) {
    if (-not (Test-Path (Join-Path $dir 'node_modules'))) {
        Write-Host "Installing packages in $dir ..."
        Start-Process powershell -ArgumentList '-NoProfile', '-Command', "$pathPrefix Set-Location '$dir'; npm install" -Wait -NoNewWindow
    }
}
if (-not (Test-Path (Join-Path $backend '.env'))) {
    Copy-Item (Join-Path $backend '.env.example') (Join-Path $backend '.env')
}

Start-Process powershell -ArgumentList '-NoExit', '-NoProfile', '-Command', "$pathPrefix `$Host.UI.RawUI.WindowTitle = 'FocusFlow backend'; Set-Location '$backend'; npm start"
Start-Process powershell -ArgumentList '-NoExit', '-NoProfile', '-Command', "$pathPrefix `$Host.UI.RawUI.WindowTitle = 'FocusFlow frontend :5173'; Set-Location '$frontend'; npm run dev"

# Vite listens on ::1 (IPv6 localhost), the backend on all addresses: try both families.
function Test-Port([int]$port) {
    foreach ($target in @(@('InterNetwork', '127.0.0.1'), @('InterNetworkV6', '::1'))) {
        $family = [Enum]::Parse([System.Net.Sockets.AddressFamily], $target[0])
        $client = New-Object System.Net.Sockets.TcpClient($family)
        try { if ($client.ConnectAsync($target[1], $port).Wait(1000) -and $client.Connected) { return $true } }
        catch { }
        finally { $client.Dispose() }
    }
    return $false
}

# Backend port comes from backend\.env (PORT=...), default 4000.
$backendPort = 4000
$portLine = Get-Content (Join-Path $backend '.env') | Where-Object { $_ -match '^\s*PORT\s*=\s*(\d+)' } | Select-Object -First 1
if ($portLine -match '(\d+)') { $backendPort = [int]$Matches[1] }

Write-Host "Waiting for the servers (backend :$backendPort, frontend :5173; first start takes about 20 s)..."
$deadline = (Get-Date).AddSeconds(90)
while ((Get-Date) -lt $deadline) {
    if ((Test-Port $backendPort) -and (Test-Port 5173)) {
        Start-Process 'http://localhost:5173'
        Write-Host 'Opened http://localhost:5173  (close the two server windows to stop)' -ForegroundColor Green
        exit 0
    }
    Start-Sleep -Seconds 1
}
Write-Host 'Servers did not start within 90 s - check the two server windows for errors.' -ForegroundColor Yellow
