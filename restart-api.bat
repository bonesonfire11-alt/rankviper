@echo off
cd /d C:\Users\HPBP\Documents\GitHub\rankviper
start "rv-api" /min cmd /c "node server\api.mjs >> api.log 2>&1"
