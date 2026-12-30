// Tests of scripts/update-nix.sh, in a copy of the repository's layout with a release key of the test's own.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { generateKeyPairSync, sign } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const scripts = fileURLToPath(new URL(".", import.meta.url));
const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const builds = [
	"darwin-arm64",
	"darwin-arm64-jit",
	"linux-arm64",
	"linux-arm64-jit",
	"linux-x64",
	"linux-x64-baseline",
	"linux-x64-jit",
];
const digest = (index) => String(index + 1).repeat(64);
const sumsOf = (version, names = builds) =>
	`# pi-bolt ${version}\n${names.map((name, index) => `${digest(index)}  pi-bolt-${name}.tar.xz\n`).join("")}`;

/** Runs update-nix.sh for `version` against a release with these checksums; `signed` is the text its signature is of. */
function update(t, version, sums, signed = sums) {
	const root = mkdtempSync(join(tmpdir(), "pibolt-nix-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	for (const dir of ["scripts/lib", "keys", "nix", "release"]) mkdirSync(join(root, dir), { recursive: true });
	for (const file of ["update-nix.sh", "lib/common.sh"]) cpSync(join(scripts, file), join(root, "scripts", file));
	writeFileSync(join(root, "keys/release.pub"), publicKey.export({ type: "spki", format: "pem" }));
	writeFileSync(join(root, "nix/release.json"), "before\n");
	writeFileSync(join(root, "release/SHA256SUMS"), sums);
	writeFileSync(join(root, "release/SHA256SUMS.sig"), sign(null, Buffer.from(signed), privateKey));
	const run = spawnSync("bash", [join(root, "scripts/update-nix.sh"), version], {
		encoding: "utf8",
		env: { ...process.env, PIBOLT_DOWNLOAD_BASE: pathToFileURL(join(root, "release")).href },
	});
	return { ...run, written: readFileSync(join(root, "nix/release.json"), "utf8") };
}

const options = { skip: process.platform === "win32" };

test("writes the version, the tag and each archive's hash", options, (t) => {
	const run = update(t, "1.7.4", sumsOf("1.7.4"));
	assert.equal(run.status, 0, run.stderr);
	const release = JSON.parse(run.written);
	assert.equal(release.version, "1.7.4");
	assert.equal(release.tag, "pi-bolt-v1.7.4");
	assert.deepEqual(Object.keys(release.archives), ["aarch64-darwin", "aarch64-linux", "x86_64-linux"]);
	assert.deepEqual(release.archives["x86_64-linux"].jit, {
		name: "pi-bolt-linux-x64-jit.tar.xz",
		hash: `sha256-${Buffer.from(digest(6), "hex").toString("base64")}`,
	});
});

test("leaves nix/release.json as it was when the release is not as asked", options, (t) => {
	for (const [run, message] of [
		[update(t, "1.7.4", sumsOf("1.7.4"), sumsOf("1.7.5")), /signature of .* does not verify/],
		[update(t, "1.7.4", sumsOf("1.7.3")), /are not those of 1\.7\.4/],
		[update(t, "1.7.4", sumsOf("1.7.4", builds.slice(0, -1))), /does not list pi-bolt-linux-x64-jit\.tar\.xz/],
		[update(t, "pi-bolt-v1.7.4", sumsOf("1.7.4")), /usage/],
	]) {
		assert.notEqual(run.status, 0);
		assert.match(run.stderr, message);
		assert.equal(run.written, "before\n");
	}
});
