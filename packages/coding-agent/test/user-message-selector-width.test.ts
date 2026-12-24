import { visibleWidth } from "@earendil-works/pi-tui";
import { beforeAll, expect, test } from "vitest";
import { UserMessageSelectorComponent } from "../src/modes/interactive/components/user-message-selector.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";

beforeAll(() => initTheme("dark"));

// The regular screen refuses a line wider than the terminal.
test.each([0, 2, 300])("the list of %i messages fits a narrow terminal", (count) => {
	const messages = Array.from({ length: count }, (_, i) => ({ id: `${i}`, text: "漢字 a longer\nmessage" }));
	const selector = new UserMessageSelectorComponent(
		messages,
		() => {},
		() => {},
	);
	for (const width of [6, 8, 12, 16, 20, 40]) {
		for (const line of selector.render(width)) expect(visibleWidth(line)).toBeLessThanOrEqual(width);
	}
});
