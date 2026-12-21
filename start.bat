@echo off
setlocal EnableExtensions

title Verdok CPNS Kemenkum 2026 - Local OCR Server

REM Capture paths BEFORE EnableDelayedExpansion so paths containing '!' stay intact
set "REPO_DIR=%~dp0"
set "OCR_DIR=%REPO_DIR%ocr-server"
set "EXT_DIR=%REPO_DIR%extension"
set "VIRTUAL_ENV="
set "PYTHONHOME="
set "PYTHONPATH="
set "PATH=%USERPROFILE%\.local\bin;%USERPROFILE%\.cargo\bin;%LOCALAPPDATA%\uv\bin;%PATH%"

setlocal EnableDelayedExpansion

echo ============================================================
echo   Verdok CPNS Kemenkum 2026 Co-Pilot - Setup ^& Launcher
echo ============================================================
echo.

REM 1. Pastikan uv terpasang (otomatis install via PowerShell jika belum ada)
where uv >nul 2>&1
if errorlevel 1 (
    echo [1/3] 'uv' belum terpasang. Menginstal uv secara otomatis...
    powershell -NoProfile -ExecutionPolicy Bypass -Command "irm https://astral.sh/uv/install.ps1 | iex"
    set "PATH=%USERPROFILE%\.local\bin;%USERPROFILE%\.cargo\bin;%LOCALAPPDATA%\uv\bin;%PATH%"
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

REM 2. Pastikan model ONNX offline lengkap
set "MISSING_MODELS=0"
for %%M in (
    PP-OCRv6_det_tiny.onnx
    PP-OCRv6_rec_tiny.onnx
    ch_PP-OCRv5_det_mobile.onnx
    latin_PP-OCRv5_rec_mobile.onnx
    ch_ppocr_mobile_v2.0_cls_mobile.onnx
) do (
    if not exist "!OCR_DIR!\models\%%M" (
        echo WARNING: Model offline tidak ditemukan: ocr-server\models\%%M
        set "MISSING_MODELS=1"
    )
)
if "!MISSING_MODELS!"=="1" (
    echo          Pastikan repository di-clone secara utuh ^(git pull / git status^).
)

REM 3. Hentikan server lama di port 8765 dulu agar .venv tidak terkunci saat uv sync
if /I not "%~1"=="--install-only" (
    for /f "tokens=5" %%P in ('netstat -ano 2^>nul ^| findstr /R /C:":8765 .*LISTENING"') do (
        if not "%%P"=="0" (
            echo       Menghentikan OCR server lama ^(PID %%P^)...
            taskkill /F /PID %%P >nul 2>&1
        )
    )
)

REM 4. Sinkronkan Python & dependency secara terisolasi lewat uv
echo [2/3] Menyiapkan environment Python ^& dependency ^(pertama kali butuh internet ~1-2 menit^)...
pushd "!OCR_DIR!"
if exist ".venv" (
    set "VENV_BROKEN=0"
    if not exist ".venv\Scripts\python.exe" (
        set "VENV_BROKEN=1"
    ) else (
        ".venv\Scripts\python.exe" -c "import sys" >nul 2>&1
        if errorlevel 1 set "VENV_BROKEN=1"
    )
    if "!VENV_BROKEN!"=="0" (
        if exist ".venv\Scripts\uvicorn.exe" (
            ".venv\Scripts\uvicorn.exe" --version >nul 2>&1
            if errorlevel 1 set "VENV_BROKEN=1"
        )
    )
    if "!VENV_BROKEN!"=="1" (
        echo       Environment lama/pindah folder/beda OS terdeteksi. Membangun ulang .venv...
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

if exist "!REPO_DIR!logs\.deps_sync_needed" del /f /q "!REPO_DIR!logs\.deps_sync_needed" >nul 2>&1

echo       Environment siap.
echo.
echo ------------------------------------------------------------
echo   Chrome Extension ^(cukup dipasang 1x di Chrome/Edge/Brave^):
echo     1. Buka chrome://extensions/
echo     2. Aktifkan 'Developer mode' ^(pojok kanan atas^)
echo     3. Klik 'Load unpacked' -^> pilih folder:
echo        !EXT_DIR!
echo ------------------------------------------------------------
echo.

if /I "%~1"=="--install-only" (
    popd
    echo Instalasi selesai. Klik 2x start.bat kapan saja untuk menyalakan OCR server.
    exit /b 0
)

set "RELOAD_FLAG="
if /I "%~1"=="--reload" set "RELOAD_FLAG=--reload"
if /I "%~1"=="--dev" set "RELOAD_FLAG=--reload"

if defined RELOAD_FLAG (
    echo [3/3] Menyalakan Local OCR Server di http://127.0.0.1:8765 ^(mode dev --reload^)
) else (
    echo [3/3] Menyalakan Local OCR Server di http://127.0.0.1:8765
)
echo       Jangan tutup jendela ini selama verifikasi ^(Ctrl+C untuk berhenti^).
echo.

uv run --frozen python -m uvicorn main:app --host 127.0.0.1 --port 8765 --log-level warning %RELOAD_FLAG%
set "EXIT_CODE=%ERRORLEVEL%"
popd

if not "%EXIT_CODE%"=="0" (
    echo.
    echo Server berhenti dengan kode error %EXIT_CODE%.
    pause
)

exit /b %EXIT_CODE%
