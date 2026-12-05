@echo off
chcp 65001 >nul
rem YOYO sunucusunu baslatir (Windows: cift tiklayin)
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js bulunamadi. https://nodejs.org adresinden LTS surumunu kurun.
  pause
  exit /b 1
)
node server.js
pause
