@echo off
setlocal EnableExtensions

title Verdok CPNS Kemenkum 2026 - Update

set "REPO_DIR=%~dp0"
set "OCR_DIR=%REPO_DIR%ocr-server"
set "UPDATER=%OCR_DIR%\updater.py"
set "VIRTUAL_ENV="
set "PYTHONHOME="
set "PYTHONPATH="
set "PATH=%USERPROFILE%\.local\bin;%USERPROFILE%\.cargo\bin;%LOCALAPPDATA%\uv\bin;%PATH%"

if exist "%OCR_DIR%\.venv\Scripts\python.exe" (
    "%OCR_DIR%\.venv\Scripts\python.exe" "%UPDATER%" %*
    goto :done
)

where uv >nul 2>&1
if not errorlevel 1 (
    uv run --directory "%OCR_DIR%" --no-sync python "%UPDATER%" %*
    goto :done
)

where python >nul 2>&1
if not errorlevel 1 (
    python "%UPDATER%" %*
    goto :done
)

echo ERROR: Python atau 'uv' belum ditemukan.
echo Jalankan start.bat terlebih dahulu, atau lakukan 'git pull' manual.
pause
exit /b 1

:done
set "EXIT_CODE=%ERRORLEVEL%"
echo.
pause
exit /b %EXIT_CODE%
