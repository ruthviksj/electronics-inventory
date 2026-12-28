@echo off
cd /d "%~dp0"
if not exist ".tools\node_modules\@google\clasp" call npm install --prefix .tools --ignore-scripts --no-audit --no-fund @google/clasp@3.4.1
node deploy.js setup
echo.
pause
