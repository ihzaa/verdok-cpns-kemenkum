@echo off
setlocal EnableExtensions EnableDelayedExpansion

title Verdok CPNS Kemenkum 2026 - Local OCR Server

set "REPO_DIR=%~dp0"
set "OCR_DIR=%REPO_DIR%ocr-server"
set "EXT_DIR=%REPO_DIR%extension"
set "PATH=%USERPROFILE%\.local\bin;%USERPROFILE%\.cargo\bin;%PATH%"

echo ============================================================
echo   Verdok CPNS Kemenkum 2026 Co-Pilot - Setup ^& Launcher
echo ============================================================
echo.

REM 1. Pastikan uv terpasang (otomatis install via PowerShell jika belum ada)
where uv >nul 2>&1
if errorlevel 1 (
    echo [1/3] 'uv' belum terpasang. Menginstal uv secara otomatis...
    powershell -NoProfile -ExecutionPolicy Bypass -Command "irm https://astral.sh/uv/install.ps1 | iex"
    set "PATH=%USERPROFILE%\.local\bin;%USERPROFILE%\.cargo\bin;%PATH%"
    where uv >nul 2>&1
    if errorlevel 1 (
        echo.
        echo ERROR: Gagal menemukan 'uv' setelah instalasi.
        echo        Pastikan koneksi internet aktif, atau tutup dan buka ulang jendela ini.
        pause
        exit /b 1
    )
) else (
    for /f "delims=" %%V in ('uv --version') do echo [1/3] uv terdeteksi ^(%%V^).
)

REM 2. Sinkronkan Python & dependency secara terisolasi lewat uv
echo [2/3] Menyiapkan environment Python ^& dependency ^(pertama kali butuh internet ~1-2 menit^)...
pushd "%OCR_DIR%"
if exist ".venv" (
    set "VENV_BROKEN=0"
    if not exist ".venv\Scripts\python.exe" (
        set "VENV_BROKEN=1"
    ) else (
        ".venv\Scripts\python.exe" -c "import sys" >nul 2>&1
        if errorlevel 1 set "VENV_BROKEN=1"
    )
    if "!VENV_BROKEN!"=="1" (
        echo       Environment lama/pindah folder terdeteksi. Membangun ulang .venv...
        rmdir /s /q ".venv"
    )
)
uv sync --frozen
if errorlevel 1 (
    popd
    echo.
    echo ERROR: 'uv sync' gagal. Periksa koneksi internet lalu coba jalankan start.bat lagi.
    pause
    exit /b 1
)

echo       Environment siap.
echo.
echo ------------------------------------------------------------
echo   Chrome Extension ^(cukup dipasang 1x di Chrome/Edge/Brave^):
echo     1. Buka chrome://extensions/
echo     2. Aktifkan 'Developer mode' ^(pojok kanan atas^)
echo     3. Klik 'Load unpacked' -^> pilih folder:
echo        %EXT_DIR%
echo ------------------------------------------------------------
echo.

if /I "%~1"=="--install-only" (
    popd
    echo Instalasi selesai. Klik 2x start.bat kapan saja untuk menyalakan OCR server.
    exit /b 0
)

REM 3. Hentikan server lama di port 8765 jika masih aktif
for /f "tokens=5" %%P in ('netstat -ano ^| findstr /R ":8765 .*LISTENING"') do (
    if not "%%P"=="0" (
        taskkill /F /PID %%P >nul 2>&1
    )
)

set "RELOAD_FLAG="
if /I "%~1"=="--reload" set "RELOAD_FLAG=--reload"
if /I "%~1"=="--dev" set "RELOAD_FLAG=--reload"

echo [3/3] Menyalakan Local OCR Server di http://127.0.0.1:8765
echo       Jangan tutup jendela ini selama verifikasi ^(Ctrl+C untuk berhenti^).
echo.

uv run python -m uvicorn main:app --host 127.0.0.1 --port 8765 --log-level warning %RELOAD_FLAG%
set "EXIT_CODE=%ERRORLEVEL%"
popd

if not "%EXIT_CODE%"=="0" (
    echo.
    echo Server berhenti dengan kode error %EXIT_CODE%.
    pause
)

exit /b %EXIT_CODE%
