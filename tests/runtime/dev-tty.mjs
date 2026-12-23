// Reads one key of the terminal that is its standard input (dev-tty.py types it).
process.stdin.on("data", (data) => {
	console.log("key", String(data));
	process.exit(0);
});
process.stdin.on("error", (error) => {
	console.log("error", error.message);
	process.exit(1);
});
process.stdin.setRawMode(true);
console.log("ready");
