@echo off
setlocal EnableExtensions

title Verdok CPNS Kemenkum 2026 - Update

chcp 65001 >nul 2>&1
set "PYTHONUTF8=1"
set "PYTHONIOENCODING=utf-8"

REM Capture paths BEFORE EnableDelayedExpansion so paths containing '!' stay intact
set "REPO_DIR=%~dp0"
set "OCR_DIR=%REPO_DIR%ocr-server"
set "UPDATER=%OCR_DIR%\updater.py"
set "DEPS_FLAG=%REPO_DIR%logs\.deps_sync_needed"
set "HAS_ARGS=%~1"
set "WAS_RUNNING=0"
set "EXIT_CODE=0"
set "VIRTUAL_ENV="
set "PYTHONHOME="
set "PYTHONPATH="
set "PATH=%USERPROFILE%\.local\bin;%USERPROFILE%\.cargo\bin;%LOCALAPPDATA%\uv\bin;%PATH%"

setlocal EnableDelayedExpansion

REM Wrap update logic in a single block so cmd.exe parses it into memory
REM before updater.py can replace update.bat itself on disk.
(
    if not defined HAS_ARGS (
        for /f "tokens=5" %%P in ('netstat -ano 2^>nul ^| findstr /R /C:":8765 .*LISTENING"') do (
            if not "%%P"=="0" (
                set "WAS_RUNNING=1"
                echo Menghentikan sementara OCR Server ^(PID %%P^) sebelum update...
                taskkill /F /PID %%P >nul 2>&1
            )
        )
    )

    if exist "!OCR_DIR!\.venv\Scripts\python.exe" (
        "!OCR_DIR!\.venv\Scripts\python.exe" "!UPDATER!" --no-dep-sync %*
        set "EXIT_CODE=!ERRORLEVEL!"
    ) else (
        where uv >nul 2>&1
        if not errorlevel 1 (
            uv run --directory "!OCR_DIR!" --no-sync python "!UPDATER!" --no-dep-sync %*
            set "EXIT_CODE=!ERRORLEVEL!"
        ) else (
            where python >nul 2>&1
            if not errorlevel 1 (
                python "!UPDATER!" --no-dep-sync %*
                set "EXIT_CODE=!ERRORLEVEL!"
            ) else (
                echo ERROR: Python atau 'uv' belum ditemukan.
                echo Jalankan start.bat terlebih dahulu, atau lakukan 'git pull' manual.
                if not defined HAS_ARGS pause
                exit /b 1
            )
        )
    )

    if exist "!DEPS_FLAG!" (
        where uv >nul 2>&1
        if not errorlevel 1 (
            echo.
            echo Menyinkronkan dependency Python ^(uv sync --frozen^)...
            pushd "!OCR_DIR!"
            uv sync --frozen
            if errorlevel 1 (
                echo PERINGATAN: uv sync gagal. Jalankan start.bat untuk mencoba ulang.
            ) else (
                del /f /q "!DEPS_FLAG!" >nul 2>&1
                echo Dependency Python berhasil disinkronkan.
            )
            popd
        ) else (
            echo PERINGATAN: 'uv' tidak ditemukan. Jalankan start.bat untuk menyinkronkan dependency.
        )
    )

    echo.
    if "!WAS_RUNNING!"=="1" (
        echo Menyalakan ulang OCR Server di jendela baru...
        start "Verdok CPNS Kemenkum 2026 - Local OCR Server" "!REPO_DIR!start.bat"
    )
    if not defined HAS_ARGS pause
    exit /b !EXIT_CODE!
)
