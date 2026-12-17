@echo off
cd /d C:\Users\HPBP\Documents\GitHub\rankviper
start "rv-api" /min node server\api.mjs >> api.log 2>&1
start "rv-worker" /min node server\worker.mjs >> worker.log 2>&1
