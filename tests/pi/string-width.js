// Tool output that truncation copies (truncateTail for bash, truncateHead for find and ls) stays one byte per character when
// its characters are all Latin-1, as it came in: JavaScriptCore keeps such a string 8-bit, and a copy made through UTF-16
// took two bytes per character for as long as the tool result lived. Text with other characters is copied as UTF-16.
import { describe } from "bun:jsc";
import { truncateHead, truncateTail } from "@earendil-works/pi-coding-agent";

const eightBit = (text) => describe(text).includes("8Bit:(1)");
const latin1 = Array.from({ length: 5000 }, (_, i) => `line ${i} café`).join("\n");
const tail = truncateTail(latin1);
const head = truncateHead(latin1);
const wide = truncateTail(`${latin1}\n─`);
const checks = {
	tail: tail.truncated && eightBit(tail.content) && latin1.endsWith(tail.content),
	head: head.truncated && eightBit(head.content) && latin1.startsWith(head.content),
	wide: wide.truncated && !eightBit(wide.content) && wide.content.endsWith("─"),
};
export default function () {
	const failed = Object.entries(checks).filter(([, ok]) => !ok).map(([name]) => name);
	console.log(failed.length === 0 ? "string-width: latin-1 copies stay 8-bit" : `string-width failed: ${failed.join(", ")}`);
	process.exit(0);
}
