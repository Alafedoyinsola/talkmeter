# Starts both Fiber nodes on Windows (fnn.exe from the v0.10.1 windows release in .\fiber-nodes).
# Logs go to fiber-nodes\node-a\fnn.log and fiber-nodes\node-b\fnn.log.
$root = Join-Path $PSScriptRoot '..\fiber-nodes' | Resolve-Path
$env:FIBER_SECRET_KEY_PASSWORD = (Get-Content (Join-Path $root '.password') -Raw).Trim()
$env:RUST_LOG = 'info'
foreach ($n in 'node-a', 'node-b') {
  $dir = Join-Path $root $n
  Start-Process -FilePath (Join-Path $root 'fnn.exe') `
    -ArgumentList '-c', (Join-Path $dir 'config.yml'), '-d', $dir `
    -RedirectStandardOutput (Join-Path $dir 'fnn.log') -RedirectStandardError (Join-Path $dir 'fnn.err.log') `
    -WindowStyle Hidden
  Write-Host "started $n"
}
Write-Host 'Check with: npm run fiber:status'
