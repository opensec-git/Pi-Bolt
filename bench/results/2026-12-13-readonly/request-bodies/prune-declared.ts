// Prunes the first tool result of the conversation: a new object in its place; everything else as handed.
export default function (pi) {
	pi.registerCapabilities({ messagesReadOnly: true });
	pi.on("context", (event) => {
		const first = event.messages.findIndex((m) => m.role === "toolResult");
		return {
			messages: event.messages.map((m, i) => (i === first ? { ...m, content: [{ type: "text", text: "(pruned)" }] } : m)),
		};
	});
	pi.on("message_end", (event) => void event.message.role);
	pi.on("turn_end", (event) => void event.toolResults.length);
}
