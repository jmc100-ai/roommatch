param([int]$Port = 4177)
$conns = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
if (-not $conns) { Write-Output "nothing listening on $Port"; exit 0 }
foreach ($c in $conns) {
  try {
    Stop-Process -Id $c.OwningProcess -Force -ErrorAction Stop
    Write-Output "killed pid $($c.OwningProcess)"
  } catch {
    Write-Output "failed to kill pid $($c.OwningProcess): $($_.Exception.Message)"
  }
}
