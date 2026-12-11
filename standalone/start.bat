@echo off
rem ---------------------------------------------------------------
rem  TELA Workbench (standalone) double-click launcher.
rem  This file is intentionally pure ASCII: cmd.exe mis-parses
rem  multi-byte characters when the console codepage changes, so all
rem  Chinese text lives in server.mjs instead (it prints correctly
rem  under chcp 65001 without touching the batch parser).
rem ---------------------------------------------------------------
chcp 65001 > nul
setlocal enabledelayedexpansion

set "HERE=%~dp0"
set "NODE_EXE="

rem 1) Prefer node from PATH (normal Node.js installation).
for %%I in (node.exe) do if not defined NODE_EXE set "NODE_EXE=%%~$PATH:I"

rem 2) A portable copy shipped next to this file: runtime\node.exe.
rem    This is the only path that works on a machine with neither Node.js
rem    nor DeepSeek Harness installed, so it is checked before the host paths.
if not defined NODE_EXE (
  if exist "%HERE%runtime\node.exe" set "NODE_EXE=%HERE%runtime\node.exe"
)

rem 3) Fall back to the node bundled with DeepSeek Harness.
if not defined NODE_EXE (
  set "CAND=D:\Program Files (x86)\DeepSeek Harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe"
  if exist "!CAND!" set "NODE_EXE=!CAND!"
)

rem 4) Last resort: the node-tools folder.
if not defined NODE_EXE (
  set "CAND=D:\Program Files (x86)\DSH_Data\node-tools\node.exe"
  if exist "!CAND!" set "NODE_EXE=!CAND!"
)

if not defined NODE_EXE (
  echo.
  echo   [ERROR] node.exe not found.
  echo   This workbench needs a Node.js runtime to serve the page and API.
  echo   Either install Node.js 18 or newer, or drop a portable node.exe
  echo   into the "runtime" folder next to this file, then run it again.
  echo.
  pause
  exit /b 1
)

"%NODE_EXE%" "%HERE%server.mjs" %*

if errorlevel 1 (
  echo.
  echo   [ERROR] The workbench exited with an error. See the message above.
  echo.
  pause
)
endlocal
