# Builds the Pi-Bolt runtime on Windows: Bun on the patched WebKit (JavaScriptCore with the ahead-of-time compiler), release
# flags. Windows' scripts/build-runtime.sh.
# Usage: scripts\build-runtime.ps1 [-Lto on|off] [-PgoGenerate DIR | -PgoUse FILE | -Pgo off] [-Jobs N] [-BuildDir DIR]
#   -Lto off    no link-time optimization: a faster build that needs less memory, for working on the engine
#   -PgoGenerate DIR
#               instrument WebKit/Bun's C++ with LLVM IR PGO to write raw profiles under DIR (stage 1), into .work\runtime-pgo-gen
#   -PgoUse FILE
#               optimize WebKit/Bun's C++ with merged LLVM IR PGO profile FILE (stage 2). Without it, the recorded profile is used
#               when there is one (profiles\runtime-win32-x64.profdata.xz, from the runtime-profile workflow)
#   -Pgo off    no profile, recorded or given
#   -Jobs N     jobs at once (default: Bun's build, one per core; on a machine with 16 GB of RAM, 8 is safer)
#   -BuildDir DIR  Bun's build directory, relative to .work\bun (default: build/pibolt-release, or build/pibolt-release-nolto);
#               a directory built before is built again incrementally
# Needs: the sources (scripts\fetch-sources.ps1), Visual Studio 2022 or its Build Tools with the C++ workload, the Windows SDK and
# "C++ Clang tools for Windows" (ICU's build), LLVM 23.1, CMake, Rust (cargo), Bun 1.4.2, Go, NASM, Ruby, Python 3 with the `py`
# launcher, and Git for Windows (its perl). Run it from a shell with Visual Studio's environment loaded (Launch-VsDevShell.ps1).
param(
	[ValidateSet('on', 'off')][string]$Lto = 'on',
	[int]$Jobs = 0,
	[string]$BuildDir = '',
	[string]$PgoGenerate = '',
	[string]$PgoUse = '',
	[ValidateSet('auto', 'off')][string]$Pgo = 'auto'
)
$ErrorActionPreference = 'Stop'
$Root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$Work = if ($env:PIBOLT_WORK) { $env:PIBOLT_WORK } else { Join-Path $Root '.work' }
function Log($message) { Write-Host "==> $message" -ForegroundColor Cyan }
function Die($message) { Write-Host "error: $message" -ForegroundColor Red; exit 1 }
foreach ($tool in 'bun', 'cmake', 'cargo', 'clang-cl') { if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) { Die "'$tool' is required but not installed" } }
if (-not $env:VSINSTALLDIR) { Die "load Visual Studio's environment first (Launch-VsDevShell.ps1)" }
$WebKit = Join-Path $Work 'webkit'; $BunSrc = Join-Path $Work 'bun'
if (-not (Test-Path (Join-Path $WebKit '.git')) -or -not (Test-Path (Join-Path $BunSrc '.git'))) { Die 'sources missing: run scripts\fetch-sources.ps1 first' }

if ($PgoGenerate -and $PgoUse) { Die '-PgoGenerate and -PgoUse are mutually exclusive' }
# The recorded profile, unless one is given or none is wanted (as build-runtime.sh). The unpacked profile is named by its contents:
# the compiler reads it by path, so a new profile under the same path would leave a build directory used again as it was.
$RecordedProfile = Join-Path $Root 'profiles\runtime-win32-x64.profdata.xz'
if (-not $PgoGenerate -and -not $PgoUse -and $Pgo -eq 'auto' -and $Lto -eq 'on' -and (Test-Path $RecordedProfile)) {
	New-Item -ItemType Directory -Force $Work | Out-Null
	$PgoUse = Join-Path $Work "runtime-$((Get-FileHash $RecordedProfile -Algorithm SHA256).Hash.ToLowerInvariant().Substring(0, 16)).profdata"
	if (-not (Test-Path $PgoUse)) {
		Remove-Item (Join-Path $Work 'runtime*.profdata') -Force -ErrorAction SilentlyContinue
		# (Single quotes in the Python: Windows PowerShell drops the double quotes of an argument passed to a program.)
		& py -3 -c 'import lzma, shutil, sys; shutil.copyfileobj(lzma.open(sys.argv[1]), open(sys.argv[2], ''wb''))' $RecordedProfile "$PgoUse.tmp"
		if ($LASTEXITCODE -ne 0) { Die "cannot unpack $RecordedProfile" }
		Move-Item "$PgoUse.tmp" $PgoUse -Force
	}
	Log "profile-guided: $RecordedProfile"
}
if ($Pgo -eq 'off' -and $PgoUse) { Die '-Pgo off and -PgoUse are mutually exclusive' }
if (-not $BuildDir) {
	$BuildDir = if ($PgoGenerate) { 'build/pibolt-pgo-gen' } elseif ($PgoUse) { 'build/pibolt-pgo-use' } elseif ($Lto -eq 'off') { 'build/pibolt-release-nolto' } else { 'build/pibolt-release' }
}
$buildArgs = @('scripts/build.ts', '--profile=release-local', "--lto=$Lto", "--build-dir=$BuildDir")
if ($PgoGenerate) {
	New-Item -ItemType Directory -Force $PgoGenerate | Out-Null
	$buildArgs += "--pgo-generate=$($ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($PgoGenerate))"
	# Where lld-link finds the profile runtime (clang_rt.profile) that the instrumented objects ask for.
	$ErrorActionPreference = 'Continue'
	$rtDirs = @(& clang --target=x86_64-pc-windows-msvc -print-runtime-dir 2>$null) + @(& clang -print-resource-dir 2>$null | ForEach-Object { Join-Path $_ 'lib\windows' })
	$ErrorActionPreference = 'Stop'
	$rtDirs = @($rtDirs | Where-Object { $_ -and (Test-Path $_) })
	if ($rtDirs.Count) { $env:LIB = (@($rtDirs) + @($env:LIB)) -join ';' }
}
if ($PgoUse) { $buildArgs += "--pgo-use=$($ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($PgoUse))" }
if ($Lto -eq 'on' -and -not $PgoGenerate -and (Select-String -Quiet -SimpleMatch 'trimmable' (Join-Path $BunSrc 'scripts\build\config.ts'))) {
	$buildArgs += '--trimmable=on'
}
if ($Jobs) { $buildArgs += "-j$Jobs" }
Log "building the runtime in $BunSrc\$BuildDir (WebKit from $WebKit)"
$env:BUN_WEBKIT_PATH = $WebKit
# (MSBuild's worker processes, from ICU's build, would otherwise outlive it.)
$env:MSBUILDDISABLENODEREUSE = '1'
function Build-Runtime {
	Push-Location $BunSrc
	try {
		& bun @buildArgs
		if ($LASTEXITCODE -ne 0) { Die 'the build failed' }
	} finally { Pop-Location }
}
Build-Runtime
# Control Flow Guard checks an indirect call to a SysV-convention function with its target in the wrong register (LLVM on x64):
# each must go through WTF::callSysV(). Only scan when the runtime is compiled with /guard:cf.
if ($Lto -eq 'on' -and (Select-String -Quiet -SimpleMatch '/guard:cf' (Join-Path $BunSrc 'scripts\build\flags.ts'))) {
	Log 'checking for indirect SysV calls that Control Flow Guard would check wrongly'
	& py -3 (Join-Path $Root 'scripts\lib\check-cfg-sysv-calls.py') (Join-Path $BunSrc $BuildDir)
	if ($LASTEXITCODE -ne 0) { Die 'an indirect call to a SysV function does not go through callSysV() (see above)' }
}
# The functions that start Pi, and those it runs most, laid out together at the front of the code (a linker order file), so that
# Pi touches fewer of its pages: what Pi runs, traced in sessions of it (profiles\runtime-win32-x64.hints, from
# scripts\train-runtime-hints.ps1), then what Bun's own workloads run. The order is made with the build just done, and the runtime
# linked again with it when it changed. (As build-runtime.sh does on macOS.)
$Hints = Join-Path $Root 'profiles\runtime-win32-x64.hints'
if (-not $PgoGenerate -and (Test-Path $Hints)) {
	$Order = Join-Path $BunSrc "$BuildDir\linker.order"
	$before = if (Test-Path $Order) { (Get-FileHash $Order).Hash } else { '' }
	Log "a linker order file from $Hints"
	Push-Location $BunSrc
	try {
		& bun scripts/orderfile/generate.ts "--build-dir=$BuildDir" "--hints=$Hints" | Where-Object { $_ -match '^ *hints:|^wrote ' }
		if ($LASTEXITCODE -ne 0) { Die 'making the order file failed' }
	} finally { Pop-Location }
	if ((Get-FileHash $Order).Hash -ne $before) {
		Log 'linking the runtime again with its order file'
		Build-Runtime
	}
}

# A stage 1 (instrumented) runtime is kept out of .work\runtime, which scripts\build-pi.ps1 and the release would use.
$Runtime = Join-Path $Work $(if ($PgoGenerate) { 'runtime-pgo-gen' } else { 'runtime' })
New-Item -ItemType Directory -Force $Runtime | Out-Null
Copy-Item (Join-Path $BunSrc "$BuildDir\bun.exe") (Join-Path $Runtime 'bun.exe') -Force
foreach ($extra in 'bun-profile.exe', 'bun-profile.pdb', 'bun.pdb') {
	$from = Join-Path $BunSrc "$BuildDir\$extra"
	if (Test-Path $from) { Copy-Item $from (Join-Path $Runtime $extra) -Force }
}
if ($PgoGenerate) {
	Log "stage-1 instrumented runtime (not installed to $Work\runtime): $Runtime\bun.exe"
	exit 0
}
# Which engine it is (same hash as scripts/runtime-stamp.sh, read by scripts/build-pi.ps1 for `pi-bolt doctor`).
$stampFile = Join-Path $Runtime 'RUNTIME_STAMP'
$stampScript = @'
import glob, hashlib, json, os, sys
root = sys.argv[1]
h = hashlib.sha256()
with open(os.path.join(root, "sources.json"), "r", encoding="utf-8") as f:
    s = json.load(f)
h.update((json.dumps({"webkit": s["webkit"], "bun": s["bun"]}, sort_keys=True) + "\n").encode("utf-8"))
files = [
    os.path.join(root, "patches", "webkit.patch"),
    os.path.join(root, "patches", "bun.patch"),
    os.path.join(root, "scripts", "build-runtime.sh"),
    os.path.join(root, "scripts", "build-runtime.ps1"),
    *sorted(glob.glob(os.path.join(root, "scripts", "toolchain", "*.sh"))),
    *sorted(glob.glob(os.path.join(root, "profiles", "runtime-*.hints"))),
    *sorted(glob.glob(os.path.join(root, "profiles", "runtime-*.profdata.xz"))),
]
for path in files:
    with open(path, "rb") as f:
        h.update(f.read())
print(h.hexdigest()[:16])
'@
# (From a file: Windows PowerShell drops the double quotes of an argument passed to a program, which `py -c` would get the script
# without. What py says on stderr would also end the script under 'Stop'.)
$stampPy = Join-Path ([IO.Path]::GetTempPath()) "pibolt-runtime-stamp-$PID.py"
[IO.File]::WriteAllText($stampPy, $stampScript)
$ErrorActionPreference = 'Continue'
$stamp = (& py -3 $stampPy $Root 2>$null | Select-Object -First 1)
$stampExit = $LASTEXITCODE
$ErrorActionPreference = 'Stop'
Remove-Item $stampPy -Force -ErrorAction SilentlyContinue
if ($stampExit -eq 0 -and $stamp -match '^[0-9a-f]{16}$') {
	[IO.File]::WriteAllText($stampFile, "$stamp`n")
} elseif (Test-Path $stampFile) {
	Remove-Item $stampFile -Force
}
Log "runtime: $Runtime\bun.exe ($(& (Join-Path $Runtime 'bun.exe') --version))"
