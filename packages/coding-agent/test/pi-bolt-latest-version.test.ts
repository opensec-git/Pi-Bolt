import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ENV_AGENT_DIR } from "../src/config.ts";
import { handlePackageCommand } from "../src/package-manager-cli.ts";
import type * as PiBolt from "../src/pi-bolt.ts";
import {
	getLatestPiRelease,
	newestPiBoltVersionInFeed,
	piBoltVersionOfReleaseUrl,
} from "../src/utils/version-check.ts";
import { allowNetwork } from "./test-network-env.ts";

// A Pi-Bolt build (scripts/build-pi.sh defines PIBOLT_BUILD); the tests run as Pi otherwise. (vi.mock runs before the imports.)
vi.mock("../src/pi-bolt.ts", async (importOriginal) => ({
	...(await importOriginal<typeof PiBolt>()),
	PIBOLT: { version: "1.0.2", variant: "x64", jit: false },
}));

const LATEST = "https://github.com/opensec-git/Pi-Bolt/releases/latest";
const FEED = "https://github.com/opensec-git/Pi-Bolt/releases.atom";
const API_LATEST = "https://api.github.com/repos/opensec-git/Pi-Bolt/releases/latest";
const API_RELEASES = "https://api.github.com/repos/opensec-git/Pi-Bolt/releases?per_page=30";

/** What api.github.com answers an address that has used up its 60 requests an hour. */
function rateLimited(): Response {
	return Response.json(
		{ message: "API rate limit exceeded for 203.0.113.7." },
		{ status: 403, headers: { "x-ratelimit-limit": "60", "x-ratelimit-remaining": "0" } },
	);
}

function redirectTo(location: string): Response {
	return new Response(null, { status: 302, headers: { location } });
}

const feed = (tags: string[]): string =>
	`<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <link type="text/html" rel="alternate" href="https://github.com/opensec-git/Pi-Bolt/releases"/>
${tags
	.map(
		(tag) => `  <entry>
    <id>tag:github.com,2008:Repository/1402211512/${tag}</id>
    <link rel="alternate" type="text/html" href="https://github.com/opensec-git/Pi-Bolt/releases/tag/${tag}"/>
    <content type="html">&lt;a href=&quot;https://github.com/opensec-git/Pi-Bolt/releases/tag/bolt-v9.9.9&quot;&gt;&lt;/a&gt;</content>
  </entry>`,
	)
	.join("\n")}
</feed>`;

/** fetch, answered by address; anything else is a test error. */
function serve(routes: Record<string, () => Response>) {
	const fetchMock = vi.fn(async (input: string | URL | Request, _init?: RequestInit) => {
		const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
		const route = routes[url];
		if (!route) throw new Error(`unexpected request: ${url}`);
		return route();
	});
	vi.stubGlobal("fetch", fetchMock);
	return fetchMock;
}

const requested = (fetchMock: ReturnType<typeof serve>): string[] =>
	fetchMock.mock.calls.map((call) => String(call[0]));

const realExecPath = process.execPath;
let dir: string;

beforeEach(() => {
	allowNetwork();
	dir = mkdtempSync(join(tmpdir(), "pibolt-latest-"));
	vi.stubEnv("PIBOLT_CHANNEL", "");
	vi.stubEnv("PIBOLT_NPM", "");
	vi.stubEnv("SCOOP", "");
	vi.stubEnv("SCOOP_GLOBAL", "");
	vi.stubEnv("MISE_DATA_DIR", "");
	vi.stubEnv(ENV_AGENT_DIR, join(dir, "agent"));
	// An installation of the installer's (~/.pi-bolt/pi-bolt-<platform>-x64), with no channel file: stable.
	const variantDir = join(dir, ".pi-bolt", `pi-bolt-${process.platform}-x64`);
	mkdirSync(variantDir, { recursive: true });
	const exe = join(variantDir, process.platform === "win32" ? "pi-bolt.exe" : "pi");
	writeFileSync(exe, "");
	Object.defineProperty(process, "execPath", { value: exe, configurable: true });
});

afterEach(() => {
	Object.defineProperty(process, "execPath", { value: realExecPath, configurable: true });
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
	process.exitCode = undefined;
	rmSync(dir, { recursive: true, force: true });
});

describe("release tags", () => {
	it("are bolt-vX.Y.Z up to 1.5.0 and pi-bolt-vX.Y.Z from 1.5.1", async () => {
		const { piBoltReleaseTag, piBoltVersionOfTag } = await vi.importActual<typeof PiBolt>("../src/pi-bolt.ts");
		expect(piBoltReleaseTag("0.9.9")).toBe("bolt-v0.9.9");
		expect(piBoltReleaseTag("1.4.9")).toBe("bolt-v1.4.9");
		expect(piBoltReleaseTag("1.5.0")).toBe("bolt-v1.5.0");
		expect(piBoltReleaseTag("1.5.1")).toBe("pi-bolt-v1.5.1");
		expect(piBoltReleaseTag("1.5.10")).toBe("pi-bolt-v1.5.10");
		expect(piBoltReleaseTag("1.10.0")).toBe("pi-bolt-v1.10.0");
		expect(piBoltReleaseTag("2.0.0")).toBe("pi-bolt-v2.0.0");
		expect(piBoltVersionOfTag("bolt-v1.5.0")).toBe("1.5.0");
		expect(piBoltVersionOfTag("pi-bolt-v1.5.1")).toBe("1.5.1");
		expect(piBoltVersionOfTag("xpi-bolt-v1.5.1")).toBeUndefined();
		expect(piBoltVersionOfTag("v1.5.1")).toBeUndefined();
	});
});

describe("the latest Pi-Bolt release", () => {
	it("is read from a release page's address", () => {
		expect(piBoltVersionOfReleaseUrl("https://github.com/opensec-git/Pi-Bolt/releases/tag/pi-bolt-v1.5.1")).toBe(
			"1.5.1",
		);
		expect(piBoltVersionOfReleaseUrl("https://github.com/opensec-git/Pi-Bolt/releases/tag/bolt-v1.0.3")).toBe(
			"1.0.3",
		);
		expect(piBoltVersionOfReleaseUrl("/opensec-git/Pi-Bolt/releases/tag/bolt-v1.0.3")).toBe("1.0.3");
		expect(piBoltVersionOfReleaseUrl("https://github.com/opensec-git/Pi-Bolt/releases")).toBeUndefined();
		expect(piBoltVersionOfReleaseUrl("https://github.com/opensec-git/Pi-Bolt/releases/tag/v1.4.0")).toBeUndefined();
		expect(piBoltVersionOfReleaseUrl("https://github.com/login?return_to=x")).toBeUndefined();
		expect(piBoltVersionOfReleaseUrl(null)).toBeUndefined();
	});

	it("is found where releases/latest redirects, without GitHub's API", async () => {
		// #149: the API had answered 403 (its limit for an address without a token), and the update stopped there.
		const fetchMock = serve({
			[LATEST]: () => redirectTo("https://github.com/opensec-git/Pi-Bolt/releases/tag/bolt-v1.0.3"),
			[API_LATEST]: rateLimited,
		});
		await expect(getLatestPiRelease("1.0.2", { retry: true })).resolves.toEqual({ version: "1.0.3" });
		expect(requested(fetchMock)).toEqual([LATEST]);
		expect(fetchMock.mock.calls[0][1]).toMatchObject({ redirect: "manual" });
	});

	it("is asked of the API when the redirect does not say", async () => {
		const fetchMock = serve({
			[LATEST]: () => new Response("Not Found", { status: 404 }),
			[API_LATEST]: () => Response.json({ tag_name: "bolt-v1.0.3" }),
		});
		await expect(getLatestPiRelease("1.0.2")).resolves.toEqual({ version: "1.0.3" });
		expect(requested(fetchMock)).toEqual([LATEST, API_LATEST]);
	});

	it("says what each source answered when none says", async () => {
		serve({ [LATEST]: () => new Response("", { status: 503 }), [API_LATEST]: rateLimited });
		await expect(getLatestPiRelease("1.0.2")).rejects.toThrow(
			`${LATEST}: HTTP 503; ${API_LATEST}: HTTP 403 (rate limit exceeded)`,
		);
	});

	it("on the beta channel, is the newest release the feed lists when the API is limited", async () => {
		vi.stubEnv("PIBOLT_CHANNEL", "beta");
		// (A link in a release's notes, escaped in the feed, is not a release.)
		expect(newestPiBoltVersionInFeed(feed(["bolt-v1.0.2", "v1.4.0", "bolt-v1.0.10", "bolt-v1.0.9"]))).toBe("1.0.10");
		expect(newestPiBoltVersionInFeed(feed(["pi-bolt-v1.5.1", "bolt-v1.5.0", "bolt-v1.4.9"]))).toBe("1.5.1");
		const fetchMock = serve({
			[API_RELEASES]: rateLimited,
			[FEED]: () => new Response(feed(["bolt-v1.0.3", "bolt-v1.0.2"])),
		});
		await expect(getLatestPiRelease("1.0.2")).resolves.toEqual({ version: "1.0.3" });
		expect(requested(fetchMock)).toEqual([API_RELEASES, FEED]);
	});

	it("pi-bolt update works while GitHub's API is limited", async () => {
		// #149: "Error: Could not determine latest pi-bolt version." on 1.0.2, with the latest release 1.0.2.
		serve({
			[LATEST]: () => redirectTo("https://github.com/opensec-git/Pi-Bolt/releases/tag/bolt-v1.0.2"),
			[API_LATEST]: rateLimited,
		});
		const log = vi.spyOn(console, "log").mockImplementation(() => {});
		const error = vi.spyOn(console, "error").mockImplementation(() => {});
		expect(await handlePackageCommand(["update", "--self"])).toBe(true);
		expect(error.mock.calls.flat().join("\n")).toBe("");
		expect(log.mock.calls.flat().join("\n")).toContain("Pi-Bolt is already up to date (v1.0.2)");
		expect(process.exitCode).toBeUndefined();
	});

	it("pi-bolt update says why, and how to update without it, when the release cannot be found", async () => {
		serve({ [LATEST]: () => new Response("", { status: 503 }), [API_LATEST]: rateLimited });
		vi.spyOn(console, "log").mockImplementation(() => {});
		const error = vi.spyOn(console, "error").mockImplementation(() => {});
		expect(await handlePackageCommand(["update", "--self"])).toBe(true);
		const output = error.mock.calls.flat().join("\n");
		expect(output).toMatch(/Could not determine latest \S+ version: /);
		expect(output).toContain("HTTP 403 (rate limit exceeded)");
		expect(output).toContain("You can update without it: ");
		expect(output).toMatch(/install\.(sh|ps1)/);
		expect(process.exitCode).toBe(1);
	});
});

// #303: an npm install updates from the npm registry, so it asks the registry first; and each source has its own time limit,
// so a slow GitHub does not use up the time of the next source.
describe("the latest Pi-Bolt release for an npm install (#303)", () => {
	const realFetch = globalThis.fetch;
	let registry: Server;
	let registryUrl: string;
	let registryRequests: string[];
	let answer: (request: IncomingMessage, response: ServerResponse) => void;

	beforeEach(async () => {
		vi.stubEnv("PIBOLT_NPM", "1");
		registryRequests = [];
		answer = (_request, response) => {
			response.writeHead(404);
			response.end();
		};
		registry = createServer((request, response) => {
			registryRequests.push(request.url ?? "");
			answer(request, response);
		});
		await new Promise<void>((done) => registry.listen(0, "127.0.0.1", done));
		registryUrl = `http://127.0.0.1:${(registry.address() as AddressInfo).port}`;
		vi.stubEnv("PIBOLT_NPM_REGISTRY", `${registryUrl}/`);
	});

	afterEach(async () => {
		registry.closeAllConnections();
		await new Promise((done) => registry.close(done));
	});

	/** GitHub, answered by `routes`; the fake registry on 127.0.0.1 through the network. */
	function github(routes: Record<string, (init?: RequestInit) => Response | Promise<Response>>) {
		const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
			const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
			if (url.startsWith(registryUrl)) return realFetch(input, init);
			const route = routes[url];
			if (!route) throw new Error(`unexpected request: ${url}`);
			return route(init);
		});
		vi.stubGlobal("fetch", fetchMock);
		return fetchMock;
	}

	const json = (data: unknown) => (_request: IncomingMessage, response: ServerResponse) => {
		response.writeHead(200, { "content-type": "application/json" });
		response.end(JSON.stringify(data));
	};

	it("is the version of the registry's latest dist-tag, and GitHub is not asked", async () => {
		answer = json({ name: "pi-bolt", version: "1.0.3" });
		const fetchMock = github({});
		await expect(getLatestPiRelease("1.0.2", { retry: true })).resolves.toEqual({ version: "1.0.3" });
		expect(registryRequests).toEqual(["/pi-bolt/latest"]);
		expect(requested(fetchMock)).toEqual([`${registryUrl}/pi-bolt/latest`]);
	});

	it("on the beta channel, is the newer of the registry's latest and beta dist-tags", async () => {
		vi.stubEnv("PIBOLT_CHANNEL", "beta");
		answer = json({ latest: "1.0.3", beta: "1.0.4" });
		github({});
		await expect(getLatestPiRelease("1.0.2")).resolves.toEqual({ version: "1.0.4" });
		answer = json({ latest: "1.0.5", beta: "1.0.4" });
		await expect(getLatestPiRelease("1.0.2")).resolves.toEqual({ version: "1.0.5" });
		expect(registryRequests).toEqual(["/-/package/pi-bolt/dist-tags", "/-/package/pi-bolt/dist-tags"]);
	});

	it("is asked of GitHub when the registry does not say", async () => {
		answer = (_request, response) => {
			response.writeHead(500);
			response.end();
		};
		const fetchMock = github({
			[LATEST]: () => redirectTo("https://github.com/opensec-git/Pi-Bolt/releases/tag/bolt-v1.0.3"),
		});
		await expect(getLatestPiRelease("1.0.2")).resolves.toEqual({ version: "1.0.3" });
		expect(requested(fetchMock)).toEqual([`${registryUrl}/pi-bolt/latest`, LATEST]);
	});

	it("a registry that does not answer in time leaves the next source its own time", async () => {
		// (Answers after the time limit: the old shared limit was used up here, and GitHub failed without a request.)
		answer = (_request, response) => setTimeout(json({ version: "1.0.9" }).bind(null, _request, response), 1000);
		const fetchMock = github({
			[LATEST]: () => redirectTo("https://github.com/opensec-git/Pi-Bolt/releases/tag/bolt-v1.0.3"),
		});
		await expect(getLatestPiRelease("1.0.2", { timeoutMs: 200 })).resolves.toEqual({ version: "1.0.3" });
		expect(requested(fetchMock)).toEqual([`${registryUrl}/pi-bolt/latest`, LATEST]);
	});

	it("pi-bolt update says which version is out and the npm command, without asking GitHub", async () => {
		answer = json({ version: "1.0.3" });
		github({});
		const log = vi.spyOn(console, "log").mockImplementation(() => {});
		vi.spyOn(console, "error").mockImplementation(() => {});
		expect(await handlePackageCommand(["update", "--self"])).toBe(true);
		const output = log.mock.calls.flat().join("\n");
		expect(output).toContain("Pi-Bolt 1.0.3 is out");
		expect(output).toContain("npm install -g --allow-scripts=pi-bolt pi-bolt@latest");
	});

	it("pi-bolt update says an npm install is up to date from the registry alone", async () => {
		answer = json({ version: "1.0.2" });
		github({});
		const log = vi.spyOn(console, "log").mockImplementation(() => {});
		expect(await handlePackageCommand(["update", "--self"])).toBe(true);
		expect(log.mock.calls.flat().join("\n")).toContain("Pi-Bolt is already up to date (v1.0.2)");
		expect(process.exitCode).toBeUndefined();
	});
});

describe("each GitHub source has its own time limit (#303)", () => {
	it("a releases/latest that is slow does not use up the API's time", async () => {
		const hang = (init?: RequestInit) =>
			new Promise<Response>((_, reject) =>
				init?.signal?.addEventListener("abort", () => reject(init.signal?.reason ?? new Error("aborted"))),
			);
		const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
			const url = String(input);
			if (url === LATEST) return hang(init);
			if (url === API_LATEST) return Response.json({ tag_name: "bolt-v1.0.3" });
			throw new Error(`unexpected request: ${url}`);
		});
		vi.stubGlobal("fetch", fetchMock);
		await expect(getLatestPiRelease("1.0.2", { timeoutMs: 100, retry: true })).resolves.toEqual({ version: "1.0.3" });
		expect(requested(fetchMock)).toEqual([LATEST, API_LATEST]);
	});

	it("the reasons end with one period", async () => {
		vi.stubGlobal("fetch", async () => {
			throw new DOMException("The operation timed out.", "TimeoutError");
		});
		vi.spyOn(console, "log").mockImplementation(() => {});
		const error = vi.spyOn(console, "error").mockImplementation(() => {});
		await handlePackageCommand(["update", "--self"]);
		const output = error.mock.calls.flat().join("\n");
		expect(output).toContain("The operation timed out.; ");
		expect(output).not.toContain("..");
	});
});
