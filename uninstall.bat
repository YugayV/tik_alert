@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo === Удаление автозапуска LIVE Alerts ===
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "scripts\stop.ps1"
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "scripts\shortcuts.ps1" -Remove
echo.
echo Автозапуск и ярлык удалены. Папка программы, ваши видео и настройки остались на месте.
pause
