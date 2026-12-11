## interactive

processes 3; heap bytes allocated (first VM of each process, cells and extra memory) 131,201,779; allocations made by compiled code 347,965 (13,349,119 bytes, 10.2% of the heap's bytes)

| class | allocations | share | bytes | share |
|---|---:|---:|---:|---:|
| stays | 960 | 0.3% | 32,592 | 0.2% |
| stays-past-phi | 1,157 | 0.3% | 51,040 | 0.4% |
| calls-only | 61,979 | 17.8% | 2,381,355 | 17.8% |
| returned | 46,785 | 13.4% | 1,851,168 | 13.9% |
| homed | 3,114 | 0.9% | 96,192 | 0.7% |
| stored | 134,155 | 38.6% | 4,790,321 | 35.9% |
| other | 42,716 | 12.3% | 2,087,680 | 15.6% |
| not-analyzed | 53,675 | 15.4% | 2,058,771 | 15.4% |
| elided | 3,046 | 0.9% | 0 | 0.0% |
| promoted | 378 | 0.1% | 0 | 0.0% |

frame-allocatable (stays or stays past a phi, size known when compiled): 2,114 (0.6%), 83,584 bytes

| kind | allocations | share | bytes | share |
|---|---:|---:|---:|---:|
| object | 94,222 | 27.1% | 4,552,380 | 34.1% |
| array | 79,185 | 22.8% | 1,292,480 | 9.7% |
| environment | 77,986 | 22.4% | 4,177,088 | 31.3% |
| closure | 62,601 | 18.0% | 1,985,472 | 14.9% |
| promise-or-generator | 16,778 | 4.8% | 797,712 | 6.0% |
| string | 11,799 | 3.4% | 377,472 | 2.8% |
| regexp | 5,052 | 1.5% | 161,664 | 1.2% |
| arguments | 342 | 0.1% | 4,851 | 0.0% |

| first reason | allocations | share |
|---|---:|---:|
| stored in a property or an element | 48,226 | 13.9% |
| scope of a closure or environment that escapes | 44,802 | 12.9% |
| returned | 43,606 | 12.5% |
| passed to what was read from a property | 25,231 | 7.3% |
| one of several things a variable may hold (phi) | 20,653 | 5.9% |
| in a variable that a handler reads | 18,537 | 5.3% |
| part of an object or an array that is made | 17,351 | 5.0% |
| (not analyzed: promise-or-generator) | 16,778 | 4.8% |
| yielded, awaited or kept by a generator | 14,173 | 4.1% |
| (not analyzed: array) | 13,349 | 3.8% |
| scope of a closure whose code may let its scope out | 12,473 | 3.6% |
| (not analyzed: string) | 11,799 | 3.4% |
| stored in a variable of an environment | 10,514 | 3.0% |
| passed to something else | 7,151 | 2.1% |
| passed to a known function that lets it out | 5,616 | 1.6% |
| (not analyzed: regexp) | 5,052 | 1.5% |
| passed in a tail call | 4,734 | 1.4% |
| (not analyzed: object) | 4,704 | 1.4% |
| receiver of a call of what was read from it or another | 4,189 | 1.2% |
| passed in a call that takes a list, or constructs | 4,159 | 1.2% |
| (not analyzed: closure) | 3,780 | 1.1% |
| passed to what was read from a variable, not proven | 3,557 | 1.0% |
| passed to a function that was itself passed in | 2,529 | 0.7% |
| used by something not reckoned with | 2,289 | 0.7% |
| STAYS: nothing but this code sees it | 1,084 | 0.3% |
| passed to one of the language's own functions | 822 | 0.2% |
| (not analyzed: arguments) | 342 | 0.1% |
| STAYS: lent to what gives it back | 303 | 0.1% |
| iterated or spread | 162 | 0.0% |

| site | count | bytes | kind | class | reasons | in | code | text |
|---:|---:|---:|---|---|---|---|---|---|
| 136931 | 13,082 | 418,624 | object | returned | returned | - | generatorResume@345:10 | `` |
| 15855 | 12,585 | 604,080 | environment | stored | one of several things a variable may hold (phi);passed to what was read from a variable, not proven;scope of a closure or environment that escapes | - | push@7:2828 | `if (event.type === "text_delta" \|\| event.type === "thinking_delta") {` |
| 42343 | 9,675 | 464,400 | object | returned | returned | - | flushSseEvent@25:583 | `raw: state.raw` |
| 42345 | 9,675 | 154,800 | array | stored | stored in a property or an element | - | flushSseEvent@25:583 | `state.data = [];` |
| 42347 | 9,675 | 154,800 | array | stored | stored in a property or an element | - | flushSseEvent@25:583 | `state.raw = [];` |
| 71844 | 9,015 | 432,720 | object | calls-only | passed to what was read from a property | loop | @67:8085 | `partial: output` |
| 21992 | 5,100 | 244,800 | object | calls-only | one of several things a variable may hold (phi);passed to what was read from a property;passed to something else | loop | @19:1244430 | `entries.push({ provider, id: list[i], name: list[i + 1] });` |
| 54068 | 1,950 | 93,600 | environment | other | one of several things a variable may hold (phi);in a variable that a handler reads;passed to what was read from a property;passed in a tail call;scope of a closure or environment that escapes;used by something not reckoned with | - | @49:20230 | `const msg = source.content == null ? { ...source, content: [] } : sour` |
| 71347 | 1,950 | 93,600 | environment | other | STAYS: lent to what gives it back;one of several things a variable may hold (phi);scope of a closure or environment that escapes;scope of a closure whose code may let its scope out;used by something not reckoned with | loop | convertResolvedMessages@67:36867 | `for (let i = 0;i < transformedMessages.length; i++) {` |
| 17893 | 1,783 | 85,584 | environment | other | passed to what was read from a property;scope of a closure or environment that escapes;used by something not reckoned with | - | setRenderOwner@10:287027 | `const owners = liveRenderOwners(child);` |
| 70952 | 1,500 | 48,000 | string | not-analyzed | - | - | hostMatches@65:185 | `return host === domain \|\| host.endsWith(`.${domain}`);` |
| 85045 | 1,401 | 67,248 | environment | stored | in a variable that a handler reads;passed to what was read from a property;scope of a closure or environment that escapes | - | @97:391487 | `if (this.isInitialized)` |
| 85292 | 1,401 | 67,248 | environment | other | STAYS: lent to what gives it back;stored in a property or an element;one of several things a variable may hold (phi);in a variable that a handler reads;passed to what was read from a property;passed in a call that takes a list, or constructs;scope of a closure or environment that escapes;used by something not reckoned with | loop | handleEvent@97:391739 | `this.footer.invalidate();` |
| 19124 | 1,395 | 66,960 | environment | stored | passed to what was read from a property;scope of a closure or environment that escapes | - | requestViewRender@10:322223 | `if (this.handlingInput && !this.nextFrameForInput) {` |
| 52815 | 1,386 | 66,528 | environment | stored | passed in a tail call;scope of a closure or environment that escapes | - | @26:1170040 | `if (event.type === "message_update") {` |

## long60k

processes 1; heap bytes allocated (first VM of each process, cells and extra memory) 170,408,301; allocations made by compiled code 1,374,220 (52,121,863 bytes, 30.6% of the heap's bytes)

| class | allocations | share | bytes | share |
|---|---:|---:|---:|---:|
| stays | 17,582 | 1.3% | 546,976 | 1.0% |
| stays-past-phi | 3,616 | 0.3% | 103,168 | 0.2% |
| calls-only | 264,776 | 19.3% | 8,937,769 | 17.1% |
| returned | 148,447 | 10.8% | 7,266,032 | 13.9% |
| homed | 27,176 | 2.0% | 692,128 | 1.3% |
| stored | 374,880 | 27.3% | 13,165,835 | 25.3% |
| other | 325,952 | 23.7% | 15,152,528 | 29.1% |
| not-analyzed | 208,280 | 15.2% | 6,257,427 | 12.0% |
| elided | 3,497 | 0.3% | 0 | 0.0% |
| promoted | 14 | 0.0% | 0 | 0.0% |

frame-allocatable (stays or stays past a phi, size known when compiled): 19,302 (1.4%), 619,808 bytes

| kind | allocations | share | bytes | share |
|---|---:|---:|---:|---:|
| object | 425,550 | 31.0% | 19,300,132 | 37.0% |
| environment | 383,702 | 27.9% | 19,269,216 | 37.0% |
| array | 286,381 | 20.8% | 4,576,032 | 8.8% |
| closure | 135,594 | 9.9% | 4,336,416 | 8.3% |
| string | 111,812 | 8.1% | 3,575,314 | 6.9% |
| regexp | 24,246 | 1.8% | 775,872 | 1.5% |
| promise-or-generator | 6,821 | 0.5% | 287,264 | 0.6% |
| arguments | 114 | 0.0% | 1,617 | 0.0% |

| first reason | allocations | share |
|---|---:|---:|
| scope of a closure or environment that escapes | 273,138 | 19.9% |
| returned | 124,410 | 9.1% |
| (not analyzed: string) | 111,812 | 8.1% |
| one of several things a variable may hold (phi) | 110,819 | 8.1% |
| part of an object or an array that is made | 107,217 | 7.8% |
| in a variable that a handler reads | 105,257 | 7.7% |
| passed to what was read from a property | 98,342 | 7.2% |
| stored in a variable of an environment | 72,290 | 5.3% |
| stored in a property or an element | 72,190 | 5.3% |
| (not analyzed: array) | 44,852 | 3.3% |
| passed to something else | 43,305 | 3.2% |
| passed to what was read from a variable, not proven | 27,480 | 2.0% |
| receiver of a call of what was read from it or another | 24,565 | 1.8% |
| (not analyzed: regexp) | 24,246 | 1.8% |
| (not analyzed: object) | 22,946 | 1.7% |
| passed to one of the language's own functions | 19,339 | 1.4% |
| scope of a closure whose code may let its scope out | 18,354 | 1.3% |
| passed in a call that takes a list, or constructs | 17,618 | 1.3% |
| passed to a known function that lets it out | 16,002 | 1.2% |
| passed to a function that was itself passed in | 15,391 | 1.1% |
| (not analyzed: promise-or-generator) | 6,821 | 0.5% |
| yielded, awaited or kept by a generator | 6,593 | 0.5% |
| passed in a tail call | 3,803 | 0.3% |
| STAYS: nothing but this code sees it | 3,020 | 0.2% |
| used by something not reckoned with | 2,289 | 0.2% |
| STAYS: lent to what gives it back | 1,064 | 0.1% |
| (not analyzed: closure) | 872 | 0.1% |
| (not analyzed: arguments) | 114 | 0.0% |
| iterated or spread | 71 | 0.0% |

| site | count | bytes | kind | class | reasons | in | code | text |
|---:|---:|---:|---|---|---|---|---|---|
| 34956 | 39,106 | 1,877,088 | environment | other | passed to what was read from a property;scope of a closure or environment that escapes;used by something not reckoned with | - | getMatcher@20:13803 | `if (this.multiRegexes[index])` |
| 41261 | 38,039 | 1,217,248 | string | not-analyzed | - | - | fg@21:76841 | `return `${ansi}${text}\x1B[39m`;` |
| 17948 | 27,588 | 1,324,224 | object | returned | returned | - | intersect@10:634839 | `return { x, y, width: Math.max(0, right - x), height: Math.max(0, bott` |
| 19362 | 25,093 | 1,204,464 | environment | other | STAYS: lent to what gives it back;one of several things a variable may hold (phi);in a variable that a handler reads;passed to what was read from a property;scope of a closure or environment that escapes;used by something not reckoned with | loop | renderLiveChildren@10:294739 | `this.changeReported = false;` |
| 19365 | 25,093 | 401,488 | array | stored | stored in a variable of an environment | loop | renderLiveChildren@10:294739 | `again = [];` |
| 17766 | 25,080 | 1,203,840 | environment | other | passed to what was read from a property;scope of a closure or environment that escapes;used by something not reckoned with | loop | layoutComponent@10:636663 | `const safeWidth = Math.max(1, Math.floor(width));` |
| 17767 | 25,080 | 1,203,840 | environment | other | STAYS: lent to what gives it back;passed to what was read from a property;scope of a closure or environment that escapes;used by something not reckoned with | loop | layoutComponent@10:636663 | `const safeWidth = Math.max(1, Math.floor(width));` |
| 41100 | 21,385 | 1,026,480 | environment | other | passed to what was read from a property;passed to what was read from a variable, not proven;scope of a closure or environment that escapes;used by something not reckoned with | - | @21:29990 | `if (!textBuffer)` |
| 40970 | 20,516 | 656,512 | string | not-analyzed | - | - | spanClass@21:27832 | `return node.sublanguage ? node.kind : `${classPrefix}${node.kind}`;` |
| 35013 | 19,198 | 614,336 | object | not-analyzed | - | - | Response@20:875 | `if (mode.data === undefined)` |
| 35061 | 19,198 | 614,336 | object | stored | part of an object or an array that is made | - | startNewMode@20:28361 | `top = Object.create(mode, { parent: { value: top } });` |
| 35062 | 19,198 | 614,336 | object | calls-only | passed to one of the language's own functions | - | startNewMode@20:28361 | `top = Object.create(mode, { parent: { value: top } });` |
| 35128 | 19,198 | 307,168 | array | other | one of several things a variable may hold (phi);in a variable that a handler reads;iterated or spread | - | doBeginMatch@20:29489 | `const beforeCallbacks = [newMode.__beforeBegin, newMode["on:begin"]];` |
| 17461 | 17,556 | 561,792 | object | calls-only | passed to what was read from a property | - | renderCached@10:635133 | ` else {` |
| 17769 | 17,556 | 842,688 | object | stored | STAYS: lent to what gives it back;part of an object or an array that is made | - | layoutComponent@10:636663 | `const rect = { x, y, width: safeWidth, height: allocatedHeight };` |

## replay101

processes 2; heap bytes allocated (first VM of each process, cells and extra memory) 12,747,883,448; allocations made by compiled code 6,388,775 (244,725,002 bytes, 1.9% of the heap's bytes)

| class | allocations | share | bytes | share |
|---|---:|---:|---:|---:|
| stays | 7,524 | 0.1% | 226,656 | 0.1% |
| stays-past-phi | 7,179 | 0.1% | 386,656 | 0.2% |
| calls-only | 1,880,809 | 29.4% | 58,261,426 | 23.8% |
| returned | 803,761 | 12.6% | 30,390,992 | 12.4% |
| homed | 33,141 | 0.5% | 1,058,800 | 0.4% |
| stored | 1,450,623 | 22.7% | 53,406,198 | 21.8% |
| other | 1,678,803 | 26.3% | 81,620,128 | 33.4% |
| not-analyzed | 492,092 | 7.7% | 19,374,146 | 7.9% |
| elided | 29,791 | 0.5% | 0 | 0.0% |
| promoted | 5,052 | 0.1% | 0 | 0.0% |

frame-allocatable (stays or stays past a phi, size known when compiled): 14,701 (0.2%), 613,280 bytes

| kind | allocations | share | bytes | share |
|---|---:|---:|---:|---:|
| environment | 2,304,913 | 36.1% | 115,148,768 | 47.1% |
| closure | 1,410,792 | 22.1% | 44,973,760 | 18.4% |
| object | 1,202,677 | 18.8% | 53,404,488 | 21.8% |
| array | 1,143,632 | 17.9% | 18,235,664 | 7.5% |
| promise-or-generator | 163,151 | 2.6% | 7,730,928 | 3.2% |
| string | 124,743 | 2.0% | 3,991,712 | 1.6% |
| regexp | 38,639 | 0.6% | 1,236,448 | 0.5% |
| arguments | 228 | 0.0% | 3,234 | 0.0% |

| first reason | allocations | share |
|---|---:|---:|
| one of several things a variable may hold (phi) | 921,868 | 14.4% |
| scope of a closure or environment that escapes | 769,199 | 12.0% |
| in a variable that a handler reads | 711,839 | 11.1% |
| scope of a closure whose code may let its scope out | 606,873 | 9.5% |
| passed to a known function that lets it out | 538,612 | 8.4% |
| returned | 519,094 | 8.1% |
| passed to what was read from a property | 495,797 | 7.8% |
| stored in a property or an element | 441,498 | 6.9% |
| passed in a tail call | 294,526 | 4.6% |
| (not analyzed: promise-or-generator) | 163,151 | 2.6% |
| yielded, awaited or kept by a generator | 136,548 | 2.1% |
| (not analyzed: string) | 124,743 | 2.0% |
| part of an object or an array that is made | 120,072 | 1.9% |
| (not analyzed: array) | 114,488 | 1.8% |
| stored in a variable of an environment | 83,513 | 1.3% |
| (not analyzed: object) | 51,720 | 0.8% |
| receiver of a call of what was read from it or another | 49,248 | 0.8% |
| passed to something else | 48,181 | 0.8% |
| passed in a call that takes a list, or constructs | 46,435 | 0.7% |
| (not analyzed: regexp) | 38,639 | 0.6% |
| passed to a function that was itself passed in | 34,358 | 0.5% |
| passed to what was read from a variable, not proven | 30,855 | 0.5% |
| (not analyzed: closure) | 18,072 | 0.3% |
| STAYS: nothing but this code sees it | 10,350 | 0.2% |
| used by something not reckoned with | 10,166 | 0.2% |
| passed to one of the language's own functions | 6,308 | 0.1% |
| iterated or spread | 1,260 | 0.0% |
| STAYS: lent to what gives it back | 1,134 | 0.0% |
| (not analyzed: arguments) | 228 | 0.0% |

| site | count | bytes | kind | class | reasons | in | code | text |
|---:|---:|---:|---|---|---|---|---|---|
| 54068 | 511,060 | 24,530,880 | environment | other | one of several things a variable may hold (phi);in a variable that a handler reads;passed to what was read from a property;passed in a tail call;scope of a closure or environment that escapes;used by something not reckoned with | - | @49:20230 | `const msg = source.content == null ? { ...source, content: [] } : sour` |
| 71347 | 511,060 | 24,530,880 | environment | other | STAYS: lent to what gives it back;one of several things a variable may hold (phi);scope of a closure or environment that escapes;scope of a closure whose code may let its scope out;used by something not reckoned with | loop | convertResolvedMessages@67:36867 | `for (let i = 0;i < transformedMessages.length; i++) {` |
| 54074 | 254,520 | 8,144,640 | closure | calls-only | passed to what was read from a property | - | @49:20230 | `const result = cache ? cache.derive(source, "", () => transformAssista` |
| 54076 | 254,520 | 8,144,640 | object | returned | returned;one of several things a variable may hold (phi) | generic | getLastAssistantUsageInfo@49:11470 | `usageInfo = { usage: assistant.usage, index: i };` |
| 71427 | 254,520 | 4,072,320 | array | calls-only | one of several things a variable may hold (phi);passed to a known function that lets it out | generic | convertResolvedMessages@67:36867 | `const converted = unit(cache ? [sources[i]] : [], undefined, (out) => ` |
| 71429 | 254,520 | 8,144,640 | closure | calls-only | passed to a known function that lets it out | generic | convertResolvedMessages@67:36867 | `const converted = unit(cache ? [sources[i]] : [], undefined, (out) => ` |
| 54072 | 204,020 | 9,792,960 | environment | other | passed in a tail call;scope of a closure or environment that escapes;used by something not reckoned with | - | @49:20230 | `if (msg.role === "toolResult") {` |
| 54073 | 204,020 | 6,528,640 | closure | calls-only | passed in a tail call | - | @49:20230 | `return msg;` |
| 71430 | 204,020 | 9,792,960 | environment | stored | STAYS: lent to what gives it back;one of several things a variable may hold (phi);scope of a closure whose code may let its scope out | generic | convertResolvedMessages@67:36867 | `} else if (msg.role === "toolResult") {` |
| 71434 | 204,020 | 6,528,640 | closure | calls-only | passed to a known function that lets it out | generic | convertResolvedMessages@67:36867 | `lastRole = unit(cache ? sources.slice(i, j) : [], unitExtra, (out) => ` |
| 136931 | 176,623 | 5,651,936 | object | returned | returned | - | generatorResume@345:10 | `` |
| 15855 | 169,478 | 8,134,944 | environment | stored | one of several things a variable may hold (phi);passed to what was read from a variable, not proven;scope of a closure or environment that escapes | - | push@7:2828 | `if (event.type === "text_delta" \|\| event.type === "thinking_delta") {` |
| 42343 | 130,290 | 6,253,920 | object | returned | returned | - | flushSseEvent@25:583 | `raw: state.raw` |
| 42345 | 130,290 | 2,084,640 | array | stored | stored in a property or an element | - | flushSseEvent@25:583 | `state.data = [];` |
| 42347 | 130,290 | 2,084,640 | array | stored | stored in a property or an element | - | flushSseEvent@25:583 | `state.raw = [];` |

## restored6000

processes 1; heap bytes allocated (first VM of each process, cells and extra memory) 261,203,435; allocations made by compiled code 2,442,212 (88,150,917 bytes, 33.7% of the heap's bytes)

| class | allocations | share | bytes | share |
|---|---:|---:|---:|---:|
| stays | 288 | 0.0% | 8,688 | 0.0% |
| stays-past-phi | 214 | 0.0% | 7,344 | 0.0% |
| calls-only | 1,039,659 | 42.6% | 27,776,681 | 31.5% |
| returned | 225,479 | 9.2% | 7,235,632 | 8.2% |
| homed | 1,410 | 0.1% | 54,624 | 0.1% |
| stored | 79,758 | 3.3% | 2,771,019 | 3.1% |
| other | 990,502 | 40.6% | 47,799,936 | 54.2% |
| not-analyzed | 102,716 | 4.2% | 2,496,993 | 2.8% |
| elided | 1,619 | 0.1% | 0 | 0.0% |
| promoted | 567 | 0.0% | 0 | 0.0% |

frame-allocatable (stays or stays past a phi, size known when compiled): 501 (0.0%), 16,016 bytes

| kind | allocations | share | bytes | share |
|---|---:|---:|---:|---:|
| environment | 1,008,210 | 41.3% | 48,856,912 | 55.4% |
| closure | 605,442 | 24.8% | 19,354,400 | 22.0% |
| array | 505,965 | 20.7% | 8,119,840 | 9.2% |
| object | 296,312 | 12.1% | 10,792,468 | 12.2% |
| promise-or-generator | 13,336 | 0.5% | 614,896 | 0.7% |
| string | 11,738 | 0.5% | 375,616 | 0.4% |
| regexp | 1,099 | 0.0% | 35,168 | 0.0% |
| arguments | 110 | 0.0% | 1,617 | 0.0% |

| first reason | allocations | share |
|---|---:|---:|
| one of several things a variable may hold (phi) | 586,011 | 24.0% |
| scope of a closure whose code may let its scope out | 388,791 | 15.9% |
| in a variable that a handler reads | 388,055 | 15.9% |
| passed to a known function that lets it out | 383,551 | 15.7% |
| passed to what was read from a property | 238,261 | 9.8% |
| scope of a closure or environment that escapes | 228,904 | 9.4% |
| (not analyzed: array) | 67,758 | 2.8% |
| returned | 34,125 | 1.4% |
| stored in a property or an element | 30,345 | 1.2% |
| (not analyzed: promise-or-generator) | 13,336 | 0.5% |
| (not analyzed: string) | 11,738 | 0.5% |
| passed to a function that was itself passed in | 10,411 | 0.4% |
| yielded, awaited or kept by a generator | 10,233 | 0.4% |
| stored in a variable of an environment | 9,795 | 0.4% |
| passed in a call that takes a list, or constructs | 9,277 | 0.4% |
| (not analyzed: object) | 7,603 | 0.3% |
| passed to something else | 7,481 | 0.3% |
| part of an object or an array that is made | 4,345 | 0.2% |
| passed to what was read from a variable, not proven | 2,910 | 0.1% |
| passed in a tail call | 2,900 | 0.1% |
| (not analyzed: closure) | 1,874 | 0.1% |
| (not analyzed: regexp) | 1,099 | 0.0% |
| used by something not reckoned with | 995 | 0.0% |
| STAYS: nothing but this code sees it | 924 | 0.0% |
| receiver of a call of what was read from it or another | 633 | 0.0% |
| passed to one of the language's own functions | 488 | 0.0% |
| iterated or spread | 146 | 0.0% |
| STAYS: lent to what gives it back | 113 | 0.0% |
| (not analyzed: arguments) | 110 | 0.0% |

| site | count | bytes | kind | class | reasons | in | code | text |
|---:|---:|---:|---|---|---|---|---|---|
| 54068 | 382,032 | 18,337,536 | environment | other | one of several things a variable may hold (phi);in a variable that a handler reads;passed to what was read from a property;passed in a tail call;scope of a closure or environment that escapes;used by something not reckoned with | - | @49:20230 | `const msg = source.content == null ? { ...source, content: [] } : sour` |
| 71347 | 382,032 | 18,337,536 | environment | other | STAYS: lent to what gives it back;one of several things a variable may hold (phi);scope of a closure or environment that escapes;scope of a closure whose code may let its scope out;used by something not reckoned with | loop | convertResolvedMessages@67:36867 | `for (let i = 0;i < transformedMessages.length; i++) {` |
| 54070 | 191,016 | 9,168,768 | environment | other | passed in a tail call;scope of a closure or environment that escapes;used by something not reckoned with | - | @49:20230 | `if (msg.role === "user") {` |
| 71424 | 191,016 | 3,056,256 | array | calls-only | one of several things a variable may hold (phi);passed to a known function that lets it out | generic | convertResolvedMessages@67:36867 | `const converted = unit(cache ? [sources[i]] : [], undefined, (out) => ` |
| 71426 | 191,016 | 6,112,512 | closure | calls-only | passed to a known function that lets it out | generic | convertResolvedMessages@67:36867 | `const converted = unit(cache ? [sources[i]] : [], undefined, (out) => ` |
| 54074 | 190,953 | 6,110,496 | closure | calls-only | passed to what was read from a property | - | @49:20230 | `const result = cache ? cache.derive(source, "", () => transformAssista` |
| 71427 | 190,953 | 3,055,248 | array | calls-only | one of several things a variable may hold (phi);passed to a known function that lets it out | generic | convertResolvedMessages@67:36867 | `const converted = unit(cache ? [sources[i]] : [], undefined, (out) => ` |
| 71429 | 190,953 | 6,110,496 | closure | calls-only | passed to a known function that lets it out | generic | convertResolvedMessages@67:36867 | `const converted = unit(cache ? [sources[i]] : [], undefined, (out) => ` |
| 54076 | 189,000 | 6,048,000 | object | returned | returned;one of several things a variable may hold (phi) | generic | getLastAssistantUsageInfo@49:11470 | `usageInfo = { usage: assistant.usage, index: i };` |
| 64138 | 18,496 | 887,808 | object | calls-only | passed to what was read from a property | - | set@51:445 | ` }` |
| 15855 | 7,056 | 338,688 | environment | stored | one of several things a variable may hold (phi);passed to what was read from a variable, not proven;scope of a closure or environment that escapes | - | push@7:2828 | `if (event.type === "text_delta" \|\| event.type === "thinking_delta") {` |
| 20419 | 6,189 | 198,048 | object | not-analyzed | - | - | ObjectSnapshot@14:310 | `this.keys = keys;` |
| 20426 | 6,189 | 99,024 | array | calls-only | one of several things a variable may hold (phi);passed in a call that takes a list, or constructs | loop | snapshot@14:757 | `const values = new Array(keys.length);` |
| 20429 | 6,127 | 98,032 | array | calls-only | passed in a call that takes a list, or constructs | - | @14:2959 | `var utf8 = (text) => new Blob([text]);` |
| 42820 | 6,127 | 98,032 | array | returned | returned | - | sessionEntryToContextMessages@26:550020 | `return [message];` |

## all workloads

processes 7; heap bytes allocated (first VM of each process, cells and extra memory) 13,310,696,963; allocations made by compiled code 10,553,172 (398,346,901 bytes, 3.0% of the heap's bytes)

| class | allocations | share | bytes | share |
|---|---:|---:|---:|---:|
| stays | 26,354 | 0.2% | 814,912 | 0.2% |
| stays-past-phi | 12,166 | 0.1% | 548,208 | 0.1% |
| calls-only | 3,247,223 | 30.8% | 97,357,231 | 24.4% |
| returned | 1,224,472 | 11.6% | 46,743,824 | 11.7% |
| homed | 64,841 | 0.6% | 1,901,744 | 0.5% |
| stored | 2,039,416 | 19.3% | 74,133,373 | 18.6% |
| other | 3,037,973 | 28.8% | 146,660,272 | 36.8% |
| not-analyzed | 856,763 | 8.1% | 30,187,337 | 7.6% |
| elided | 37,953 | 0.4% | 0 | 0.0% |
| promoted | 6,011 | 0.1% | 0 | 0.0% |

frame-allocatable (stays or stays past a phi, size known when compiled): 36,618 (0.3%), 1,332,688 bytes

| kind | allocations | share | bytes | share |
|---|---:|---:|---:|---:|
| environment | 3,774,811 | 35.8% | 187,451,984 | 47.1% |
| closure | 2,214,429 | 21.0% | 70,650,048 | 17.7% |
| object | 2,018,761 | 19.1% | 88,049,468 | 22.1% |
| array | 2,015,163 | 19.1% | 32,224,016 | 8.1% |
| string | 260,092 | 2.5% | 8,320,114 | 2.1% |
| promise-or-generator | 200,086 | 1.9% | 9,430,800 | 2.4% |
| regexp | 69,036 | 0.7% | 2,209,152 | 0.6% |
| arguments | 794 | 0.0% | 11,319 | 0.0% |

| first reason | allocations | share |
|---|---:|---:|
| one of several things a variable may hold (phi) | 1,639,351 | 15.5% |
| scope of a closure or environment that escapes | 1,316,043 | 12.5% |
| in a variable that a handler reads | 1,223,688 | 11.6% |
| scope of a closure whose code may let its scope out | 1,026,491 | 9.7% |
| passed to a known function that lets it out | 943,781 | 8.9% |
| passed to what was read from a property | 857,631 | 8.1% |
| returned | 721,235 | 6.8% |
| stored in a property or an element | 592,259 | 5.6% |
| passed in a tail call | 305,963 | 2.9% |
| (not analyzed: string) | 260,092 | 2.5% |
| part of an object or an array that is made | 248,985 | 2.4% |
| (not analyzed: array) | 240,447 | 2.3% |
| (not analyzed: promise-or-generator) | 200,086 | 1.9% |
| stored in a variable of an environment | 176,112 | 1.7% |
| yielded, awaited or kept by a generator | 167,547 | 1.6% |
| passed to something else | 106,118 | 1.0% |
| (not analyzed: object) | 86,973 | 0.8% |
| receiver of a call of what was read from it or another | 78,635 | 0.7% |
| passed in a call that takes a list, or constructs | 77,489 | 0.7% |
| (not analyzed: regexp) | 69,036 | 0.7% |
| passed to what was read from a variable, not proven | 64,802 | 0.6% |
| passed to a function that was itself passed in | 62,689 | 0.6% |
| passed to one of the language's own functions | 26,957 | 0.3% |
| (not analyzed: closure) | 24,598 | 0.2% |
| used by something not reckoned with | 15,739 | 0.1% |
| STAYS: nothing but this code sees it | 15,378 | 0.1% |
| STAYS: lent to what gives it back | 2,614 | 0.0% |
| iterated or spread | 1,639 | 0.0% |
| (not analyzed: arguments) | 794 | 0.0% |

| site | count | bytes | kind | class | reasons | in | code | text |
|---:|---:|---:|---|---|---|---|---|---|
| 54068 | 895,044 | 42,962,112 | environment | other | one of several things a variable may hold (phi);in a variable that a handler reads;passed to what was read from a property;passed in a tail call;scope of a closure or environment that escapes;used by something not reckoned with | - | @49:20230 | `const msg = source.content == null ? { ...source, content: [] } : sour` |
| 71347 | 895,044 | 42,962,112 | environment | other | STAYS: lent to what gives it back;one of several things a variable may hold (phi);scope of a closure or environment that escapes;scope of a closure whose code may let its scope out;used by something not reckoned with | loop | convertResolvedMessages@67:36867 | `for (let i = 0;i < transformedMessages.length; i++) {` |
| 54074 | 446,373 | 14,283,936 | closure | calls-only | passed to what was read from a property | - | @49:20230 | `const result = cache ? cache.derive(source, "", () => transformAssista` |
| 71427 | 446,373 | 7,141,968 | array | calls-only | one of several things a variable may hold (phi);passed to a known function that lets it out | generic | convertResolvedMessages@67:36867 | `const converted = unit(cache ? [sources[i]] : [], undefined, (out) => ` |
| 71429 | 446,373 | 14,283,936 | closure | calls-only | passed to a known function that lets it out | generic | convertResolvedMessages@67:36867 | `const converted = unit(cache ? [sources[i]] : [], undefined, (out) => ` |
| 54076 | 444,420 | 14,221,440 | object | returned | returned;one of several things a variable may hold (phi) | generic | getLastAssistantUsageInfo@49:11470 | `usageInfo = { usage: assistant.usage, index: i };` |
| 54070 | 242,752 | 11,652,096 | environment | other | passed in a tail call;scope of a closure or environment that escapes;used by something not reckoned with | - | @49:20230 | `if (msg.role === "user") {` |
| 71424 | 242,752 | 3,884,032 | array | calls-only | one of several things a variable may hold (phi);passed to a known function that lets it out | generic | convertResolvedMessages@67:36867 | `const converted = unit(cache ? [sources[i]] : [], undefined, (out) => ` |
| 71426 | 242,752 | 7,768,064 | closure | calls-only | passed to a known function that lets it out | generic | convertResolvedMessages@67:36867 | `const converted = unit(cache ? [sources[i]] : [], undefined, (out) => ` |
| 54072 | 204,770 | 9,828,960 | environment | other | passed in a tail call;scope of a closure or environment that escapes;used by something not reckoned with | - | @49:20230 | `if (msg.role === "toolResult") {` |
| 54073 | 204,770 | 6,552,640 | closure | calls-only | passed in a tail call | - | @49:20230 | `return msg;` |
| 71430 | 204,770 | 9,828,960 | environment | stored | STAYS: lent to what gives it back;one of several things a variable may hold (phi);scope of a closure whose code may let its scope out | generic | convertResolvedMessages@67:36867 | `} else if (msg.role === "toolResult") {` |
| 71434 | 204,770 | 6,552,640 | closure | calls-only | passed to a known function that lets it out | generic | convertResolvedMessages@67:36867 | `lastRole = unit(cache ? sources.slice(i, j) : [], unitExtra, (out) => ` |
| 136931 | 199,174 | 6,373,568 | object | returned | returned | - | generatorResume@345:10 | `` |
| 15855 | 199,143 | 9,558,864 | environment | stored | one of several things a variable may hold (phi);passed to what was read from a variable, not proven;scope of a closure or environment that escapes | - | push@7:2828 | `if (event.type === "text_delta" \|\| event.type === "thinking_delta") {` |

