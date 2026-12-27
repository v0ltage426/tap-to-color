@echo off
rem Browsers block JS modules on file://, so serve the folder locally.
cd /d "%~dp0"
start "" http://127.0.0.1:8765/
python -m http.server 8765 --bind 127.0.0.1
