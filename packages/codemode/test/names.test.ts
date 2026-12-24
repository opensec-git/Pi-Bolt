import { expect, test } from "vitest";
import { toCodemodeIdentifier } from "../src/names.ts";

test("each character that an identifier cannot have is one underscore, also outside the BMP", () => {
	expect(toCodemodeIdentifier("mcp__docs__search")).toBe("mcp__docs__search");
	expect(toCodemodeIdentifier("my-tool")).toBe("my_tool");
	expect(toCodemodeIdentifier("2nd tool2")).toBe("_nd_tool2");
	expect(toCodemodeIdentifier("a\u{1f600}b")).toBe("a_b");
	expect(toCodemodeIdentifier("")).toBe("_");
});
