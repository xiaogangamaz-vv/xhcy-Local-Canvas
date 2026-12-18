@echo off
rem Canvas prod mode: web (vite preview) + agent, no ComfyUI. First run after a source update builds for about 1 minute.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0start-canvas.ps1" -SkipComfy -Prod %*
