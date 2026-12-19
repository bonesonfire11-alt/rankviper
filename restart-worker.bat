@echo off
cd /d C:\Users\HPBP\Documents\GitHub\rankviper
start "rv-worker" /min cmd /c "node server\worker.mjs >> worker.log 2>&1"
