# Останавливает фоновый сервер LIVE Alerts (процесс, который слушает порт 3939).
$ids = Get-NetTCPConnection -LocalPort 3939 -State Listen -ErrorAction SilentlyContinue |
  Select-Object -ExpandProperty OwningProcess -Unique
if (-not $ids) { Write-Host 'LIVE Alerts не запущен.'; return }
foreach ($id in $ids) {
  $p = Get-Process -Id $id -ErrorAction SilentlyContinue
  if ($p -and $p.ProcessName -eq 'node') { Stop-Process -Id $id -Force; Write-Host "LIVE Alerts остановлен (процесс $id)" }
  else { Write-Host "Порт 3939 занят другой программой: $($p.ProcessName)" }
}
