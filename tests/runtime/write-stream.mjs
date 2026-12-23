// fs.WriteStream: writes queued while one is in flight go out together, in order and at the right place in the file.
// Prints "together" when a stream with the file system's own functions writes them so, and whether each file holds what was written.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "write-stream-"));
const lines = Array.from({ length: 5000 }, (_, i) => `line ${i}\n`);
const written = (stream) =>
	new Promise((resolve, reject) => {
		stream.on("error", reject).on("finish", resolve);
		for (const line of lines) stream.write(line);
		stream.end();
	});
try {
	let calls = 0;
	const counted = {
		...fs,
		write: (...args) => (calls++, fs.write(...args)),
		// Writes a part of what it is given, at first: the rest is to follow it.
		writev: (fd, buffers, position, callback) => {
			const all = Buffer.concat(buffers);
			fs.write(fd, all, 0, calls++ < 4 ? Math.ceil(all.length / 2) : all.length, position, (error, size) =>
				callback(error, size, buffers),
			);
		},
	};
	const results = [];
	for (const [name, options] of [
		["start", { start: 3, flags: "r+" }],
		["append", { flags: "a" }],
		["parts", { fs: counted }],
		["parts at start", { fs: counted, start: 3, flags: "r+" }],
	]) {
		const file = path.join(dir, "out");
		fs.writeFileSync(file, name === "parts" ? "" : "abc");
		calls = 0;
		await written(fs.createWriteStream(file, options));
		const expected = (name === "parts" ? "" : "abc") + lines.join("");
		results.push(fs.readFileSync(file, "utf8") === expected ? "same" : `${name} differs`);
	}
	const own = fs.createWriteStream(path.join(dir, "out"), { start: 3, flags: "r+" });
	const together = typeof own._writev === "function";
	await new Promise((resolve) => own.end(resolve));
	console.log(together ? "together" : "one by one", ...results);
} finally {
	fs.rmSync(dir, { recursive: true, force: true });
}
