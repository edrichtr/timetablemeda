@echo off
setlocal
cd /d "%~dp0.."
for /d %%D in (".tools\node-v22.*-win-x64") do if exist "%%~fD\node.exe" set "PATH=%%~fD;%PATH%"
for /d %%D in ("%ProgramFiles%\Java\jdk-21*") do if exist "%%~fD\bin\java.exe" set "JAVA_HOME=%%~fD"
if defined JAVA_HOME set "PATH=%JAVA_HOME%\bin;%PATH%"
node scripts/dev.mjs
if errorlevel 1 pause
