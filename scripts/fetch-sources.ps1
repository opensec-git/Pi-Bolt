# Clones oven-sh/WebKit and oven-sh/bun at the commits in sources.json and applies Pi-Bolt's patches on top: Windows'
# scripts/fetch-sources.sh. Sources go to $env:PIBOLT_WORK (default .work\) as webkit\ and bun\.
#
# WebKit is fetched without file contents and checked out sparsely (Source, Tools, WebKitLibraries, JSTests, icu, scripts,
# resources and the top-level files): its LayoutTests alone are hundreds of thousands of files, which Windows and its virus
# scanner take a long time to write.
# Usage: scripts\fetch-sources.ps1
$ErrorActionPreference = 'Stop'
$Root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$Work = if ($env:PIBOLT_WORK) { $env:PIBOLT_WORK } else { Join-Path $Root '.work' }
$sources = Get-Content (Join-Path $Root 'sources.json') -Raw | ConvertFrom-Json
function Log($message) { Write-Host "==> $message" -ForegroundColor Cyan }
if (-not (Get-Command git -ErrorAction SilentlyContinue)) { throw "'git' is required" }

function Fetch($name, [string[]]$sparse) {
	$s = $sources.$name
	$dir = Join-Path $Work $name
	if (Test-Path (Join-Path $dir '.git')) {
		# Kept only as the pinned commit with the current patch applied: after an engine change, or a run that stopped halfway,
		# it would be built as it is.
		$index = Join-Path $dir '.git\pibolt-check.index'
		$env:GIT_INDEX_FILE = $index
		$patchPath = Join-Path $Root $s.patches
		$hasPatch = (Test-Path -LiteralPath $patchPath) -and ((Get-Item -LiteralPath $patchPath).Length -gt 0)
		try {
			$tree = ''
			git -C $dir read-tree $s.commit
			if ($LASTEXITCODE -eq 0 -and $hasPatch) { git -C $dir apply --cached $patchPath }
			if ($LASTEXITCODE -eq 0) { $tree = git -C $dir write-tree }
		} finally {
			Remove-Item Env:GIT_INDEX_FILE
			Remove-Item -LiteralPath $index -Force -ErrorAction SilentlyContinue
		}
		if (-not $tree -or $tree -ne (git -C $dir rev-parse 'HEAD^{tree}')) {
			throw "${name}: $dir is not $($s.commit.Substring(0, 12)) with $(Split-Path -Leaf $s.patches) applied: delete it and run this again"
		}
		Log "${name}: already at $dir"
		return
	}
	Log "${name}: cloning $($s.repository) @ $($s.commit.Substring(0, 12))"
	New-Item -ItemType Directory -Force $Work | Out-Null
	git init -q $dir
	git -C $dir config core.longpaths true
	git -C $dir config core.autocrlf false
	git -C $dir remote add origin $s.repository
	$filter = @()
	if ($sparse) {
		git -C $dir config extensions.partialClone origin
		git -C $dir config remote.origin.promisor true
		git -C $dir config remote.origin.partialclonefilter blob:none
		git -C $dir sparse-checkout set --cone @sparse
		$filter = @('--filter=blob:none')
	}
	# A commit by its hash where the server allows it; otherwise the branch it is on.
	git -C $dir fetch -q --depth 1 @filter origin $s.commit
	if ($LASTEXITCODE -ne 0) {
		if (-not $s.branch) { throw "${name}: cannot fetch $($s.commit)" }
		git -C $dir fetch -q @filter origin $s.branch
		if ($LASTEXITCODE -ne 0) { throw "${name}: cannot fetch $($s.branch)" }
	}
	git -C $dir checkout -q --detach $s.commit
	if ($LASTEXITCODE -ne 0) { throw "${name}: checkout failed" }
	$patchPath = Join-Path $Root $s.patches
	if ((Test-Path -LiteralPath $patchPath) -and ((Get-Item -LiteralPath $patchPath).Length -gt 0)) {
		Log "${name}: applying $(Split-Path -Leaf $s.patches)"
		git -C $dir -c user.name=pi-bolt -c user.email=pi-bolt@localhost am -q $patchPath
		if ($LASTEXITCODE -ne 0) { throw "${name}: the patch did not apply" }
	}
}

Fetch webkit @('Source', 'Tools', 'WebKitLibraries', 'JSTests', 'icu', 'scripts', 'resources')
Fetch bun
Log "sources ready in $Work"
