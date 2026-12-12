const m = { exports: {} }; process.dlopen(m, process.env.PM_ADDON); const mark = m.exports.mark;
const text = (n) => "lorem ipsum dolor sit amet, ".repeat(Math.ceil(n / 28)).slice(0, n);
function conversation(prompts) {
  const msgs = [];
  for (let p = 0; p < prompts; p++) {
    msgs.push({ role: "user", content: [{ type: "text", text: "Read the four fixture files" }], timestamp: Date.now() });
    for (let t = 0; t < 4; t++) {
      msgs.push({ role: "assistant", content: [{ type: "toolCall", id: `call_${p}_${t}`, name: "read", arguments: { path: `f${t}.txt` } }], api: "openai-completions", provider: "fake", model: "fake-model", usage: { input: 1000, output: 20, cacheRead: 0, cacheWrite: 0, totalTokens: 1020, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: "toolUse", timestamp: Date.now() });
      msgs.push({ role: "toolResult", toolCallId: `call_${p}_${t}`, toolName: "read", content: [{ type: "text", text: text(14000) }], isError: false, timestamp: Date.now() });
    }
    msgs.push({ role: "assistant", content: [{ type: "text", text: "Done: read all four files." }], api: "openai-completions", provider: "fake", model: "fake-model", usage: { input: 1000, output: 20, cacheRead: 0, cacheWrite: 0, totalTokens: 1020, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: "stop", timestamp: Date.now() });
  }
  return msgs;
}
for (const prompts of [5, 25, 75]) {
  const c = conversation(prompts);
  const bytes = JSON.stringify(c).length;
  structuredClone(c);
  mark(3, "s"); for (let i = 0; i < 3; i++) structuredClone(c); mark(3, `clone x3 prompts=${prompts} msgs=${c.length} jsonMB=${(bytes / 1e6).toFixed(1)}`);
}
