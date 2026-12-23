// For tests/termux/run.sh: where Pi-Bolt put what it maps from its own file (its prebuilt heap and code, above its ELF segments, at
// 2 MB), started with only the 512 GB of addresses a process has on Android (android-addresses.c).
import { readFileSync } from "node:fs";

export default function () {
	let fromFile = 0;
	let highest = 0n;
	for (const line of readFileSync("/proc/self/maps", "utf8").split("\n")) {
		const [range, , , , , path] = line.trim().split(/\s+/);
		if (!range) continue;
		const [start, end] = range.split("-").map((hex) => BigInt(`0x${hex}`));
		if (path !== process.execPath || start < 0x100000000n) continue;
		fromFile++;
		if (end > highest) highest = end;
	}
	console.log(`address-space: from-file=${fromFile} highest=0x${highest.toString(16)}`);
	process.exit(0);
}
