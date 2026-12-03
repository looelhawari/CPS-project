@echo off
setlocal enabledelayedexpansion
title OT Zero-Trust Gateway - Control Panel
color 0B

rem --- locate this script's folder and the Git Bash executable ---
set "REPO=%~dp0"
if "%REPO:~-1%"=="\" set "REPO=%REPO:~0,-1%"
set "BREPO=%REPO:\=/%"

set "GITBASH="
for %%P in (
  "C:\Program Files\Git\bin\bash.exe"
  "D:\Program Files\Git\bin\bash.exe"
  "C:\Program Files (x86)\Git\bin\bash.exe"
) do if exist "%%~P" set "GITBASH=%%~P"
if not defined GITBASH for /f "delims=" %%G in ('where bash.exe 2^>nul') do if not defined GITBASH set "GITBASH=%%G"

if not defined GITBASH (
  echo [ERROR] Git Bash was not found. Install "Git for Windows" and try again.
  pause & exit /b 1
)

:menu
cls
echo ============================================================
echo    OT ZERO-TRUST GATEWAY  -  Control Panel
echo    (Arab Academy - Cyber-Physical Security project)
echo ============================================================
echo.
echo    SETUP
echo      1.  START the lab      (bring up + firewall rule + viewers)
echo      2.  OPEN the 4 web apps in the browser
echo.
echo    DEMO / ATTACKS
echo      3.  LIVE DEMO          (segmentation, login, modbus, scorecard)
echo      4.  RUN 11 ATTACKS  +  show the mitigation for each
echo      5.  RUN 11 ATTACKS  -^>  scorecard (results.csv)
echo      6.  RUN ONE ATTACK    (pick 1..11)
echo.
echo    PROOFS
echo      7.  GATE A   (firewall / segmentation proof)
echo      8.  GATE B   (certificate + TOTP + session reaper)
echo.
echo    SHUTDOWN
echo      9.  STOP the web viewers
echo     10.  STOP the lab
echo      0.  Exit
echo ============================================================
set "choice="
set /p "choice=   Choose a number and press Enter:  "

if "%choice%"=="1"  goto start_lab
if "%choice%"=="2"  goto open_apps
if "%choice%"=="3"  goto demo
if "%choice%"=="4"  goto attacks_mit
if "%choice%"=="5"  goto attacks_score
if "%choice%"=="6"  goto one_attack
if "%choice%"=="7"  goto gate_a
if "%choice%"=="8"  goto gate_b
if "%choice%"=="9"  goto stop_view
if "%choice%"=="10" goto stop_lab
if "%choice%"=="0"  exit /b 0
goto menu

:runbash
rem %~1 = bash command to run inside the repo
"%GITBASH%" -lc "cd '%BREPO%' && export MSYS_NO_PATHCONV=1 MSYS2_ARG_CONV_EXCL='*' && %~1"
echo.
echo ------------------------------------------------------------
pause
goto menu

:start_lab
cls
echo [*] Starting the lab (this can take 1-2 minutes the first time)...
call :runbash "echo '--- starting 15 containers ---'; docker-compose -f compose.yaml up -d; echo '--- applying host firewall rule ---'; bash scripts/host_fw_setup.sh; echo '--- starting web viewers ---'; bash integration/view.sh; echo; echo 'LAB IS UP. Use option 2 to open the web apps.'"

:open_apps
start "" "http://127.0.0.1:1880/tank"
start "" "http://127.0.0.1:8088/"
start "" "http://127.0.0.1:8081/guacamole/"
start "" "http://127.0.0.1:5601/"
echo.
echo   Opened: HMI, PLC, Guacamole, Kibana in your browser.
echo   (If a tab fails to load, run option 1 first, wait ~1 min, then option 2.)
echo.
pause
goto menu

:demo
cls
call :runbash "bash integration/demo.sh"

:attacks_mit
cls
call :runbash "bash integration/attacks_demo.sh"

:attacks_score
cls
echo [*] Running all 11 attacks and scoring (takes ~5-6 minutes)...
call :runbash "bash integration/run_all.sh; echo; echo '--- results.csv ---'; cat integration/results/latest.csv"

:one_attack
cls
set "n="
set /p "n=   Which attack? (01 .. 11):  "
if "%n%"=="" goto menu
call :runbash "COMPOSE=docker-compose bash attacks/scenarios/%n%/attack.sh"

:gate_a
cls
call :runbash "docker-compose -f infra/compose.dev.yaml up -d --build; bash infra/gate_a.sh"

:gate_b
cls
call :runbash "bash jumphost/gate_b.sh"

:stop_view
cls
call :runbash "bash integration/view.sh stop; echo 'web viewers stopped.'"

:stop_lab
cls
call :runbash "docker-compose -f compose.yaml down; bash integration/view.sh stop 2>/dev/null; echo 'lab stopped.'"
