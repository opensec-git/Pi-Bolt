# Correctness tests for the ahead-of-time engine: Windows' tests/aot/run.sh. Each program is compiled ahead of time three times
# (JIT on, JIT off: the two kinds of Pi build; and JIT off with every operation compiled the compact way, as outside loops and in
# the generic copies of loops) and must print exactly what a stock Bun prints running its source.
#
# Usage: tests\aot\run.ps1 [test.mjs...]      (default: every test)
# Environment: PIBOLT_BUN (the Pi-Bolt runtime; default .work\runtime\bun.exe), PIBOLT_STABLE_BUN (the reference; default `bun`),
#              AOT_BUILD_ENV (extra variables for the compile step, e.g. "BUN_JSC_useAOTLoopSplitting=0"),
#              PIBOLT_RUNTIME_OLDER (the runtime is an older engine: tests of what this tree's engine does are skipped)
param([Parameter(ValueFromRemainingArguments)][string[]]$Tests)
$ErrorActionPreference = 'Continue'
$Root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$Work = if ($env:PIBOLT_WORK) { $env:PIBOLT_WORK } else { Join-Path $Root '.work' }
$Bun = if ($env:PIBOLT_BUN) { $env:PIBOLT_BUN } else { Join-Path $Work 'runtime\bun.exe' }
$Stable = if ($env:PIBOLT_STABLE_BUN) { $env:PIBOLT_STABLE_BUN } else { 'bun' }
if (-not (Test-Path $Bun)) { Write-Host "error: no Pi-Bolt runtime at $Bun" -ForegroundColor Red; exit 1 }
$Out = Join-Path $Work 'tests\aot'
New-Item -ItemType Directory -Force $Out | Out-Null
Set-Location $PSScriptRoot
if (-not $Tests) {
	$Tests = 'liveness.mjs', 'mapset.mjs', 'realms.mjs', 'workers.mjs', 'workers-many.mjs', 'spread-loops.mjs', 'number-encoding.mjs', 'helper-calls.mjs', 'callbacks.mjs', 'methods.mjs', 'dictionaries.mjs', 'variables.mjs', 'polymorphic.mjs', 'strings.mjs', 'unicode-regexps.mjs', 'builtins.mjs', 'declined.mjs', 'deferred-builtins.mjs', 'wide-constants.mjs', 'intl-locales.mjs', 'edge-cases.mjs', 'sort-comparators.mjs', 'json-stringify.mjs', 'await-order.mjs', 'string-or-array.mjs', 'deferred-namespace.mjs', 'regexp-strings.mjs'
}
$Target = '--target=bun-windows-x64'

# Bun 1.5+ uses first-class `--aot` instead of 1.4.x `BUN_STATIC_HEAP=1 BUN_AOT=1` env vars.
$bunVer = (& $Bun --version 2>$null | Out-String).Trim()
$verParts = $bunVer -split '[.\-]'
$isBun15Plus = ($verParts.Count -ge 2) -and ([int]$verParts[0] -gt 1 -or ([int]$verParts[0] -eq 1 -and [int]$verParts[1] -ge 5))
if ($isBun15Plus) {
	function Clear-CachedImage15([string]$path) { try { [IO.File]::Open($path, 'Open', 'ReadWrite', 'ReadWrite').Close() } catch { } }
	function Read-Text15([string]$path) { if (Test-Path -LiteralPath $path) { ([IO.File]::ReadAllText($path) -replace "`r`n", "`n").TrimEnd("`n") } else { '' } }
	$status = 0
	foreach ($t in $Tests) {
		$name = [IO.Path]::GetFileNameWithoutExtension($t)
		if ($name -eq 'realms' -or $name -eq 'declined' -or $name -eq 'workers-many') {
			Write-Host "SKIP ${name}: 1.4.x static-heap / ShadowRealm test (not applicable to Bun 1.5+ --aot)"
			continue
		}
		$extra = @()
		if ($name -eq 'workers') { $extra = @('workers-entry.mjs') }
		& $Stable $t *> "$Out\$name.expected"
		foreach ($mode in 'aot', 'jit') {
			if ($mode -eq 'aot' -and ($name -eq 'typed-array-length' -or $name -eq 'regexp-strings' -or $name -eq 'string-index')) {
				Write-Host "SKIP $name (aot): mutates frozen builtin prototype (disallowed under Bun 1.5+ --aot)"
				continue
			}
			$flag = if ($mode -eq 'aot') { '--aot' } else { '--bytecode' }
			Remove-Item "$Out\$name-$mode.exe", "$Out\$name.$mode", "$Out\$name.$mode.err" -ErrorAction SilentlyContinue
			& $Bun build --compile $flag --format=esm $Target $t @extra --outfile "$Out\$name-$mode.exe" > "$Out\$name-$mode.build.out" 2> "$Out\$name-$mode.build.err"
			if (-not (Test-Path "$Out\$name-$mode.exe")) {
				Write-Host "FAIL $name ($mode): the build made no executable"
				$status = 1
				continue
			}
			$env:BUN_AOT_VERBOSE = '1'
			& "$Out\$name-$mode.exe" > "$Out\$name.$mode" 2> "$Out\$name.$mode.err"
			$env:BUN_AOT_VERBOSE = $null
			$expected = Read-Text15 "$Out\$name.expected"
			$actual = Read-Text15 "$Out\$name.$mode"
			$used = if ($mode -eq 'aot') { (Read-Text15 "$Out\$name.$mode.err") -match '(?m)^\[aot\] image:' } else { $true }
			if ($used -and $expected -ceq $actual) {
				Write-Host "PASS $name ($mode)"
			} else {
				Write-Host "FAIL $name ($mode): compiled code used: $used"
				$status = 1
			}
			Clear-CachedImage15 "$Out\$name-$mode.exe"
		}
	}
	exit $status
}

# Runs a command with these variables set (and the BUN_*/AOT ones of the caller's environment cleared), returning its exit code;
# its output goes to the files given.
function Invoke-With([hashtable]$vars, [string]$exe, [string[]]$arguments, [string]$stdout, [string]$stderr) {
	$saved = @{}
	$all = @{}
	foreach ($pair in ($env:AOT_BUILD_ENV -split '\s+' | Where-Object { $_ })) { $k, $v = $pair -split '=', 2; $all[$k] = $v }
	foreach ($k in $vars.Keys) { $all[$k] = $vars[$k] }
	foreach ($k in $all.Keys) { $saved[$k] = [Environment]::GetEnvironmentVariable($k); [Environment]::SetEnvironmentVariable($k, $all[$k]) }
	try {
		$startArgs = @{ FilePath = $exe; NoNewWindow = $true; Wait = $true; PassThru = $true; RedirectStandardOutput = $stdout; RedirectStandardError = $stderr }
		if ($arguments) { $startArgs.ArgumentList = $arguments }
		# (An executable that was just written may not start at once: the antivirus is still reading it. Once more, a moment later.)
		try { $p = Start-Process @startArgs } catch { Start-Sleep -Seconds 2; $p = Start-Process @startArgs }
		return $p.ExitCode
	} finally {
		foreach ($k in $saved.Keys) { Set-Item -LiteralPath "Env:$k" -Value $saved[$k] }
	}
}
# Windows keeps an executable's image section after its process exits, and charges the system's commit for its writable and
# uninitialized pages while it does (docs/WINDOWS.md): opening the file for writing lets go of it (nothing is written). So that
# a run of every test does not hold on to one per executable.
function Clear-CachedImage([string]$path) { try { [IO.File]::Open($path, 'Open', 'ReadWrite', 'ReadWrite').Close() } catch { } }
function Read-Text([string]$path) { if (Test-Path -LiteralPath $path) { ([IO.File]::ReadAllText($path) -replace "`r`n", "`n").TrimEnd("`n") } else { '' } }

$common = @{ BUN_JSC_useAOTLoopSplitting = '1'; BUN_JSC_aotLoopSplittingPolicy = '5'; BUN_JSC_useImmutableIntrinsics = '1'; BUN_JSC_useJIT = '0'; BUN_STATIC_HEAP = '1'; BUN_AOT = '1'; BUN_JSC_omitBytecodeFromStaticHeap = '1' }
$status = 0
foreach ($t in $Tests) {
	$name = [IO.Path]::GetFileNameWithoutExtension($t)
	# Of this tree's engine: the 15th worker of an older one ends the process, and an older one gives a built-in's namespace in a
	# module loaded later as a plain object.
	if (($name -eq 'workers-many' -or $name -eq 'deferred-namespace') -and $env:PIBOLT_RUNTIME_OLDER) { Write-Host "SKIP ${name}: the runtime is an older engine than this tree's"; continue }
	$extra = @(); $own = @{}
	if ($name -eq 'realms') { $extra = @('realms-mod.mjs') }
	if ($name -eq 'workers') { $extra = @('workers-entry.mjs') }
	if ($name -eq 'workers-many') { $extra = @('workers-many-entry.mjs') }
	& $Stable $t *> "$Out\$name.expected"
	# A plain bytecode build, run once, records the order functions are first called in: the AOT build lays code out by it.
	Invoke-With @{} $Bun (@('build', '--compile', '--bytecode', '--format=esm', $Target, $t) + $extra + @('--outfile', "$Out\$name-bytecode.exe")) "$Out\$name.build.out" "$Out\$name.build.err" | Out-Null
	Remove-Item "$Out\$name.order" -ErrorAction SilentlyContinue
	Invoke-With @{ BUN_BYTECODE_ORDER_OUT = "$Out\$name.order" } "$Out\$name-bytecode.exe" @() "$Out\$name.order.out" "$Out\$name.order.err" | Out-Null
	Clear-CachedImage "$Out\$name-bytecode.exe"
	if ($name -eq 'declined') {
		# Every function named `declined` is declined, as the compiler declines one it cannot compile. The build stops and says which
		# and why; told to go on, it builds a program whose compiled code calls them like any value.
		$own = @{ BUN_JSC_aotDeclineFunctionsNamed = 'declined'; BUN_JSC_allowAOTDeclinedFunctions = '1' }
		$vars = $common.Clone(); $vars.BUN_JSC_aotDeclineFunctionsNamed = 'declined'; $vars.BUN_AOT_JIT = '0'; $vars.BUN_ENABLE_CRASH_REPORTING = '0'
		$code = Invoke-With $vars $Bun @('build', '--compile', '--bytecode', '--format=esm', $Target, "--bytecode-order=$Out\$name.order", $t, '--outfile', "$Out\$name-stopped.exe") "$Out\$name.stopped.out" "$Out\$name.stopped.err"
		$stopped = (Read-Text "$Out\$name.stopped.out") + "`n" + (Read-Text "$Out\$name.stopped.err")
		if ($code -eq 1 -and $stopped -match 'the function .declined. .*cannot be compiled ahead of time' -and $stopped -notmatch '(?i)panic|crashed') {
			Write-Host "PASS $name (the build stops)"
		} else {
			Write-Host "FAIL $name (the build stops): exit $code"
			($stopped -split "`n" | Select-Object -Last 3) | ForEach-Object { $_.Substring(0, [Math]::Min(200, $_.Length)) }
			$status = 1
		}
	}
	foreach ($mode in 'jit-on', 'jit-off', 'compact') {
		$vars = $common.Clone()
		foreach ($k in $own.Keys) { $vars[$k] = $own[$k] }
		if ($mode -ne 'jit-on') { $vars.BUN_AOT_JIT = '0' }
		if ($mode -eq 'compact') { $vars.BUN_JSC_useAOTInlineFastPathsInLoops = '0' }
		Remove-Item "$Out\$name-$mode.exe", "$Out\$name.$mode", "$Out\$name.$mode.err" -ErrorAction SilentlyContinue
		Invoke-With $vars $Bun (@('build', '--compile', '--bytecode', '--format=esm', $Target, "--bytecode-order=$Out\$name.order", $t) + $extra + @('--outfile', "$Out\$name-$mode.exe")) "$Out\$name-$mode.build.out" "$Out\$name-$mode.build.err" | Out-Null
		if (-not (Test-Path "$Out\$name-$mode.exe")) {
			Write-Host "FAIL $name ($mode): the build made no executable"
			(Read-Text "$Out\$name-$mode.build.err") -split "`n" | Select-Object -Last 3 | ForEach-Object { "  $_" }
			$status = 1
			continue
		}
		$code = Invoke-With @{ BUN_STATIC_HEAP_VERBOSE = '1' } "$Out\$name-$mode.exe" @() "$Out\$name.$mode" "$Out\$name.$mode.err"
		$used = @(Select-String -Path "$Out\$name.$mode.err" -Pattern 'image registered: true' -SimpleMatch -ErrorAction SilentlyContinue).Count
		$expected = Read-Text "$Out\$name.expected"
		$actual = Read-Text "$Out\$name.$mode"
		# The realms test also prints memory figures, which differ by design: compare the first column only.
		if ($name -eq 'realms') {
			$expected = ($expected -split "`n" | ForEach-Object { ($_ -split ' ')[0] }) -join "`n"
			$actual = ($actual -split "`n" | ForEach-Object { ($_ -split ' ')[0] }) -join "`n"
		}
		if ($used -eq 1 -and $expected -ceq $actual) {
			Write-Host "PASS $name ($mode)"
		} else {
			Write-Host ("FAIL $name ($mode): exit 0x{0:X8}, compiled code used: {1}" -f ($code -band 0xffffffffL), $(if ($used -eq 1) { 'yes' } else { 'no' }))
			Compare-Object ($expected -split "`n") ($actual -split "`n") | Select-Object -First 5 | ForEach-Object { "  $($_.SideIndicator) $($_.InputObject)" }
			$status = 1
		}
		# More workers than the static region has blocks for: those without one ran without the static heap.
		if ($name -eq 'workers-many' -and $mode -ne 'jit-on') {
			if ((Read-Text "$Out\$name.$mode.err") -match "no room for another realm's block") {
				Write-Host "PASS $name ($mode, workers without a block)"
			} else {
				Write-Host "FAIL ${name} (${mode}): no worker ran without a block"
				$status = 1
			}
		}
		if ($name -eq 'workers' -and $mode -eq 'jit-off') {
			$code = Invoke-With @{ BUN_AOT = '0'; BUN_STATIC_HEAP_VERBOSE = '1' } "$Out\$name-$mode.exe" @() "$Out\$name.fallback" "$Out\$name.fallback.err"
			if ($code -eq 0 -and (Read-Text "$Out\$name.fallback") -ceq $expected -and (Read-Text "$Out\$name.fallback.err") -notmatch 'image registered: true') {
				Write-Host "PASS $name (bytecode fallback)"
			} else {
				Write-Host "FAIL $name (bytecode fallback): exit $code"
				Write-Host (Read-Text "$Out\$name.fallback.err")
				$status = 1
			}
		}
		Clear-CachedImage "$Out\$name-$mode.exe"
	}
}
exit $status
