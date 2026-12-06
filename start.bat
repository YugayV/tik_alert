@echo off
chcp 65001 >nul
cd /d "%~dp0"
title LIVE Alerts
if not exist node_modules (
  echo Устанавливаю зависимости...
  call npm install
)
start "" http://localhost:3939
node --env-file-if-exists=.env server.js
pause
