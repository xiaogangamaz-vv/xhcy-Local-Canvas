@echo off
rem Canvas only: web + agent, no ComfyUI. You can edit cards, but generation needs ComfyUI.
powershell -NoProfile -ExecutionPolicy Bypass -File "E:\canvas-proj\start-canvas.ps1" -SkipComfy %*
