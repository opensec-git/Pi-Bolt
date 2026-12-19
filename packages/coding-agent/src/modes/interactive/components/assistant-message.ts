import type { AssistantMessage } from "@earendil-works/pi-ai";
import {
	type Component,
	Container,
	LiveLineArray,
	type LiveLines,
	Markdown,
	type MarkdownTheme,
	MouseRegion,
	markLiveRender,
	markReportsChanges,
	reportRenderChange,
	Spacer,
	sanitizeTerminalText,
	Text,
	type TuiMouseEvent,
} from "@earendil-works/pi-tui";
import type { MarkdownTransformer } from "../../../core/extensions/types.ts";
import { getMarkdownTheme, theme } from "../theme/theme.ts";
import { freshCopy } from "./fresh-copy.ts";
import { createMarkdownTransform } from "./markdown-transform.ts";

const OSC133_ZONE_START = "\x1b]133;A\x07";
const OSC133_ZONE_END = "\x1b]133;B\x07";
const OSC133_ZONE_FINAL = "\x1b]133;C\x07";
const OSC133_ZONE_END_FINAL = OSC133_ZONE_END + OSC133_ZONE_FINAL;

// One function for every render: the Markdown component keeps what it rendered for as long as its style is the same.
const thinkingTextColor = (text: string): string => theme.fg("thinkingText", text);

/** Whether `text` contains one of `names` (lowercase), ignoring case. */
export function mentionsAny(text: string, names: ReadonlySet<string>): boolean {
	if (names.size === 0 || text === "") return false;
	const lower = text.toLowerCase();
	for (const name of names) {
		if (lower.includes(name)) return true;
	}
	return false;
}

/**
 * A text or thinking block's text while a reply streams in, kept as flat primitives so Bun AOT proves every field
 * and trim() allocates zero intermediate objects on every streaming frame.
 */
class BlockText {
	/** The text as it was seen last. */
	raw: string;
	/** raw.trim() as of the last trim(). */
	trimmed = "";
	/** trimmed.length > 0 as of the last trim(). */
	visible = false;
	/** Trailing whitespace after `trimmed` in `raw` as of the last trim(). */
	private pending = "";
	private hasTrimmed = false;
	private hasAdded = false;
	/** What `raw` adds to the text as of the last trim(), when `hasAdded` is true. */
	private added = "";

	constructor(raw: string) {
		this.raw = raw;
	}

	/** The block's text is now `raw`. */
	follow(raw: string): void {
		if (raw === this.raw) return;
		const before = this.raw;
		this.raw = raw;
		if (this.hasAdded && raw.length > before.length && raw.slice(0, before.length) === before) {
			const chunk = raw.slice(before.length);
			this.added = this.added.length === 0 ? chunk : this.added + chunk;
		} else {
			this.hasAdded = false;
			this.added = "";
		}
	}

	/** Updates `this.trimmed` and `this.visible` in place; returns `this.visible`. */
	trim(): boolean {
		if (this.hasTrimmed && this.hasAdded && this.added.length === 0) {
			return this.visible;
		}
		const raw = this.raw;
		if (!this.hasTrimmed || !this.hasAdded) {
			const trimmed = raw.trim();
			const visible = trimmed.length > 0;
			this.trimmed = trimmed;
			this.visible = visible;
			if (visible) {
				const trimmedEndLen = raw.trimEnd().length;
				this.pending = trimmedEndLen < raw.length ? raw.slice(trimmedEndLen) : "";
			} else {
				this.pending = "";
			}
			this.hasTrimmed = true;
			this.hasAdded = true;
			this.added = "";
			return visible;
		}
		const added = this.added;
		this.added = "";
		if (!this.visible) {
			// (White space is what trim() removes, which is what /\s/ matches.)
			const start = added.search(/\S/);
			if (start < 0) {
				this.trimmed = "";
				this.visible = false;
				this.pending = "";
				return false;
			}
			const rest = start === 0 ? added : added.slice(start);
			const trimmed = rest.trimEnd();
			this.trimmed = trimmed;
			this.visible = true;
			this.pending = trimmed.length < rest.length ? rest.slice(trimmed.length) : "";
			return true;
		}
		const visibleAdded = added.trimEnd();
		if (visibleAdded.length === 0) {
			this.pending = this.pending.length === 0 ? added : this.pending + added;
		} else {
			const pending = this.pending;
			this.trimmed = pending.length === 0 ? this.trimmed + visibleAdded : this.trimmed + (pending + visibleAdded);
			this.pending = visibleAdded.length < added.length ? added.slice(visibleAdded.length) : "";
		}
		return true;
	}
}

/** A Markdown component of an assistant message, with what it was made from (AssistantMessageComponent.markdownFor()). */
interface MarkdownBlock {
	kind: "text" | "thinking";
	text: string;
	isStreaming: boolean;
	outputPad: number;
	component: Markdown;
}

type ContentPartKind = "spacer" | "text" | "thinking" | "toolCalls" | "error";

/** Concrete monomorphic part of what buildContent() adds to the content container (planContent()). */
class ContentPart {
	readonly kind: ContentPartKind;
	readonly text: string;
	readonly runIndex: number;
	readonly hidden: boolean;
	readonly present: boolean;

	constructor(kind: ContentPartKind, text = "", runIndex = 0, hidden = false, present = false) {
		this.kind = kind;
		this.text = text;
		this.runIndex = runIndex;
		this.hidden = hidden;
		this.present = present;
	}
}

const SPACER_PART = new ContentPart("spacer");
const TOOL_CALLS_FALSE_PART = new ContentPart("toolCalls", "", 0, false, false);
const TOOL_CALLS_TRUE_PART = new ContentPart("toolCalls", "", 0, false, true);

/** The width of a row that let go of its lines (releaseLines()): no render is at it, so a render makes them again. */
const RELEASED_WIDTH = -1;
const RELEASED_LINES = new LiveLineArray();

/**
 * Component that renders a complete assistant message
 */
export class AssistantMessageComponent extends Container {
	/** The text, thinking and error rows (buildContent()); `contentContainer` for extensions. */
	private content: Container;
	private hideThinkingBlock: boolean;
	private markdownTheme: MarkdownTheme;
	private hiddenThinkingLabel: string;
	private outputPad: number;
	private markdownTransformers: readonly MarkdownTransformer[];
	private lastMessage?: AssistantMessage;
	private hasToolCalls = false;
	private isStreaming = false;
	private messageId?: string;
	private timestamp?: string;
	private contentIsStale = false;
	/** Thinking runs a click showed (false) or hid (true), by run index; made on first use (thinkingVisibilityOverrides). */
	private visibilityOverrides?: Map<number, boolean>;
	/**
	 * An extension assigned `contentContainer` or `thinkingVisibilityOverrides` (#339): compact() would mount a container of
	 * its own, and the copy that replaces a compacted message holds a copy of the Map.
	 */
	private fieldsAssigned = false;
	/** The children's lines with the prompt markers added, and the lines they were added to. */
	private markedShared?: { from: string[]; lines: string[] };
	/** renderLive()'s lines: the children's live lines with the prompt markers added, and what they were made from. */
	private markedLive?: { from: LiveLines; revision: number; length: number; lines: LiveLineArray };
	/**
	 * The Markdown components of the content, with what they were made from. A rebuild with the same text takes the
	 * component again instead of making a new one, which would parse its text again and render it from nothing: on
	 * invalidate() (theme changes), and while a reply streams, for every block but the one growing.
	 */
	private markdownBlocks: MarkdownBlock[] = [];
	/**
	 * What the content was last built for while the reply streamed in (buildContent()): the plan's key and the theme. Dropped
	 * when anything the components were made with may have changed (invalidate() and the setters).
	 */
	private built?: { key: string; theme: unknown; simpleText: boolean };
	/** The text and thinking blocks of the message, by index (BlockText). */
	private blockTexts: Array<BlockText | undefined> = [];
	/**
	 * What renderLive() and renderShared() returned last, at which width, and whether nothing that changes the lines happened
	 * since (`current`): what compact() keeps.
	 */
	private lastRendered?: { width: number; live?: LiveLines; shared?: string[]; current: boolean };
	/** The lines compact() kept, without the components they were rendered from: what a render at `width` returns. */
	private compacted?: { width: number; live: LiveLines; shared?: string[] };

	constructor(
		message?: AssistantMessage,
		hideThinkingBlock = false,
		markdownTheme: MarkdownTheme = getMarkdownTheme(),
		hiddenThinkingLabel = "Thinking...",
		outputPad = 1,
		markdownTransformers: readonly MarkdownTransformer[] = [],
		messageId?: string,
		timestamp?: string,
	) {
		super();

		this.hideThinkingBlock = hideThinkingBlock;
		this.markdownTheme = markdownTheme;
		this.hiddenThinkingLabel = hiddenThinkingLabel;
		this.outputPad = outputPad;
		this.markdownTransformers = markdownTransformers;
		this.messageId = messageId;
		this.timestamp = timestamp;

		// Container for text/thinking content
		this.content = new Container();
		this.addChild(this.content);

		if (message) {
			this.updateContent(message);
		}
	}

	/**
	 * The container of the text, thinking and error rows, as of the last updateContent(), as upstream Pi builds it there:
	 * built now if a streamed update left it for the next render, and made again if compact() let go of it. For extensions
	 * that read or restyle the rows (#339).
	 */
	get contentContainer(): Container {
		this.thaw();
		if (this.contentIsStale && this.lastMessage) this.buildContent(this.lastMessage);
		return this.content;
	}

	/**
	 * As upstream, which mounts its container once and fills whatever the field holds: the next updates fill `container`,
	 * and the message keeps drawing the container mounted at construction, with what it held last.
	 */
	set contentContainer(container: Container) {
		// (Upstream filled the mounted container at the last update: so does this, first.)
		this.thaw();
		if (this.contentIsStale && this.lastMessage) this.buildContent(this.lastMessage);
		this.fieldsAssigned = true;
		this.content = container;
		// The next build makes its components into `container`, as upstream's updateContent() does: the streaming shortcut
		// would only give new text to the components in the mounted container, and those stay there.
		this.built = undefined;
		this.markdownBlocks = [];
	}

	/**
	 * Whether a thinking run is hidden (true) or shown (false), by run index, where a click (or an extension) overrode the
	 * setting; updateContent() draws it. For extensions that open and close thinking runs (#339).
	 */
	get thinkingVisibilityOverrides(): Map<number, boolean> {
		this.visibilityOverrides ??= new Map();
		return this.visibilityOverrides;
	}

	/** As upstream: the next updates draw from `overrides`, and the setting clears it. */
	set thinkingVisibilityOverrides(overrides: Map<number, boolean>) {
		this.thaw();
		this.fieldsAssigned = true;
		this.visibilityOverrides = overrides;
	}

	override invalidate(): void {
		this.compacted = undefined;
		super.invalidate();
		this.built = undefined;
		if (this.lastMessage) {
			this.updateContent(this.lastMessage);
		}
	}

	/**
	 * Whether this message may show code highlighted in one of `languages` (lowercase names): whether its text names one
	 * of them anywhere, which every code block in that language does. Markdown transformers (extensions) may add any.
	 */
	mayHighlight(languages: ReadonlySet<string>): boolean {
		if (this.markdownTransformers.length > 0) return true;
		const content = this.lastMessage?.content ?? [];
		return content.some((block) => {
			const text = block.type === "text" ? block.text : block.type === "thinking" ? block.thinking : "";
			return mentionsAny(text, languages);
		});
	}

	setHideThinkingBlock(hide: boolean): void {
		this.built = undefined;
		this.hideThinkingBlock = hide;
		this.visibilityOverrides?.clear();
		if (this.lastMessage) {
			this.updateContent(this.lastMessage);
		}
	}

	setHiddenThinkingLabel(label: string): void {
		// (Every session invalidation and exit sets the label again for every resident message: unchanged, nothing to rebuild.)
		if (label === this.hiddenThinkingLabel) return;
		this.built = undefined;
		this.hiddenThinkingLabel = label;
		if (this.lastMessage) {
			this.updateContent(this.lastMessage);
		}
	}

	setOutputPad(padding: number): void {
		this.built = undefined;
		this.outputPad = padding;
		if (this.lastMessage) {
			this.updateContent(this.lastMessage);
		}
	}

	override renderShared(width: number): string[] {
		const compacted = this.compacted;
		if (compacted !== undefined) {
			if (compacted.width === width) {
				this.noteRendered();
				compacted.shared ??= compacted.live.lines.slice();
				return compacted.shared;
			}
			this.thaw();
		}
		if (this.contentIsStale && this.lastMessage) this.buildContent(this.lastMessage);
		const lines = super.renderShared(width);
		if (this.hasToolCalls || lines.length === 0) {
			this.noteLines(width, undefined, lines);
			return lines;
		}
		// The marked lines are kept with the lines they were made from: same lines, same array (renderShared()).
		if (lines !== this.markedShared?.from) {
			const marked = lines.slice();
			marked[0] = OSC133_ZONE_START + marked[0];
			marked[marked.length - 1] = OSC133_ZONE_END_FINAL + marked[marked.length - 1];
			this.markedShared = { from: lines, lines: marked };
		}
		this.noteLines(width, undefined, this.markedShared.lines);
		return this.markedShared.lines;
	}

	/**
	 * renderShared()'s lines as LiveLines (renderLiveLines()): the children's live lines with the prompt markers added,
	 * changed from the first line the children's lines changed from (and the line that was last before).
	 */
	renderLive(width: number): LiveLines {
		const compacted = this.compacted;
		if (compacted !== undefined) {
			if (compacted.width === width) {
				this.noteRendered();
				return compacted.live;
			}
			this.thaw();
		}
		if (this.contentIsStale && this.lastMessage) this.buildContent(this.lastMessage);
		const children = this.renderLiveChildren(width);
		const count = children.lines.length;
		if (this.hasToolCalls || count === 0) {
			this.noteLines(width, children, undefined);
			return children;
		}
		let marked = this.markedLive;
		let start = 0;
		if (marked?.from === children) {
			const changed = children.changedSince(marked.revision);
			if (changed === Number.POSITIVE_INFINITY) {
				this.noteLines(width, marked.lines, undefined);
				return marked.lines;
			}
			// (The line that was last loses its end marker, and the line now last gets it.)
			start = Math.min(changed, marked.length - 1, count - 1);
		} else {
			marked = { from: children, revision: 0, length: 0, lines: new LiveLineArray() };
			this.markedLive = marked;
		}
		start = Math.max(0, start);
		marked.lines.edit(start);
		for (let index = start; index < count; index++) {
			let line = children.lines[index]!;
			if (index === 0) line = OSC133_ZONE_START + line;
			if (index === count - 1) line = OSC133_ZONE_END_FINAL + line;
			marked.lines.lines.push(line);
		}
		marked.revision = children.revision;
		marked.length = count;
		this.noteLines(width, marked.lines, undefined);
		return marked.lines;
	}

	/** Records what a render returned (lastRendered): the lines of the same render, or of one after a change. */
	private noteLines(width: number, live: LiveLines | undefined, shared: string[] | undefined): void {
		const last = this.lastRendered;
		if (last?.current && last.width === width) {
			if (live !== undefined) last.live = live;
			if (shared !== undefined) last.shared = shared;
		} else {
			this.lastRendered = { width, live, shared, current: true };
		}
	}

	/**
	 * For a settled message (not streaming in), rendered since it last changed: keeps the lines it rendered last and lets go of
	 * the components it rendered them from (its Markdown components and what they keep), which in a long transcript are most
	 * of the memory the transcript takes. A render at the same width returns those lines, the same arrays; anything that
	 * would change them (another width, invalidate(), the setters, updateContent(), a click) makes the components again first
	 * (thaw()), from the message and the settings kept. Returns whether it compacted.
	 */
	compact(): boolean {
		const last = this.lastRendered;
		if (
			this.compacted !== undefined ||
			this.isStreaming ||
			this.contentIsStale ||
			this.fieldsAssigned ||
			this.lastMessage === undefined ||
			last?.live === undefined ||
			!last.current
		) {
			return false;
		}
		this.compacted = { width: last.width, live: last.live, shared: last.shared };
		this.lastRendered = undefined;
		this.content = new Container();
		this.clear();
		this.addChild(this.content);
		this.forgetRendered();
		this.markdownBlocks = [];
		this.blockTexts = [];
		this.markedShared = undefined;
		this.markedLive = undefined;
		this.built = undefined;
		return true;
	}

	/** Whether compact() let go of the components (for tests). */
	isCompacted(): boolean {
		return this.compacted !== undefined;
	}

	/**
	 * For a row that scrolled out of the fullscreen view: compact(), and let go of the kept lines too. Nothing draws such a
	 * row until it is scrolled back into view (or kept for the exit transcript), and then a render makes its components and
	 * lines again from the message (thaw()), as for another width. Returns whether it holds no lines now.
	 */
	releaseLines(): boolean {
		if (this.compacted === undefined && !this.compact()) return false;
		this.compacted = { width: RELEASED_WIDTH, live: RELEASED_LINES };
		return true;
	}

	/**
	 * After compact(): a copy to put in this message's place (freshCopy()), with a content container of its own and its lines
	 * in arrays of its own (the containers it is in take them as changed once, and join them again).
	 */
	compactedCopy(): AssistantMessageComponent {
		// The theme belongs to the caller. Spreading it would snapshot its live code-block shading getter.
		const copy = freshCopy(this, this.markdownTheme);
		const compacted = this.compacted;
		if (compacted !== undefined) {
			const live = new LiveLineArray();
			live.edit(0);
			for (const line of compacted.live.lines) live.lines.push(line);
			copy.compacted = { width: compacted.width, live };
		}
		copy.content = new Container();
		copy.clear();
		copy.addChild(copy.content);
		copy.forgetRendered();
		return copy;
	}

	/**
	 * Makes again the components compact() let go of; the containers this is in render it again. Through updateContent(),
	 * which extensions patch to change the rows (#339): the rows made again are what they made.
	 */
	private thaw(): void {
		if (this.compacted === undefined) return;
		this.compacted = undefined;
		if (this.lastMessage) this.updateContent(this.lastMessage, this.isStreaming);
		reportRenderChange(this);
	}

	override handleMouse(event: TuiMouseEvent): ReturnType<Container["handleMouse"]> {
		if (this.compacted !== undefined) {
			// Only a left click does anything here (on a thinking block: its MouseRegion); any other event finds no handler.
			if (event.type !== "click" || event.button !== "left") return undefined;
			this.thaw();
		}
		return super.handleMouse(event);
	}

	updateContent(message: AssistantMessage, isStreaming = this.isStreaming, deltaType?: string): boolean {
		if (
			isStreaming &&
			deltaType === "thinking_delta" &&
			!this.contentIsStale &&
			this.compacted === undefined &&
			this.built !== undefined &&
			this.lastMessage !== undefined &&
			(this.lastMessage === message ||
				(this.lastMessage.content === message.content &&
					this.lastMessage.stopReason === message.stopReason &&
					this.lastMessage.errorMessage === message.errorMessage))
		) {
			let runIndex = -1;
			let lastThinkingIdx = -1;
			let lastThinkingBlock = -1;
			for (let i = 0; i < message.content.length; i++) {
				if (message.content[i]!.type === "thinking") {
					let runHasText = false;
					let runLastIdx = -1;
					for (; i < message.content.length && message.content[i]!.type === "thinking"; i++) {
						lastThinkingBlock = i;
						if (this.blockTexts[i]?.trim()) {
							runHasText = true;
							runLastIdx = i;
						}
					}
					i--;
					if (runHasText) {
						runIndex++;
						lastThinkingIdx = runLastIdx;
					}
				}
			}
			const hidden = runIndex >= 0 && (this.visibilityOverrides?.get(runIndex) ?? this.hideThinkingBlock);
			if (hidden && lastThinkingIdx >= 0 && lastThinkingIdx === lastThinkingBlock) {
				this.lastMessage = message;
				this.followTexts(message);
				return false;
			}
		}
		this.compacted = undefined;
		if (this.lastRendered !== undefined) this.lastRendered.current = false;
		this.lastMessage = message;
		this.isStreaming = isStreaming;
		this.followTexts(message);
		reportRenderChange(this);
		// While a reply streams, every delta of it comes here, and the screen is drawn a few dozen times a second at most: the
		// components are made when it is (render()), from the latest message, not for each delta (and its text trimmed, a
		// copy of all of it so far, each time).
		if (isStreaming) {
			this.contentIsStale = true;
			return true;
		}
		this.buildContent(message);
		return true;
	}

	/**
	 * A Markdown component for `text`: the one built for it before when nothing it was made with has changed. While the
	 * message streams, one of the same kind built before is given the text instead of making a new one (it is made with the
	 * same theme, style and options): the text that grows is rendered from what that component rendered for it the time
	 * before (Markdown.renderLive()).
	 */
	private markdownFor(
		kind: MarkdownBlock["kind"],
		text: string,
		previous: MarkdownBlock[],
		create: () => Markdown,
	): Markdown {
		const matches = (block: MarkdownBlock) =>
			block.kind === kind && block.isStreaming === this.isStreaming && block.outputPad === this.outputPad;
		let index = previous.findIndex((block) => matches(block) && block.text === text);
		if (index === -1 && this.isStreaming) {
			index = previous.findIndex(matches);
			if (index !== -1) previous[index]!.component.setText(text);
		} else if (index === -1 && !this.isStreaming && this.markdownTransformers.length === 0) {
			index = previous.findIndex(
				(block) => block.kind === kind && block.isStreaming && block.outputPad === this.outputPad,
			);
			if (index !== -1) {
				const reused = previous[index]!;
				if (reused.text !== text) reused.component.setText(text);
				reused.component.markComplete();
			}
		}
		const component = index === -1 ? create() : previous.splice(index, 1)[0]!.component;
		this.markdownBlocks.push({ kind, text, isStreaming: this.isStreaming, outputPad: this.outputPad, component });
		return component;
	}

	/** The texts of the text and thinking blocks of `message` (BlockText.follow(): for each delta, while a reply streams in). */
	private followTexts(message: AssistantMessage): void {
		const content = message.content;
		const blockTexts = this.blockTexts;
		if (blockTexts.length !== content.length) blockTexts.length = content.length;
		for (let i = 0; i < content.length; i++) {
			const block = content[i]!;
			const raw = block.type === "text" ? block.text : block.type === "thinking" ? block.thinking : undefined;
			if (typeof raw !== "string") {
				blockTexts[i] = undefined;
			} else {
				const known = blockTexts[i];
				if (known === undefined) blockTexts[i] = new BlockText(raw);
				else known.follow(raw);
			}
		}
	}

	/**
	 * What buildContent() adds to the content container for `message`, in order. While a reply streams in, a chunk usually
	 * changes only the texts of its Markdown components: the same plan but for those texts (planKey()).
	 */
	private planContent(message: AssistantMessage): ContentPart[] {
		const parts: ContentPart[] = [];
		const content = message.content;
		// Each text and thinking block trimmed (BlockText).
		this.followTexts(message);

		// Spacers are added lazily, right before the next visible content block. This puts a blank
		// line before the first visible block and after each visible thinking run that is followed
		// by more visible content, while hidden thinking runs without a label contribute nothing.
		let needsSpacer = true;

		// Render content in order
		let thinkingRunIndex = 0;
		let hasToolCalls = false;
		for (let i = 0; i < content.length; i++) {
			const block = content[i]!;
			if (block.type === "text") {
				const bt = this.blockTexts[i];
				if (bt === undefined || !bt.trim()) continue;
				// Assistant text messages with no background - trim the text
				// Set paddingY=0 to avoid extra spacing before tool executions
				if (needsSpacer) {
					parts.push(SPACER_PART);
					needsSpacer = false;
				}
				parts.push(new ContentPart("text", bt.trimmed));
			} else if (block.type === "thinking") {
				const thinkingBlocks: string[] = [];
				for (; i < content.length; i++) {
					if (content[i]!.type !== "thinking") {
						break;
					}
					const bt = this.blockTexts[i];
					if (bt?.trim()) {
						thinkingBlocks.push(bt.trimmed);
					}
				}
				i--;

				if (thinkingBlocks.length === 0) {
					continue;
				}

				const runIndex = thinkingRunIndex++;
				const hidden = this.visibilityOverrides?.get(runIndex) ?? this.hideThinkingBlock;
				// A hidden run with an empty label renders nothing, including no spacing.
				if (hidden && !this.hiddenThinkingLabel.trim()) {
					continue;
				}
				// (One block's text as it is: the same text as joined, and the strings it was trimmed to, see BlockText.)
				const text = hidden ? "" : thinkingBlocks.length === 1 ? thinkingBlocks[0]! : thinkingBlocks.join("\n\n");
				if (needsSpacer) {
					parts.push(SPACER_PART);
					needsSpacer = false;
				}
				parts.push(new ContentPart("thinking", text, runIndex, hidden));
				// Add spacing only when another visible assistant content block follows.
				// This avoids a superfluous blank line before separately-rendered tool execution blocks.
				needsSpacer = true;
			} else if (block.type === "toolCall") {
				hasToolCalls = true;
			}
		}

		// Check if incomplete/failed - show after partial content.
		// For aborted/error tool calls, tool execution components show the error.
		// Length stops can happen before a tool call is complete, so surface them here too.
		parts.push(hasToolCalls ? TOOL_CALLS_TRUE_PART : TOOL_CALLS_FALSE_PART);
		if (message.stopReason === "length") {
			parts.push(SPACER_PART);
			parts.push(new ContentPart("error", "Response was truncated before completion."));
		} else if (!hasToolCalls) {
			if (message.stopReason === "aborted") {
				const abortMessage =
					message.errorMessage && message.errorMessage !== "Request was aborted"
						? message.errorMessage
						: "Operation aborted";
				parts.push(SPACER_PART);
				parts.push(new ContentPart("error", abortMessage));
			} else if (message.stopReason === "error") {
				const errorMsg = message.errorMessage || "Unknown error";
				parts.push(SPACER_PART);
				parts.push(new ContentPart("error", `Error: ${errorMsg}`));
			}
		}
		return parts;
	}

	/**
	 * Everything the components buildContent() makes for `parts` depend on but the texts of the Markdown components: two
	 * plans with the same key give the same components, but for the text each Markdown component is given.
	 */
	private planKey(parts: readonly ContentPart[]): string {
		let key = `${this.isStreaming}|${this.outputPad}|${this.hiddenThinkingLabel}`;
		for (let i = 0; i < parts.length; i++) {
			const part = parts[i]!;
			if (part.kind === "thinking") key += `|thinking:${part.runIndex}:${part.hidden}`;
			else if (part.kind === "toolCalls") key += `|toolCalls:${part.present}`;
			else if (part.kind === "error") key += `|error:${part.text}`;
			else key += `|${part.kind}`;
		}
		return key;
	}

	private buildContent(message: AssistantMessage): void {
		this.compacted = undefined;
		if (this.lastRendered !== undefined) this.lastRendered.current = false;
		this.contentIsStale = false;
		const built = this.built;
		// Zero-allocation fast path for the dominant streaming case: a single growing text block.
		if (
			this.isStreaming &&
			built !== undefined &&
			built.simpleText &&
			built.theme === theme &&
			message.content.length === 1 &&
			message.content[0]!.type === "text" &&
			message.stopReason !== "length" &&
			message.stopReason !== "aborted" &&
			message.stopReason !== "error" &&
			this.markdownBlocks.length === 1
		) {
			const raw = message.content[0]!.text;
			if (typeof raw === "string") {
				let bt = this.blockTexts[0];
				if (bt === undefined) {
					bt = new BlockText(raw);
					this.blockTexts[0] = bt;
				} else {
					bt.follow(raw);
				}
				if (this.blockTexts.length !== 1) this.blockTexts.length = 1;
				if (bt.trim()) {
					const block = this.markdownBlocks[0]!;
					if (block.text !== bt.trimmed) {
						block.text = bt.trimmed;
						block.component.setText(bt.trimmed);
					}
					return;
				}
			}
		}
		const parts = this.planContent(message);
		const key = this.planKey(parts);
		// A reply streaming in, built the last time with the same plan, the same theme and nothing invalidated since: the same
		// components, each Markdown component given its text as markdownFor() gives it (the text changed, or none).
		if (this.isStreaming && built !== undefined && built.key === key && built.theme === theme) {
			let index = 0;
			for (let i = 0; i < parts.length; i++) {
				const part = parts[i]!;
				if (part.kind !== "text" && (part.kind !== "thinking" || part.hidden)) continue;
				const block = this.markdownBlocks[index++]!;
				if (block.text !== part.text) {
					block.text = part.text;
					block.component.setText(part.text);
				}
			}
			return;
		}
		const simpleText =
			this.isStreaming &&
			parts.length === 3 &&
			parts[0]!.kind === "spacer" &&
			parts[1]!.kind === "text" &&
			parts[2]!.kind === "toolCalls" &&
			!parts[2]!.present;
		this.built = this.isStreaming ? { key, theme, simpleText } : undefined;

		const previousBlocks = this.markdownBlocks;
		this.markdownBlocks = [];
		// Clear content container
		this.content.clear();

		const hasTransformers = this.markdownTransformers.length > 0;
		for (let i = 0; i < parts.length; i++) {
			const part = parts[i]!;
			if (part.kind === "spacer") {
				this.content.addChild(new Spacer(1));
			} else if (part.kind === "text") {
				const text = part.text;
				this.content.addChild(
					this.markdownFor(
						"text",
						text,
						previousBlocks,
						() =>
							new Markdown(text, this.outputPad, 0, this.markdownTheme, undefined, {
								transform: hasTransformers
									? createMarkdownTransform(
											"assistant",
											() => this.isStreaming,
											this.markdownTransformers,
											this.messageId,
											this.timestamp,
										)
									: undefined,
								complete: !this.isStreaming,
							}),
					),
				);
			} else if (part.kind === "thinking") {
				const runIndex = part.runIndex;
				const hidden = part.hidden;
				const thinkingText = part.text;
				const thinkingComponent = hidden
					? new Text(theme.italic(theme.fg("thinkingText", this.hiddenThinkingLabel)), this.outputPad, 0)
					: this.markdownFor(
							"thinking",
							thinkingText,
							previousBlocks,
							() =>
								new Markdown(
									thinkingText,
									this.outputPad,
									0,
									this.markdownTheme,
									{
										color: thinkingTextColor,
										italic: true,
									},
									{
										transform: hasTransformers
											? createMarkdownTransform(
													"assistant-thinking",
													() => this.isStreaming,
													this.markdownTransformers,
													this.messageId,
													this.timestamp,
												)
											: undefined,
										complete: !this.isStreaming,
									},
								),
						);
				this.content.addChild(
					new MouseRegion(thinkingComponent, (event) => {
						if (event.type !== "click" || event.button !== "left") return undefined;
						this.thinkingVisibilityOverrides.set(runIndex, !hidden);
						if (this.lastMessage) this.updateContent(this.lastMessage);
						return { handled: true };
					}),
				);
			} else if (part.kind === "toolCalls") {
				this.hasToolCalls = part.present;
			} else {
				// (An error's text can come from the provider's response: escape sequences in it would act on the terminal.)
				this.content.addChild(new Text(theme.fg("error", sanitizeTerminalText(part.text)), this.outputPad, 0));
			}
		}
	}
}

markReportsChanges(AssistantMessageComponent);
markLiveRender(AssistantMessageComponent.prototype.renderShared, function (this: Component, width: number) {
	return (this as AssistantMessageComponent).renderLive(width);
});
