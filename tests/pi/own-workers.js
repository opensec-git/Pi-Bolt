// An extension that starts two of Pi's own workers by the paths Pi starts them by (config.ts, core/tools/search-pool.ts): that
// of codemode's scripts and that of the file search. A build that has them under other paths runs no scripts.
function start(path) {
	return new Promise((resolve, reject) => {
		const worker = new Worker(path);
		// (Without the data Pi gives it, the search worker starts and then fails: it is there.)
		worker.onerror = (event) =>
			/could not find|cannot find/i.test(event.message) ? reject(new Error(event.message)) : resolve();
		worker.onmessage = () => {
			worker.terminate();
			resolve();
		};
		worker.addEventListener("close", () => resolve());
	});
}

export default function () {
	const paths = ["./src/extensions/codemode/worker.ts", "./src/core/tools/search-worker.ts"];
	return Promise.all(paths.map(start)).then(
		() => {
			console.log(`own-workers: ${paths.length} started`);
			process.exit(0);
		},
		(error) => {
			console.log(`own-workers failed: ${error.message}`);
			process.exit(0);
		},
	);
}
