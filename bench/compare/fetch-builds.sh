#!/usr/bin/env bash
# The released builds the comparison runs, each as its release ships it: the platform's archive from the GitHub release (a
# draft's too: gh with a token that may read it), checked against that release's SHA256SUMS (and its signature where the
# release is published), unpacked, and started as its installer starts it; and the opensec-pi-subagents its extensions.txt
# pins, the registry's tarball (by URL: npm pack refuses packages younger than the repository's min-release-age), checked
# against the pinned integrity.
#
# Usage: fetch-builds.sh --plat PLAT --work DIR --results DIR [--download-only | --offline] TAG [TAG ...]
#   TAG              bolt-vX.Y.Z (up to 1.5.0) or pi-bolt-vX.Y.Z (from 1.5.1); the version is the tag without either prefix
#   --download-only  download and check, do not unpack (to carry the files to another machine)
#   --offline        use the files already in WORK/dl and WORK/ext (checked again), download nothing
# Writes WORK/builds and WORK/exts (VERSION=PATH per line, in the order of the tags) and RESULTS/builds.txt.
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
REPO=${REPO:-opensec-git/Pi-Bolt}
PLAT=""; WORK=""; RESULTS=""; MODE=full; TAGS=()
while [ $# -gt 0 ]; do
	case "$1" in
	--plat) PLAT=$2; shift ;;
	--work) WORK=$2; shift ;;
	--results) RESULTS=$2; shift ;;
	--download-only) MODE=download ;;
	--offline) MODE=offline ;;
	-*) echo "unknown option $1" >&2; exit 2 ;;
	*) TAGS+=("$1") ;;
	esac
	shift
done
[ -n "$PLAT" ] && [ -n "$WORK" ] && [ -n "$RESULTS" ] && [ ${#TAGS[@]} -gt 0 ] || { sed -n '9,13p' "$0" >&2; exit 2; }
mkdir -p "$WORK/ext" "$RESULTS"
WORK=$(cd "$WORK" && pwd); RESULTS=$(cd "$RESULTS" && pwd)

die() { echo "fetch-builds: $*" >&2; exit 1; }
sha256_check() { if command -v sha256sum >/dev/null; then sha256sum -c -; else shasum -a 256 -c -; fi; }
sha512_b64() { openssl dgst -sha512 -binary "$1" | openssl base64 -A; }
version_of() { local v=${1#pi-}; echo "${v#bolt-v}"; }
# pi-start where that release's install.sh starts it: Linux x86-64 from 1.4.0, Linux ARM64 from 1.5.0 (not in Termux).
starts_with_pi_start() {
	local v=$1 major minor
	IFS=. read -r major minor _ <<<"$v"
	case "$PLAT" in
	linux-x64) [ $((major * 1000 + minor)) -ge 1004 ] ;;
	linux-arm64) [ $((major * 1000 + minor)) -ge 1005 ] ;;
	*) return 1 ;;
	esac
}

if [ "$MODE" != download ]; then : >"$WORK/builds"; : >"$WORK/exts"; : >"$RESULTS/builds.txt"; fi
for tag in "${TAGS[@]}"; do
	v=$(version_of "$tag"); d=$WORK/dl/$v
	archive=pi-bolt-$PLAT.tar.xz
	if [ "$MODE" != offline ]; then
		gh release download "$tag" -R "$REPO" -D "$d" --clobber --pattern "$archive" --pattern "pi-bolt-$PLAT.tar.gz" \
			--pattern SHA256SUMS --pattern 'SHA256SUMS.sig' --pattern extensions.txt || die "$tag: download failed"
	fi
	for f in "$archive" SHA256SUMS extensions.txt; do [ -f "$d/$f" ] || die "$tag: no $f in $d"; done
	[ "$(head -n 1 "$d/SHA256SUMS")" = "# pi-bolt $v" ] || die "$tag: SHA256SUMS is not $v's: $(head -n 1 "$d/SHA256SUMS")"
	if [ -f "$d/SHA256SUMS.sig" ]; then
		openssl pkeyutl -verify -pubin -inkey "$ROOT/keys/release.pub" -rawin -in "$d/SHA256SUMS" -sigfile "$d/SHA256SUMS.sig" \
			>/dev/null || die "$tag: the signature of SHA256SUMS does not verify"
		signed="signature verified"
	else
		signed="draft, not signed yet"
	fi
	(cd "$d" && grep -E " pi-bolt-$PLAT\.tar\.(xz|gz)\$" SHA256SUMS | sha256_check >/dev/null) || die "$tag: the archives' sums do not match"
	(cd "$d" && grep -E " extensions\.txt\$" SHA256SUMS | sha256_check >/dev/null) || die "$tag: extensions.txt's sum does not match"
	sum=$(awk -v n="$archive" '$2 == n { print $1 }' "$d/SHA256SUMS")

	ext=$(awk '$1 == "opensec-pi-subagents" { print $2 }' "$d/extensions.txt")
	want=$(awk '$1 == "opensec-pi-subagents" { print $3 }' "$d/extensions.txt")
	[ -n "$ext" ] && [ -n "$want" ] || die "$tag: extensions.txt pins no opensec-pi-subagents"
	tgz=$WORK/ext/opensec-pi-subagents-$ext.tgz
	if [ "$MODE" != offline ] && [ ! -f "$tgz" ]; then
		curl -fsSL --retry 3 -o "$tgz.part" "https://registry.npmjs.org/opensec-pi-subagents/-/opensec-pi-subagents-$ext.tgz" \
			|| die "$tag: download of opensec-pi-subagents $ext failed"
		mv "$tgz.part" "$tgz"
	fi
	[ -f "$tgz" ] || die "$tag: no $tgz"
	have="sha512-$(sha512_b64 "$tgz")"
	[ "$have" = "$want" ] || die "$tag: opensec-pi-subagents $ext is not the pinned tarball ($have)"
	if [ "$MODE" = download ]; then
		echo "$v: $tag $archive ($signed, sum checked: $sum), opensec-pi-subagents $ext (integrity checked)"
		continue
	fi

	out=$WORK/out/$v
	rm -rf "$out" "$WORK/ext/$ext" && mkdir -p "$out" "$WORK/ext/$ext"
	tar -C "$out" --strip-components=1 -xJf "$d/$archive" || die "$tag: unpacking failed"
	tar -C "$WORK/ext/$ext" -xzf "$tgz" || die "$tag: unpacking opensec-pi-subagents failed"
	start=$out/pi
	if [ -x "$out/pi-start" ] && starts_with_pi_start "$v"; then start=$out/pi-start; fi
	about=$("$start" --version </dev/null 2>&1 | head -n 1) || true
	case "$about" in *"Pi-Bolt $v"*) ;; *) die "$tag: $start --version says \"$about\", not Pi-Bolt $v" ;; esac
	echo "$v=$start" >>"$WORK/builds"
	echo "$v=$WORK/ext/$ext/package" >>"$WORK/exts"
	echo "$v: $tag $archive ($signed, sha256 $sum), started as ${start#"$WORK"/}, opensec-pi-subagents $ext; $about" | tee -a "$RESULTS/builds.txt"
done
