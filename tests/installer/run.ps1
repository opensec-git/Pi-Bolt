# Windows' tests/installer/run.sh: install.ps1's checks of what it downloads, against the latest release served from a local
# folder (PIBOLT_DOWNLOAD_BASE):
#   - the release as published installs, its signature verified;
#   - without SHA256SUMS.sig it is not installed (every Windows release is signed), with PIBOLT_ALLOW_UNSIGNED=1 neither: only
#     with PIBOLT_ALLOW_UNSIGNED set to the SHA-256 of that SHA256SUMS, which is then said in a warning;
#   - an archive replaced together with its checksum is not installed (the signature of SHA256SUMS does not match);
#   - an update keeps the build it replaces as <name>.previous (for pi-bolt update --rollback), and the same build installed
#     again does not replace the one kept;
#   - an update that cannot replace a file (another program has it open) leaves the build that was there whole, with nothing of the
#     new one in it;
#   - a copy of the build it replaces that fails part of the way is not kept as .previous;
#   - PIBOLT_CHANNEL=beta is kept for the installation's updates (<install>\channel), and stable takes it away;
#   - uninstall uninstalls the remote control task of this installation, and leaves another Pi-Bolt's.
#   - uninstall removes Pi-Bolt's own files and leaves the others of a shared folder; it is offered when only the JIT build is
#     installed; another build comes off PATH only after the question about PATH.
# Each run installs into a folder of its own and leaves PATH as it is (PIBOLT_NO_PATH). Needs Python 3 and gh (or a
# GitHub token for gh).
#
# Usage: tests\installer\run.ps1
$ErrorActionPreference = 'Continue'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$name = 'pi-bolt-win32-x64'
$work = Join-Path ([IO.Path]::GetTempPath()) "pibolt-installer-$([Guid]::NewGuid().ToString('N').Substring(0, 8))"
$script:status = 0
function Write-Pass([string]$what) { Write-Host "PASS $what" }
function Write-Fail([string]$what, [string]$out = '') { Write-Host "FAIL $what"; if ($out) { Write-Host $out }; $script:status = 1 }

$good = Join-Path $work 'good'
New-Item -ItemType Directory -Force -Path $good | Out-Null
# (Tried three times: GitHub's API answers a download with an occasional HTTP 500.)
for ($attempt = 1; $attempt -le 3; $attempt++) {
	& gh release download --repo opensec-git/Pi-Bolt --dir $good --clobber --pattern SHA256SUMS --pattern SHA256SUMS.sig --pattern "$name.zip"
	if ($LASTEXITCODE -eq 0) { break }
	if ($attempt -eq 3) { exit 1 }
	Start-Sleep -Seconds 10
}
$nosig = Join-Path $work 'nosig'
Copy-Item -LiteralPath $good -Destination $nosig -Recurse
Remove-Item -LiteralPath (Join-Path $nosig 'SHA256SUMS.sig')
$tampered = Join-Path $work 'tampered'
Copy-Item -LiteralPath $good -Destination $tampered -Recurse
$zip = Join-Path $tampered "$name.zip"
Remove-Item -LiteralPath $zip
$x = Join-Path $work 'x'
[IO.File]::WriteAllText($x, "not Pi-Bolt`n")
Compress-Archive -LiteralPath $x -DestinationPath $zip
$sum = (Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash.ToLowerInvariant()
$sums = Join-Path $tampered 'SHA256SUMS'
$lines = @(Get-Content -LiteralPath $sums | Where-Object { $_ -notmatch " [ *]?$([regex]::Escape("$name.zip"))$" }) + "$sum  $name.zip"
[IO.File]::WriteAllText($sums, (($lines -join "`n") + "`n"))

# (install.ps1 takes a mirror's release by its version: PIBOLT_DOWNLOAD_BASE needs PIBOLT_VERSION.)
$version = (Get-Content -LiteralPath (Join-Path $good 'SHA256SUMS') -TotalCount 1) -replace '^# pi-bolt ', ''

$listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0)
$listener.Start(); $port = $listener.LocalEndpoint.Port; $listener.Stop()
# (py -3 where the launcher is installed, as the other Windows scripts run it; python otherwise.)
$python = if (Get-Command py -ErrorAction SilentlyContinue) { @('py', '-3') } else { @('python') }
$arguments = @($python | Select-Object -Skip 1) + '-m', 'http.server', $port, '--bind', '127.0.0.1', '--directory', "`"$work`""
$server = Start-Process -FilePath $python[0] -ArgumentList $arguments -WindowStyle Hidden -PassThru
for ($i = 0; $i -lt 50; $i++) {
	try { $null = Invoke-WebRequest -UseBasicParsing "http://127.0.0.1:$port/" -TimeoutSec 2; break } catch { Start-Sleep -Milliseconds 200 }
}

$inst = Join-Path $work 'inst'
$exe = Join-Path $inst "$name\pi-bolt.exe"
# Runs install.ps1 against $work\<case> into $inst, in a PowerShell of its own, with $vars besides; returns what it printed.
function Invoke-Installer([string]$case, [hashtable]$vars = @{}, [switch]$Again) {
	if (-not $Again) { Remove-Item -LiteralPath $inst -Recurse -Force -ErrorAction SilentlyContinue }
	$set = @{
		PIBOLT_DOWNLOAD_BASE = "http://127.0.0.1:$port/$case"; PIBOLT_INSTALL = $inst; PIBOLT_EXTENSIONS = 'no'; PIBOLT_NO_START = '1'
		PIBOLT_YES = '1'; PIBOLT_NO_PATH = '1'; PIBOLT_VERSION = "bolt-v$version"; PIBOLT_CHANNEL = $null
	}
	foreach ($k in $vars.Keys) { $set[$k] = $vars[$k] }
	$saved = @{}
	foreach ($k in $set.Keys) { $saved[$k] = [Environment]::GetEnvironmentVariable($k); [Environment]::SetEnvironmentVariable($k, $set[$k]) }
	try {
		(& powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $root 'install.ps1') 2>&1 | Out-String)
	} finally {
		foreach ($k in $saved.Keys) { [Environment]::SetEnvironmentVariable($k, $saved[$k]) }
	}
}
function Test-Installed { Test-Path -LiteralPath $exe }

try {
	$out = Invoke-Installer good
	if ((Test-Installed) -and $out -match 'signature verified') { Write-Pass 'the release installs, signature verified' }
	else { Write-Fail 'the release installs, signature verified' $out }

	$out = Invoke-Installer nosig
	if (-not (Test-Installed) -and $out -match 'the release has no signature') { Write-Pass 'no signature: not installed' }
	else { Write-Fail 'no signature: not installed' $out }

	# (An opt-in left in the environment: it is not one for this download.)
	$out = Invoke-Installer nosig @{ PIBOLT_ALLOW_UNSIGNED = '1' }
	if (-not (Test-Installed) -and $out -match 'the release has no signature') { Write-Pass 'no signature, PIBOLT_ALLOW_UNSIGNED=1: not installed' }
	else { Write-Fail 'no signature, PIBOLT_ALLOW_UNSIGNED=1: not installed' $out }
	$hash = (Get-FileHash -Algorithm SHA256 -LiteralPath (Join-Path $nosig 'SHA256SUMS')).Hash.ToLowerInvariant()
	$out = Invoke-Installer nosig @{ PIBOLT_ALLOW_UNSIGNED = $hash }
	if ((Test-Installed) -and $out -match 'WARNING:') { Write-Pass 'no signature, PIBOLT_ALLOW_UNSIGNED=<its SHA-256>: installed, with a warning' }
	else { Write-Fail 'no signature, PIBOLT_ALLOW_UNSIGNED=<its SHA-256>: installed, with a warning' $out }
	$out = Invoke-Installer tampered @{ PIBOLT_ALLOW_UNSIGNED = $hash }
	if (-not (Test-Installed) -and $out -match 'signature does not verify') { Write-Pass 'a signature that does not verify stops it, PIBOLT_ALLOW_UNSIGNED or not' }
	else { Write-Fail 'a signature that does not verify stops it, PIBOLT_ALLOW_UNSIGNED or not' $out }

	$out = Invoke-Installer tampered
	if (-not (Test-Installed) -and $out -match 'signature does not verify') { Write-Pass 'replaced archive and checksum: not installed' }
	else { Write-Fail 'replaced archive and checksum: not installed' $out }

	$previous = Join-Path $inst "$name.previous"
	$out = Invoke-Installer good
	if (-not (Test-Path -LiteralPath $previous)) { Write-Pass 'a first install keeps no previous build' }
	else { Write-Fail 'a first install keeps no previous build' $out }
	Add-Content -LiteralPath (Join-Path $inst "$name\pi-bolt.txt") -Value 'an older build'
	$out = Invoke-Installer good -Again
	if ((Test-Installed) -and (Select-String -LiteralPath (Join-Path $previous 'pi-bolt.txt') -Pattern 'an older build' -Quiet -ErrorAction SilentlyContinue) -and
		-not (Select-String -LiteralPath (Join-Path $inst "$name\pi-bolt.txt") -Pattern 'an older build' -Quiet) -and
		(Test-Path -LiteralPath (Join-Path $previous 'pi-bolt.exe'))) { Write-Pass 'an update keeps the build it replaces as .previous' }
	else { Write-Fail 'an update keeps the build it replaces as .previous' $out }
	$out = Invoke-Installer good -Again
	if (Select-String -LiteralPath (Join-Path $previous 'pi-bolt.txt') -Pattern 'an older build' -Quiet -ErrorAction SilentlyContinue) {
		Write-Pass 'the same build installed again leaves the previous one'
	} else { Write-Fail 'the same build installed again leaves the previous one' $out }

	# (pi-bolt.exe is replaced last: the files before it have to go back. Open for reading, it can be copied but not renamed.)
	$dir = Join-Path $inst $name
	$out = Invoke-Installer good
	Add-Content -LiteralPath (Join-Path $dir 'pi-bolt.txt') -Value 'an older build'
	$lock = [IO.File]::Open($exe, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
	try { $out = Invoke-Installer good -Again } finally { $lock.Dispose() }
	$left = @(Get-ChildItem -LiteralPath $dir -Recurse -File | Where-Object { $_.Name -like '*.pibolt-new' -or $_.Name -like '*.pibolt-old' })
	if ($out -match 'could not put' -and (Test-Installed) -and $left.Count -eq 0 -and
		(Select-String -LiteralPath (Join-Path $dir 'pi-bolt.txt') -Pattern 'an older build' -Quiet)) { Write-Pass 'a file that cannot be replaced: the build that was there stays whole' }
	else { Write-Fail 'a file that cannot be replaced: the build that was there stays whole' "$out`n$($left.FullName -join "`n")" }
	# (Open for nobody else, it cannot be copied either. pi-bolt.txt still says 'an older build'.)
	$lock = [IO.File]::Open($exe, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::None)
	try { $out = Invoke-Installer good -Again } finally { $lock.Dispose() }
	if ($out -match 'was not kept' -and -not (Test-Path -LiteralPath $previous)) { Write-Pass 'part of a copy is not kept as .previous' }
	else { Write-Fail 'part of a copy is not kept as .previous' $out }
	$out = Invoke-Installer good

	$channel = Join-Path $inst 'channel'
	$out = Invoke-Installer good @{ PIBOLT_CHANNEL = 'beta' } -Again
	if ((Test-Path -LiteralPath $channel) -and (Get-Content -LiteralPath $channel -Raw).Trim() -eq 'beta') { Write-Pass 'PIBOLT_CHANNEL=beta is kept for updates' }
	else { Write-Fail 'PIBOLT_CHANNEL=beta is kept for updates' $out }
	$out = Invoke-Installer good @{ PIBOLT_CHANNEL = 'stable' } -Again
	if (-not (Test-Path -LiteralPath $channel)) { Write-Pass 'PIBOLT_CHANNEL=stable takes it away' } else { Write-Fail 'PIBOLT_CHANNEL=stable takes it away' $out }
	$out = Invoke-Installer good @{ PIBOLT_CHANNEL = 'nightly' } -Again
	if ($out -match 'PIBOLT_CHANNEL must be stable or beta') { Write-Pass 'another channel is refused' } else { Write-Fail 'another channel is refused' $out }

	# (Uninstall: the remote control task that runs this installation's executable is uninstalled with it, by that executable; one
	# that runs another Pi-Bolt is left alone, this installation's folder on its PATH or not. The installer's function, with a program
	# in place of pi-bolt.exe that notes what it was asked: this machine's own task is not touched.)
	$svc = Join-Path $work 'svc'
	$svcInstall = Join-Path $svc 'inst'
	$svcExe = Join-Path $svcInstall "$name\pi-bolt.exe"
	$svcCalls = Join-Path $svcInstall "$name\calls.txt"
	$svcTask = Join-Path $svc 'agent\remote-control\service-task.cmd'
	New-Item -ItemType Directory -Force -Path (Split-Path $svcExe), (Split-Path $svcTask) | Out-Null
	$svcTest = Join-Path $svc 'test.ps1'
	[IO.File]::WriteAllText($svcTest, @'
param([string]$Installer, [string]$Folder, [string]$Exe)
if (-not (Test-Path -LiteralPath $Exe)) {
	Add-Type -OutputAssembly $Exe -OutputType ConsoleApplication -TypeDefinition @"
public static class Program {
	public static void Main(string[] args) {
		System.IO.File.AppendAllText(System.IO.Path.Combine(System.AppDomain.CurrentDomain.BaseDirectory, "calls.txt"), string.Join(" ", args));
	}
}
"@
}
$env:PIBOLT_INSTALLER_NO_MAIN = '1'
. $Installer
Remove-PiBoltService $Folder
'@)
	foreach ($case in @{ Runs = $svcExe; Asked = 'service uninstall'; What = "this installation's remote control task is uninstalled" },
		@{ Runs = 'C:\elsewhere\pi-bolt-win32-x64\pi-bolt.exe'; Asked = ''; What = "another Pi-Bolt's remote control task is left alone" }) {
		Remove-Item -LiteralPath $svcCalls -Force -ErrorAction SilentlyContinue
		$lines = '@echo off', "set `"PATH=$svcInstall\$name;C:\Windows`"", "`"$($case.Runs)`" `"service`" `"run`"", 'exit /b %ERRORLEVEL%', ''
		[IO.File]::WriteAllText($svcTask, ($lines -join "`r`n"))
		$agent = $env:PI_CODING_AGENT_DIR
		$env:PI_CODING_AGENT_DIR = Join-Path $svc 'agent'
		try { $out = (& powershell -NoProfile -ExecutionPolicy Bypass -File $svcTest (Join-Path $root 'install.ps1') $svcInstall $svcExe 2>&1 | Out-String) }
		finally { $env:PI_CODING_AGENT_DIR = $agent }
		$asked = if (Test-Path -LiteralPath $svcCalls) { [IO.File]::ReadAllText($svcCalls) } else { '' }
		if ((Test-Path -LiteralPath $svcExe) -and $asked -eq $case.Asked) { Write-Pass "uninstall: $($case.What)" }
		else { Write-Fail "uninstall: $($case.What)" "asked: $asked`n$out" }
	}

	# (The installer's functions, with a PATH and answers of the test's own: this machine's PATH is not touched. Each line printed
	# is a check that failed.)
	$own = Join-Path $work 'own.ps1'
	[IO.File]::WriteAllText($own, @'
param([string]$Installer, [string]$Folder)
$ErrorActionPreference = 'Stop'
$env:PIBOLT_INSTALLER_NO_MAIN = '1'
$env:PIBOLT_NO_PATH = $null
. $Installer
Initialize-PiBoltStyle
function Get-PiBoltUserPath { $script:userPath }
function Set-PiBoltUserPath([string]$value) { $script:userPath = $value }
function Test-PiBoltCanAsk { $script:ask }
function Read-PiBoltAnswer([string]$prompt) { $script:answer }
function Read-PiBoltKey { $script:key }
function Assert-Same([string]$what, $got, $expected) { if ("$got" -cne "$expected") { "WRONG $what`: got $got, expected $expected" } }

$x64 = Join-Path $Folder 'pi-bolt-win32-x64'
$jit = Join-Path $Folder 'pi-bolt-win32-x64-jit'
New-Item -ItemType Directory -Force -Path $x64, $jit | Out-Null
$script:ask = $true
$script:userPath = "C:\a;$x64"; $script:answer = 'n'
Add-PiBoltToPath $jit $false | Out-Null
Assert-Same 'PATH after no' $script:userPath "C:\a;$x64"
$script:answer = 'y'
Add-PiBoltToPath $jit $false | Out-Null
Assert-Same 'PATH after yes' $script:userPath "C:\a;$jit"
$script:ask = $false; $script:userPath = "C:\a;$x64"
Add-PiBoltToPath $jit $true | Out-Null
Assert-Same 'PATH after an update that does not ask' $script:userPath "C:\a;$x64"
$script:userPath = "C:\a;$x64;$jit"
Add-PiBoltToPath $jit $true | Out-Null
Assert-Same 'PATH that had both' $script:userPath "C:\a;$jit"

Remove-Item -LiteralPath $x64 -Recurse -Force
Set-Content -LiteralPath (Join-Path $jit 'pi-bolt.exe') -Value 'x'
$state = @{ Dir = $x64; Install = $Folder; Shown = '9.9.9'; Platform = 'win32'; Variant = 'x64' }
$script:ask = $true; $script:key = 'u'
Assert-Same 'the action with only the JIT build installed' (Select-PiBoltAction $state 6>$null | Select-Object -Last 1) 'uninstall'

New-Item -ItemType Directory -Force -Path "$jit.previous", (Join-Path $Folder '.compile-Ab12Cd\kit'), (Join-Path $Folder 'cache\other-tool'), (Join-Path $Folder 'mine') | Out-Null
$ours = @{ 'compile.json' = '{ "version": "1.0.0", "extensions": [] }'; 'compile.log' = '# pi-bolt compile: all of what the compiler printed'; 'channel' = 'beta'
	'auto-update.json' = '{}'; 'auto-update.log' = ''; 'cache\SHA256SUMS' = 'x'; 'cache\0123456789abcdef-pi-bolt-kit-win32-x64.zip' = 'x' }
foreach ($name in $ours.Keys) { [IO.File]::WriteAllText((Join-Path $Folder $name), $ours[$name]) }
$script:userPath = "C:\a;$jit"
Remove-PiBoltInstallation $Folder | Out-Null
Assert-Same 'what is left of a shared folder' ((Get-ChildItem -LiteralPath $Folder -Recurse -Force | ForEach-Object { $_.FullName.Substring($Folder.Length + 1) } | Sort-Object) -join ' ') 'cache cache\other-tool mine'
Assert-Same 'PATH after uninstalling' $script:userPath 'C:\a'

# Files of the same names that are not Pi-Bolt's stay.
$theirs = @{ 'compile.json' = '{ "target": "es2022" }'; 'compile.log' = 'gcc: done'; 'channel' = 'BBC' }
foreach ($name in $theirs.Keys) { [IO.File]::WriteAllText((Join-Path $Folder $name), $theirs[$name]) }
Remove-PiBoltInstallation $Folder | Out-Null
Assert-Same "another program's files" ((Get-ChildItem -LiteralPath $Folder -File | ForEach-Object Name | Sort-Object) -join ' ') 'channel compile.json compile.log'

# A folder with nothing else goes.
$alone = Join-Path $Folder 'alone'
New-Item -ItemType Directory -Force -Path (Join-Path $alone 'pi-bolt-win32-x64'), (Join-Path $alone 'cache') | Out-Null
Remove-PiBoltInstallation $alone | Out-Null
Assert-Same 'a folder of Pi-Bolt only is there' (Test-Path -LiteralPath $alone) 'False'
'done'
'@)
	$out = (& powershell -NoProfile -ExecutionPolicy Bypass -File $own (Join-Path $root 'install.ps1') (Join-Path $work 'own') 2>&1 | Out-String)
	if ($out -match '(?m)^done\s*$' -and $out -notmatch '(?m)^WRONG ') { Write-Pass "uninstall removes Pi-Bolt's own files only, and PATH changes after the question" }
	else { Write-Fail "uninstall removes Pi-Bolt's own files only, and PATH changes after the question" $out }
} finally {
	if ($server -and -not $server.HasExited) { Stop-Process -Id $server.Id -Force -ErrorAction SilentlyContinue }
	Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue
}
exit $script:status
