@echo off
rem Double-click to run Tackboard on this computer.
title Tackboard
cd /d "%~dp0"
where node >nul 2>nul || (echo Tackboard needs Node.js 20 or newer. Get it from https://nodejs.org & pause & exit /b 1)
node server.js --open
if errorlevel 1 pause
