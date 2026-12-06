# Создаёт или удаляет ярлык на рабочем столе и автозапуск LIVE Alerts.
# Использование: install.bat / uninstall.bat (вызывают этот файл)
param([switch]$Remove)

$appDir   = Split-Path -Parent $PSScriptRoot
$launcher = Join-Path $PSScriptRoot 'launch.vbs'
$desktop  = [Environment]::GetFolderPath('Desktop')
$startup  = [Environment]::GetFolderPath('Startup')
$desktopLnk = Join-Path $desktop 'LIVE Alerts.lnk'
$startupLnk = Join-Path $startup 'LIVE Alerts.lnk'

if ($Remove) {
  foreach ($p in @($desktopLnk, $startupLnk)) {
    if (Test-Path $p) { Remove-Item $p -Force; Write-Host "Удалён: $p" }
  }
  return
}

$shell = New-Object -ComObject WScript.Shell
$icon  = "$env:SystemRoot\System32\shell32.dll,137"

$lnk = $shell.CreateShortcut($desktopLnk)
$lnk.TargetPath = "$env:SystemRoot\System32\wscript.exe"
$lnk.Arguments = "`"$launcher`""
$lnk.WorkingDirectory = $appDir
$lnk.IconLocation = $icon
$lnk.Description = 'LIVE Alerts — открыть панель'
$lnk.Save()
Write-Host "Ярлык на рабочем столе: $desktopLnk"

$lnk = $shell.CreateShortcut($startupLnk)
$lnk.TargetPath = "$env:SystemRoot\System32\wscript.exe"
$lnk.Arguments = "`"$launcher`" /silent"
$lnk.WorkingDirectory = $appDir
$lnk.IconLocation = $icon
$lnk.Description = 'LIVE Alerts — фоновый запуск при входе в Windows'
$lnk.Save()
Write-Host "Автозапуск: $startupLnk"
