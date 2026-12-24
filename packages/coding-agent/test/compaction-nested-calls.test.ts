import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import type { ToolResultMessage } from "@earendil-works/pi-ai/compat";
import { describe, expect, it } from "vitest";
import {
	computeFileLists,
	createFileOps,
	extractFileOpsFromMessage,
	extractFileOpsFromMessages,
	MAX_FILE_LIST_ENTRIES,
} from "../src/core/compaction/utils.ts";

describe("compaction file operations", () => {
	it("include files touched by nested calls recorded on tool results", () => {
		const result: ToolResultMessage = {
			role: "toolResult",
			toolCallId: "codemode-1",
			toolName: "codemode",
			content: [],
			isError: false,
			timestamp: 0,
			nestedCalls: {
				calls: [
					{ id: "codemode-1/1", name: "read", arguments: { path: "a.ts" }, status: "ok" },
					{ id: "codemode-1/2", name: "edit", arguments: { path: "b.ts", edits: [] }, status: "ok" },
					{ id: "codemode-1/3", name: "write", argumentsBytes: 40000, status: "ok" },
				],
				complete: false,
			},
		};
		const fileOps = createFileOps();
		extractFileOpsFromMessage(result, fileOps);
		expect(computeFileLists(fileOps)).toEqual({
			readFiles: ["a.ts"],
			modifiedFiles: ["b.ts"],
			omittedReadFiles: 0,
			omittedModifiedFiles: 0,
		});
	});

	it("leave out calls that failed", () => {
		const result = (
			toolCallId: string,
			isError: boolean,
			nestedCalls?: ToolResultMessage["nestedCalls"],
		): ToolResultMessage => ({
			role: "toolResult",
			toolCallId,
			toolName: "edit",
			content: [],
			isError,
			timestamp: 0,
			nestedCalls,
		});
		const fileOps = createFileOps();
		extractFileOpsFromMessages(
			[
				fauxAssistantMessage([
					fauxToolCall("edit", { path: "absent.ts" }, { id: "1" }),
					fauxToolCall("write", { path: "written.ts" }, { id: "2" }),
				]),
				result("1", true),
				result("2", false),
				// The ID of the call that failed, used again.
				fauxAssistantMessage([fauxToolCall("edit", { path: "edited.ts" }, { id: "1" })]),
				result("1", false, {
					calls: [
						{ id: "1/1", name: "write", arguments: { path: "nested-failed.ts" }, status: "error" },
						{ id: "1/2", name: "write", arguments: { path: "nested.ts" }, status: "ok" },
					],
					complete: true,
				}),
			],
			fileOps,
		);
		expect(computeFileLists(fileOps).modifiedFiles.sort()).toEqual(["edited.ts", "nested.ts", "written.ts"]);
	});

	it("omits the modified file touched longest ago, whether edited or written", () => {
		const fileOps = createFileOps();
		const touch = (name: "edit" | "write", path: string) =>
			extractFileOpsFromMessage(fauxAssistantMessage([fauxToolCall(name, { path })]), fileOps);
		// As carried over from an earlier summary, whose lists have no order.
		fileOps.edited.add("carried.ts");
		touch("edit", "0.ts");
		for (let i = 1; i < MAX_FILE_LIST_ENTRIES; i++) touch("write", `${i}.ts`);
		expect(computeFileLists(fileOps).modifiedFiles).toHaveLength(MAX_FILE_LIST_ENTRIES);
		expect(computeFileLists(fileOps).modifiedFiles).not.toContain("carried.ts");

		touch("write", "last.ts");
		expect(computeFileLists(fileOps).modifiedFiles).not.toContain("0.ts");
		expect(computeFileLists(fileOps).modifiedFiles).toEqual(expect.arrayContaining(["1.ts", "last.ts"]));
		expect(computeFileLists(fileOps).omittedModifiedFiles).toBe(2);
	});
});
