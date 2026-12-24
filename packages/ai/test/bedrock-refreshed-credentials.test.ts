import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { stream as streamBedrock } from "../src/compat.ts";
import { getBuiltinModel } from "../src/providers/all.ts";
import type { Context } from "../src/types.ts";

const context: Context = { messages: [{ role: "user", content: "hello", timestamp: Date.now() }] };

// Upstream #11221: the AWS SDK keeps the shared credentials file it read first for the life of the process.
describe("bedrock shared credentials file", () => {
	const dir = mkdtempSync(join(tmpdir(), "pi-bedrock-credentials-"));

	afterEach(() => {
		vi.unstubAllEnvs();
		rmSync(dir, { recursive: true, force: true });
	});

	it("uses the keys the file holds at the time of the request", async () => {
		const usedKeys: Array<string | undefined> = [];
		const server = createServer((req, res) => {
			usedKeys.push(/Credential=([^/]+)/.exec(req.headers.authorization ?? "")?.[1]);
			req.resume();
			res.writeHead(400, { "content-type": "application/json" }).end('{"message":"no"}');
		});
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
		const credentialsFile = join(dir, "credentials");
		const writeKeys = (id: string) =>
			writeFileSync(credentialsFile, `[default]\naws_access_key_id = ${id}\naws_secret_access_key = example\n`);
		writeFileSync(join(dir, "config"), "");
		for (const name of [
			"AWS_ACCESS_KEY_ID",
			"AWS_SECRET_ACCESS_KEY",
			"AWS_SESSION_TOKEN",
			"AWS_PROFILE",
			"AWS_BEARER_TOKEN_BEDROCK",
			"AWS_BEDROCK_SKIP_AUTH",
			"HTTP_PROXY",
			"HTTPS_PROXY",
			"ALL_PROXY",
			"http_proxy",
			"https_proxy",
			"all_proxy",
		]) {
			vi.stubEnv(name, undefined);
		}
		vi.stubEnv("AWS_SHARED_CREDENTIALS_FILE", credentialsFile);
		vi.stubEnv("AWS_CONFIG_FILE", join(dir, "config"));
		vi.stubEnv("AWS_EC2_METADATA_DISABLED", "true");
		vi.stubEnv("AWS_BEDROCK_FORCE_HTTP1", "1");
		const model = {
			...getBuiltinModel("amazon-bedrock", "us.anthropic.claude-opus-4-8"),
			baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
		};

		try {
			for (const id of ["OLDKEY", "NEWKEY"]) {
				writeKeys(id);
				const reply = await streamBedrock(model, context, { region: "us-east-1", maxRetries: 0 }).result();
				expect(reply.stopReason).toBe("error");
			}
		} finally {
			server.close();
			server.closeAllConnections();
		}

		expect(usedKeys).toEqual(["OLDKEY", "NEWKEY"]);
	});
});
