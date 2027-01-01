# JNI build for an unpacked pyopenjtalk 0.4.1 sdist. Use -Desktop for Windows tests.
param(
    [string]$Ndk=$env:ANDROID_NDK_HOME,
    [string]$Cmake="cmake",
    [string]$Ninja="ninja",
    [Parameter(Mandatory)][string]$Jtalk,
    [Parameter(Mandatory)][string]$OutputDir,
    [switch]$Desktop
)
$ErrorActionPreference="Stop"
$build=[IO.Path]::GetFullPath($OutputDir)
if($Desktop){
    if(!(Test-Path "$env:JAVA_HOME/include/jni.h")){throw "Set JAVA_HOME to the JDK"}
    & $Cmake -S "$PSScriptRoot/haya-native" -B "$build/windows" "-DJTALK=$Jtalk" -A x64
    if($LASTEXITCODE){throw "CMake configure failed"}
    & $Cmake --build "$build/windows" --config Release -j 6
    if($LASTEXITCODE){throw "Windows JNI build failed"}
    return
}
if(!$Ndk){throw "Set ANDROID_NDK_HOME"}
& $Cmake -G Ninja "-DCMAKE_MAKE_PROGRAM=$Ninja" -S "$PSScriptRoot/haya-native" -B "$build/arm" "-DJTALK=$Jtalk" "-DCMAKE_TOOLCHAIN_FILE=$Ndk/build/cmake/android.toolchain.cmake" -DANDROID_ABI=arm64-v8a -DANDROID_PLATFORM=android-26 -DANDROID_SUPPORT_FLEXIBLE_PAGE_SIZES=ON -DCMAKE_BUILD_TYPE=Release
if($LASTEXITCODE){throw "CMake configure failed"}
& $Cmake --build "$build/arm" -j 6
if($LASTEXITCODE){throw "ARM64 JNI build failed"}
New-Item -ItemType Directory -Force "$build/jni/arm64-v8a" | Out-Null
Copy-Item -LiteralPath "$build/arm/libluna_jtalk.so" -Destination "$build/jni/arm64-v8a/"
