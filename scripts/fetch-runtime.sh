#!/usr/bin/env bash
# Downloads the released Pi-Bolt runtime (instead of building it with build-runtime.sh) to $PIBOLT_WORK/runtime/bun.
#
# Usage: scripts/fetch-runtime.sh [--version TAG]     (a release tag, pi-bolt-vX.Y.Z or bolt-vX.Y.Z; default: the latest release)
# Environment: PIBOLT_DOWNLOAD_BASE (a mirror of the release files)
# The checksums must carry the release key's signature (keys/release.pub), checked with OpenSSL 3 or else with Bun.
source "$(dirname "$0")/lib/common.sh"

TAG=latest
while [ $# -gt 0 ]; do
	case "$1" in
	--version) TAG="$2"; [ -n "$(tag_version "$TAG")" ] || die "not a release tag: $TAG"; shift ;;
	-h | --help) sed -n '2,5p' "$0"; exit 0 ;;
	*) die "unknown option $1" ;;
	esac
	shift
done
need curl
REPO="https://github.com/opensec-git/Pi-Bolt"
if [ "$TAG" = latest ]; then BASE="$REPO/releases/latest/download"; else BASE="$REPO/releases/download/$TAG"; fi
BASE="${PIBOLT_DOWNLOAD_BASE:-$BASE}"
NAME=pi-bolt-runtime-$PIBOLT_RELEASE_PLATFORM.tar.gz

TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
log "downloading $BASE/$NAME"
curl -fL --progress-bar -o "$TMP/$NAME" "$BASE/$NAME"
curl -fsSL -o "$TMP/SHA256SUMS" "$BASE/SHA256SUMS"
curl -fsSL -o "$TMP/SHA256SUMS.sig" "$BASE/SHA256SUMS.sig" || die "no signature at $BASE/SHA256SUMS.sig: the runtime is not used"
verify_signature "$TMP/SHA256SUMS" "$TMP/SHA256SUMS.sig" "$PIBOLT_ROOT/keys/release.pub"
# The checksums' first line says which release they are, as the installers check: another release's, signed all the same,
# would otherwise give its runtime (another engine) as the one asked for.
if [ "$TAG" != latest ] && [ "$(head -n 1 "$TMP/SHA256SUMS")" != "# pi-bolt $(tag_version "$TAG")" ]; then
	die "the checksums at $BASE are not those of $TAG (they begin \"$(head -n 1 "$TMP/SHA256SUMS")\")"
fi
check_sum "$TMP" "$NAME" || die "checksum mismatch for $NAME"
tar -C "$TMP" -xzf "$TMP/$NAME"
mkdir -p "$PIBOLT_WORK/runtime"
install -m 755 "$TMP/pi-bolt-runtime-$PIBOLT_RELEASE_PLATFORM/bun" "$PIBOLT_WORK/runtime/bun"
# Which engine it is, as the release's signed checksums give it (scripts/build-pi.sh records it, for `pi-bolt doctor`): the musl
# runtime's archive has its own stamp (scripts/runtime-stamp.sh musl), checked with the archive.
if [ -n "$PIBOLT_LIBC" ]; then
	cp "$TMP/pi-bolt-runtime-$PIBOLT_RELEASE_PLATFORM/RUNTIME_STAMP" "$PIBOLT_WORK/runtime/RUNTIME_STAMP" 2>/dev/null || rm -f "$PIBOLT_WORK/runtime/RUNTIME_STAMP"
elif curl -fsSL -o "$TMP/RUNTIME_STAMP" "$BASE/RUNTIME_STAMP" 2>/dev/null && check_sum "$TMP" RUNTIME_STAMP; then
	cp "$TMP/RUNTIME_STAMP" "$PIBOLT_WORK/runtime/RUNTIME_STAMP"
else
	rm -f "$PIBOLT_WORK/runtime/RUNTIME_STAMP"
fi
log "runtime: $PIBOLT_WORK/runtime/bun (Bun $("$PIBOLT_WORK/runtime/bun" --version))"
