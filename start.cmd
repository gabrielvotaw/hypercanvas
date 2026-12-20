@echo off
rem Double-click to run hypercanvas on this computer.
title hypercanvas
cd /d "%~dp0"
where node >nul 2>nul || (echo hypercanvas needs Node.js 20 or newer. Get it from https://nodejs.org & pause & exit /b 1)
node server.js --open
if errorlevel 1 pause
