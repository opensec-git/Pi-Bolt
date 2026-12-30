#!/usr/bin/env bash
# Points the Nix flake at a release: writes nix/release.json, which gives nix/package.nix the version, the tag, and each
# archive's name and hash, from the release's SHA256SUMS.
#
# Usage: scripts/update-nix.sh X.Y.Z
# Environment: PIBOLT_DOWNLOAD_BASE (a mirror of the release files)
# The checksums must carry the release key's signature (keys/release.pub), checked with OpenSSL 3 or else with Bun.
source "$(dirname "$0")/lib/common.sh"

case "${1:-}" in -h | --help) sed -n '2,7p' "$0"; exit 0 ;; esac
VERSION="${1:-}"
[ $# -eq 1 ] && [[ $VERSION =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "usage: scripts/update-nix.sh X.Y.Z"
need curl
need python3
TAG="$(release_tag "$VERSION")"
BASE="${PIBOLT_DOWNLOAD_BASE:-https://github.com/opensec-git/Pi-Bolt/releases/download/$TAG}"

TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
curl -fsSL -o "$TMP/SHA256SUMS" "$BASE/SHA256SUMS" || die "no checksums at $BASE/SHA256SUMS"
curl -fsSL -o "$TMP/SHA256SUMS.sig" "$BASE/SHA256SUMS.sig" || die "no signature at $BASE/SHA256SUMS.sig"
verify_signature "$TMP/SHA256SUMS" "$TMP/SHA256SUMS.sig" "$PIBOLT_ROOT/keys/release.pub"
# (Another release's checksums, signed all the same, are not this one's.)
[ "$(head -n 1 "$TMP/SHA256SUMS")" = "# pi-bolt $VERSION" ] || die "the checksums at $BASE are not those of $VERSION"

python3 - "$TMP/SHA256SUMS" "$VERSION" "$TAG" >"$TMP/release.json" <<'EOF' || die "nix/release.json stays as it was"
import base64, json, sys

sums, version, tag = sys.argv[1:]
BUILDS = {
    "aarch64-darwin": {"default": "darwin-arm64", "jit": "darwin-arm64-jit"},
    "aarch64-linux": {"default": "linux-arm64", "jit": "linux-arm64-jit"},
    "x86_64-linux": {"default": "linux-x64", "baseline": "linux-x64-baseline", "jit": "linux-x64-jit"},
}
listed = {name: digest for digest, name in (line.split() for line in open(sums) if line[0] != "#")}


def archive(build):
    name = f"pi-bolt-{build}.tar.xz"
    if name not in listed:
        sys.exit(f"the release's SHA256SUMS does not list {name}")
    return {"name": name, "hash": "sha256-" + base64.b64encode(bytes.fromhex(listed[name])).decode()}


archives = {system: {variant: archive(build) for variant, build in builds.items()} for system, builds in BUILDS.items()}
print(json.dumps({"version": version, "tag": tag, "archives": archives}, indent="\t"))
EOF
cp "$TMP/release.json" "$PIBOLT_ROOT/nix/release.json"
log "nix/release.json: Pi-Bolt $VERSION"
