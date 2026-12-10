@echo off
cd /d "%~dp0"
title LeanPrompt evaluation
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is not installed. Install the LTS version from https://nodejs.org and run this file again.
  start https://nodejs.org
  pause
  exit /b
)
echo.
echo  LeanPrompt answer-quality evaluation
echo  -----------------------------------
echo  Uses your free Groq API key. The key stays on this computer and is not saved.
echo  Get one at https://console.groq.com/keys
echo.
rem Read the key without showing it on screen.
for /f "usebackq delims=" %%k in (`powershell -NoProfile -Command "$s = Read-Host 'Paste your Groq API key (hidden) and press Enter' -AsSecureString; [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($s))"`) do set "GROQ_API_KEY=%%k"
echo.
echo Picking a model, then running 180 prompts. This takes about 5-15 minutes (free-tier rate limits)...
node leanprompt-eval.mjs --provider groq --concurrency 1
echo.
echo Done. Report: %~dp0eval\results\report.md
pause
