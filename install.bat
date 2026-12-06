@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo === Установка LIVE Alerts ===
where node >nul 2>nul || (echo Не найден Node.js. Установите его с https://nodejs.org и запустите install.bat снова. & pause & exit /b 1)
if not exist node_modules call npm install
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "scripts\shortcuts.ps1"
wscript "scripts\launch.vbs"
echo.
echo Готово! Программа работает в фоне и будет запускаться сама при включении компьютера.
echo Панель: ярлык "LIVE Alerts" на рабочем столе или http://localhost:3939
pause
