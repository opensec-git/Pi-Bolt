// Tests of scripts/lib/elf_interp_room.py, on a file with only the parts of an ELF executable it reads.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("./lib/elf_interp_room.py", import.meta.url));
const LOADER = "/lib64/ld-linux-x86-64.so.2";
const [PT_LOAD, PT_INTERP] = [1, 3];

/** Two loaded segments with 0x800 free bytes between them in the file, and the loader's path in the first. */
function executable() {
	const data = Buffer.alloc(0x2000);
	data.write("\x7fELF\x02\x01", "latin1");
	data.writeBigUInt64LE(64n, 32); // e_phoff
	data.writeUInt16LE(56, 54); // e_phentsize
	data.writeUInt16LE(3, 56); // e_phnum
	const header = (index, type, flags, offset, address, size) => {
		const at = 64 + index * 56;
		data.writeUInt32LE(type, at);
		data.writeUInt32LE(flags, at + 4);
		for (const [field, value] of [offset, address, address, size, size, 1].entries()) {
			data.writeBigUInt64LE(BigInt(value), at + 8 + field * 8);
		}
	};
	header(0, PT_INTERP, 4, 0x200, 0x200200, LOADER.length + 1);
	header(1, PT_LOAD, 4, 0, 0x200000, 0x800);
	header(2, PT_LOAD, 5, 0x1000, 0x240000, 0x1000);
	data.write(LOADER, 0x200, "latin1");
	data.fill(0xcc, 0x1000);
	return data;
}

function run(t, ...args) {
	const dir = mkdtempSync(join(tmpdir(), "pibolt-elf-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const file = join(dir, "pi");
	writeFileSync(file, executable());
	const { status, stderr } = spawnSync("python3", [script, file, ...args], { encoding: "utf8" });
	const data = readFileSync(file);
	const offset = Number(data.readBigUInt64LE(64 + 8));
	const size = Number(data.readBigUInt64LE(64 + 32));
	return { status, stderr, data, loader: data.toString("latin1", offset, offset + size).replace(/\0+$/, "") };
}

const options = { skip: process.platform === "win32" };

test("writes a longer loader path without moving anything", options, (t) => {
	const loader = `/nix/store/${"a".repeat(32)}-glibc-2.42-51/lib/ld-linux-x86-64.so.2`;
	const { status, stderr, data, loader: written } = run(t, loader);
	assert.equal(status, 0, stderr);
	assert.equal(written, loader);
	const before = executable();
	assert.equal(data.length, before.length);
	assert.ok(data.subarray(0x1000).equals(before.subarray(0x1000)));
	assert.ok(data.subarray(0x200, 0x800).equals(before.subarray(0x200, 0x800)));
});

test("makes room for one without a loader given", options, (t) => {
	assert.equal(run(t).loader, `/lib64${"/".repeat(201)}ld-linux-x86-64.so.2`);
});

test("refuses a loader path that does not fit, and changes nothing", options, (t) => {
	const { status, stderr, data } = run(t, `/${"a".repeat(300)}`);
	assert.equal(status, 1);
	assert.match(stderr, /no room for the loader path/);
	assert.ok(data.equals(executable()));
});
