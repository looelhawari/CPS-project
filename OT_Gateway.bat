@echo off
setlocal enabledelayedexpansion
title OT Zero-Trust Gateway - Running everything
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
  echo [ERROR] Git Bash was not found. Install "Git for Windows" and run this again.
  pause & exit /b 1
)

cls
echo ============================================================
echo    OT ZERO-TRUST GATEWAY  -  running the full demo
echo    (Arab Academy - Cyber-Physical Security project)
echo ============================================================
echo    Project folder: %REPO%
echo    Sit back - this does EVERYTHING automatically (~7-9 min).
echo ============================================================
echo.

rem STEP 1 - bring the lab up + firewall rule + viewers
"%GITBASH%" -lc "cd '%BREPO%' && export MSYS_NO_PATHCONV=1 MSYS2_ARG_CONV_EXCL='*' && echo '[1/3] Starting the lab - 15 containers (1-2 min first time)...'; docker-compose -f compose.yaml up -d; echo; echo '[*] Applying the host firewall rule...'; bash scripts/host_fw_setup.sh; echo '[*] Starting the web viewers...'; bash integration/view.sh; echo; echo '[*] Lab is up. Opening the 4 web apps...'"

rem STEP 2 - open the 6 web apps
start "" "http://127.0.0.1:1880/tank"
start "" "http://127.0.0.1:8088/"
start "" "http://127.0.0.1:8090/"
start "" "http://127.0.0.1:8095/"
start "" "http://127.0.0.1:8081/guacamole/"
start "" "http://127.0.0.1:5601/"

rem STEP 3 - run all 11 attacks + scorecard
"%GITBASH%" -lc "cd '%BREPO%' && export MSYS_NO_PATHCONV=1 MSYS2_ARG_CONV_EXCL='*' && echo '[2/3] Running all 11 attacks + detection (~5-6 min). Watch the web apps...'; bash integration/run_all.sh; echo; echo '[3/3] ============== SCORECARD =============='; (column -s, -t integration/results/latest.csv 2>/dev/null || cat integration/results/latest.csv); echo; P=$(awk -F, 'NR>1 && $2==\"yes\"' integration/results/latest.csv | wc -l | tr -d ' '); D=$(awk -F, 'NR>1 && $3==\"yes\"' integration/results/latest.csv | wc -l | tr -d ' '); echo \"Prevention: $P/11    Detection: $D/11\"; echo; echo 'Kibana: http://127.0.0.1:5601  ->  Dashboards  ->  OT Gateway - Security Monitoring'"

echo.
echo ============================================================
echo   ALL DONE. The 6 web apps are open in your browser:
echo     HMI (tank gauge)   http://127.0.0.1:1880/tank
echo     PLC (tank + pump)  http://127.0.0.1:8088/
echo     Firewall console   http://127.0.0.1:8090/
echo     Attack console     http://127.0.0.1:8095/
echo     Guacamole login    http://127.0.0.1:8081/guacamole/
echo     Kibana dashboard   http://127.0.0.1:5601
echo ============================================================
pause
