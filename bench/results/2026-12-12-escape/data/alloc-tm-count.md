## interactive

processes 3; heap bytes allocated (first VM of each process, cells and extra memory) 130,135,593; allocations made by compiled code 342,528 (13,123,983 bytes, 10.1% of the heap's bytes)

| class | allocations | share | bytes | share |
|---|---:|---:|---:|---:|
| stays | 960 | 0.3% | 32,592 | 0.2% |
| stays-past-phi | 1,154 | 0.3% | 50,944 | 0.4% |
| calls-only | 59,992 | 17.5% | 2,317,883 | 17.7% |
| returned | 46,684 | 13.6% | 1,845,760 | 14.1% |
| homed | 3,114 | 0.9% | 96,192 | 0.7% |
| stored | 133,990 | 39.1% | 4,785,185 | 36.5% |
| other | 39,636 | 11.6% | 1,939,616 | 14.8% |
| not-analyzed | 53,579 | 15.6% | 2,055,811 | 15.7% |
| elided | 3,041 | 0.9% | 0 | 0.0% |
| promoted | 378 | 0.1% | 0 | 0.0% |

frame-allocatable (stays or stays past a phi, size known when compiled): 2,111 (0.6%), 83,488 bytes

| kind | allocations | share | bytes | share |
|---|---:|---:|---:|---:|
| object | 94,024 | 27.5% | 4,542,044 | 34.6% |
| array | 79,019 | 23.1% | 1,289,904 | 9.8% |
| environment | 74,888 | 21.9% | 4,028,096 | 30.7% |
| closure | 60,713 | 17.7% | 1,925,056 | 14.7% |
| promise-or-generator | 16,776 | 4.9% | 797,616 | 6.1% |
| string | 11,714 | 3.4% | 374,752 | 2.9% |
| regexp | 5,052 | 1.5% | 161,664 | 1.2% |
| arguments | 342 | 0.1% | 4,851 | 0.0% |

| first reason | allocations | share |
|---|---:|---:|
| stored in a property or an element | 48,211 | 14.1% |
| scope of a closure or environment that escapes | 43,721 | 12.8% |
| returned | 43,526 | 12.7% |
| passed to what was read from a property | 24,286 | 7.1% |
| one of several things a variable may hold (phi) | 20,604 | 6.0% |
| part of an object or an array that is made | 17,285 | 5.0% |
| (not analyzed: promise-or-generator) | 16,776 | 4.9% |
| in a variable that a handler reads | 16,524 | 4.8% |
| yielded, awaited or kept by a generator | 14,169 | 4.1% |
| (not analyzed: array) | 13,339 | 3.9% |
| scope of a closure whose code may let its scope out | 12,471 | 3.6% |
| (not analyzed: string) | 11,714 | 3.4% |
| stored in a variable of an environment | 10,448 | 3.1% |
| passed to something else | 7,146 | 2.1% |
| passed to a known function that lets it out | 5,607 | 1.6% |
| (not analyzed: regexp) | 5,052 | 1.5% |
| (not analyzed: object) | 4,704 | 1.4% |
| receiver of a call of what was read from it or another | 4,166 | 1.2% |
| passed in a call that takes a list, or constructs | 4,157 | 1.2% |
| (not analyzed: closure) | 3,780 | 1.1% |
| passed in a tail call | 3,759 | 1.1% |
| passed to what was read from a variable, not proven | 3,554 | 1.0% |
| passed to a function that was itself passed in | 2,529 | 0.7% |
| used by something not reckoned with | 2,289 | 0.7% |
| STAYS: nothing but this code sees it | 1,082 | 0.3% |
| passed to one of the language's own functions | 822 | 0.2% |
| (not analyzed: arguments) | 342 | 0.1% |
| STAYS: lent to what gives it back | 303 | 0.1% |
| iterated or spread | 162 | 0.0% |

| site | count | bytes | kind | class | reasons | in | code | text |
|---:|---:|---:|---|---|---|---|---|---|
| 136926 | 13,080 | 418,560 | object | returned | returned | - | generatorResume@345:10 | `` |
| 16312 | 12,585 | 604,080 | environment | stored | one of several things a variable may hold (phi);passed to what was read from a variable, not proven;scope of a closure or environment that escapes | - | push@7:2828 | `if (event.type === "text_delta" \|\| event.type === "thinking_delta") {` |
| 42344 | 9,675 | 464,400 | object | returned | returned | - | flushSseEvent@25:583 | `raw: state.raw` |
| 42345 | 9,675 | 154,800 | array | stored | stored in a property or an element | - | flushSseEvent@25:583 | `state.data = [];` |
| 42346 | 9,675 | 154,800 | array | stored | stored in a property or an element | - | flushSseEvent@25:583 | `state.raw = [];` |
| 71790 | 9,015 | 432,720 | object | calls-only | passed to what was read from a property | loop | @67:8085 | `partial: output` |
| 22044 | 5,100 | 244,800 | object | calls-only | one of several things a variable may hold (phi);passed to what was read from a property;passed to something else | loop | @19:1244430 | `entries.push({ provider, id: list[i], name: list[i + 1] });` |
| 71890 | 1,950 | 93,600 | environment | other | STAYS: lent to what gives it back;one of several things a variable may hold (phi);scope of a closure or environment that escapes;scope of a closure whose code may let its scope out;used by something not reckoned with | loop | convertResolvedMessages@67:36867 | `for (let i = 0;i < transformedMessages.length; i++) {` |
| 17898 | 1,778 | 85,344 | environment | other | passed to what was read from a property;scope of a closure or environment that escapes;used by something not reckoned with | - | setRenderOwner@10:287027 | `const owners = liveRenderOwners(child);` |
| 70929 | 1,500 | 48,000 | string | not-analyzed | - | - | hostMatches@65:185 | `return host === domain \|\| host.endsWith(`.${domain}`);` |
| 85045 | 1,401 | 67,248 | environment | stored | in a variable that a handler reads;passed to what was read from a property;scope of a closure or environment that escapes | - | @97:391487 | `if (this.isInitialized)` |
| 85460 | 1,401 | 67,248 | environment | other | STAYS: lent to what gives it back;stored in a property or an element;one of several things a variable may hold (phi);in a variable that a handler reads;passed to what was read from a property;passed in a call that takes a list, or constructs;scope of a closure or environment that escapes;used by something not reckoned with | loop | handleEvent@97:391739 | `this.footer.invalidate();` |
| 19103 | 1,395 | 66,960 | environment | stored | passed to what was read from a property;scope of a closure or environment that escapes | - | requestViewRender@10:322223 | `if (this.handlingInput && !this.nextFrameForInput) {` |
| 52723 | 1,386 | 66,528 | environment | stored | passed in a tail call;scope of a closure or environment that escapes | - | @26:1170040 | `if (event.type === "message_update") {` |
| 19423 | 1,264 | 60,672 | environment | other | STAYS: lent to what gives it back;one of several things a variable may hold (phi);in a variable that a handler reads;passed to what was read from a property;scope of a closure or environment that escapes;used by something not reckoned with | loop | renderLiveChildren@10:294739 | `this.changeReported = false;` |

## long60k

processes 1; heap bytes allocated (first VM of each process, cells and extra memory) 171,072,229; allocations made by compiled code 1,374,231 (52,122,257 bytes, 30.5% of the heap's bytes)

| class | allocations | share | bytes | share |
|---|---:|---:|---:|---:|
| stays | 17,582 | 1.3% | 546,976 | 1.0% |
| stays-past-phi | 3,616 | 0.3% | 103,168 | 0.2% |
| calls-only | 264,772 | 19.3% | 8,937,641 | 17.1% |
| returned | 148,447 | 10.8% | 7,266,032 | 13.9% |
| homed | 27,176 | 2.0% | 692,128 | 1.3% |
| stored | 374,881 | 27.3% | 13,165,867 | 25.3% |
| other | 325,949 | 23.7% | 15,152,384 | 29.1% |
| not-analyzed | 208,297 | 15.2% | 6,258,061 | 12.0% |
| elided | 3,497 | 0.3% | 0 | 0.0% |
| promoted | 14 | 0.0% | 0 | 0.0% |

frame-allocatable (stays or stays past a phi, size known when compiled): 19,302 (1.4%), 619,808 bytes

| kind | allocations | share | bytes | share |
|---|---:|---:|---:|---:|
| object | 425,550 | 31.0% | 19,300,132 | 37.0% |
| environment | 383,699 | 27.9% | 19,269,072 | 37.0% |
| array | 286,381 | 20.8% | 4,576,032 | 8.8% |
| closure | 135,591 | 9.9% | 4,336,320 | 8.3% |
| string | 111,824 | 8.1% | 3,575,788 | 6.9% |
| regexp | 24,251 | 1.8% | 776,032 | 1.5% |
| promise-or-generator | 6,821 | 0.5% | 287,264 | 0.6% |
| arguments | 114 | 0.0% | 1,617 | 0.0% |

| first reason | allocations | share |
|---|---:|---:|
| scope of a closure or environment that escapes | 273,137 | 19.9% |
| returned | 124,410 | 9.1% |
| (not analyzed: string) | 111,824 | 8.1% |
| one of several things a variable may hold (phi) | 110,819 | 8.1% |
| part of an object or an array that is made | 107,217 | 7.8% |
| in a variable that a handler reads | 105,255 | 7.7% |
| passed to what was read from a property | 98,342 | 7.2% |
| stored in a variable of an environment | 72,290 | 5.3% |
| stored in a property or an element | 72,191 | 5.3% |
| (not analyzed: array) | 44,852 | 3.3% |
| passed to something else | 43,305 | 3.2% |
| passed to what was read from a variable, not proven | 27,477 | 2.0% |
| receiver of a call of what was read from it or another | 24,565 | 1.8% |
| (not analyzed: regexp) | 24,251 | 1.8% |
| (not analyzed: object) | 22,946 | 1.7% |
| passed to one of the language's own functions | 19,339 | 1.4% |
| scope of a closure whose code may let its scope out | 18,354 | 1.3% |
| passed in a call that takes a list, or constructs | 17,618 | 1.3% |
| passed to a known function that lets it out | 16,002 | 1.2% |
| passed to a function that was itself passed in | 15,391 | 1.1% |
| (not analyzed: promise-or-generator) | 6,821 | 0.5% |
| yielded, awaited or kept by a generator | 6,593 | 0.5% |
| passed in a tail call | 3,802 | 0.3% |
| STAYS: nothing but this code sees it | 3,020 | 0.2% |
| used by something not reckoned with | 2,289 | 0.2% |
| STAYS: lent to what gives it back | 1,064 | 0.1% |
| (not analyzed: closure) | 872 | 0.1% |
| (not analyzed: arguments) | 114 | 0.0% |
| iterated or spread | 71 | 0.0% |

| site | count | bytes | kind | class | reasons | in | code | text |
|---:|---:|---:|---|---|---|---|---|---|
| 34965 | 39,106 | 1,877,088 | environment | other | passed to what was read from a property;scope of a closure or environment that escapes;used by something not reckoned with | - | getMatcher@20:13803 | `if (this.multiRegexes[index])` |
| 41260 | 38,039 | 1,217,248 | string | not-analyzed | - | - | fg@21:76841 | `return `${ansi}${text}\x1B[39m`;` |
| 17943 | 27,588 | 1,324,224 | object | returned | returned | - | intersect@10:634839 | `return { x, y, width: Math.max(0, right - x), height: Math.max(0, bott` |
| 19423 | 25,093 | 1,204,464 | environment | other | STAYS: lent to what gives it back;one of several things a variable may hold (phi);in a variable that a handler reads;passed to what was read from a property;scope of a closure or environment that escapes;used by something not reckoned with | loop | renderLiveChildren@10:294739 | `this.changeReported = false;` |
| 19426 | 25,093 | 401,488 | array | stored | stored in a variable of an environment | loop | renderLiveChildren@10:294739 | `again = [];` |
| 17759 | 25,080 | 1,203,840 | environment | other | passed to what was read from a property;scope of a closure or environment that escapes;used by something not reckoned with | loop | layoutComponent@10:636663 | `const safeWidth = Math.max(1, Math.floor(width));` |
| 17760 | 25,080 | 1,203,840 | environment | other | STAYS: lent to what gives it back;passed to what was read from a property;scope of a closure or environment that escapes;used by something not reckoned with | loop | layoutComponent@10:636663 | `const safeWidth = Math.max(1, Math.floor(width));` |
| 41101 | 21,385 | 1,026,480 | environment | other | passed to what was read from a property;passed to what was read from a variable, not proven;scope of a closure or environment that escapes;used by something not reckoned with | - | @21:29990 | `if (!textBuffer)` |
| 40963 | 20,516 | 656,512 | string | not-analyzed | - | - | spanClass@21:27832 | `return node.sublanguage ? node.kind : `${classPrefix}${node.kind}`;` |
| 35019 | 19,198 | 614,336 | object | not-analyzed | - | - | Response@20:875 | `if (mode.data === undefined)` |
| 38921 | 19,198 | 614,336 | object | stored | part of an object or an array that is made | - | startNewMode@20:28361 | `top = Object.create(mode, { parent: { value: top } });` |
| 38922 | 19,198 | 614,336 | object | calls-only | passed to one of the language's own functions | - | startNewMode@20:28361 | `top = Object.create(mode, { parent: { value: top } });` |
| 38944 | 19,198 | 307,168 | array | other | one of several things a variable may hold (phi);in a variable that a handler reads;iterated or spread | - | doBeginMatch@20:29489 | `const beforeCallbacks = [newMode.__beforeBegin, newMode["on:begin"]];` |
| 17475 | 17,556 | 561,792 | object | calls-only | passed to what was read from a property | - | renderCached@10:635133 | ` else {` |
| 17762 | 17,556 | 842,688 | object | stored | STAYS: lent to what gives it back;part of an object or an array that is made | - | layoutComponent@10:636663 | `const rect = { x, y, width: safeWidth, height: allocatedHeight };` |

## replay101

processes 2; heap bytes allocated (first VM of each process, cells and extra memory) 12,696,241,907; allocations made by compiled code 5,108,865 (191,489,162 bytes, 1.5% of the heap's bytes)

| class | allocations | share | bytes | share |
|---|---:|---:|---:|---:|
| stays | 7,524 | 0.1% | 226,656 | 0.1% |
| stays-past-phi | 7,159 | 0.1% | 385,984 | 0.2% |
| calls-only | 1,370,316 | 26.8% | 41,927,154 | 21.9% |
| returned | 803,049 | 15.7% | 30,354,640 | 15.9% |
| homed | 33,124 | 0.6% | 1,058,528 | 0.6% |
| stored | 1,449,622 | 28.4% | 53,376,230 | 27.9% |
| other | 911,586 | 17.8% | 44,794,192 | 23.4% |
| not-analyzed | 491,748 | 9.6% | 19,365,778 | 10.1% |
| elided | 29,685 | 0.6% | 0 | 0.0% |
| promoted | 5,052 | 0.1% | 0 | 0.0% |

frame-allocatable (stays or stays past a phi, size known when compiled): 14,681 (0.3%), 612,608 bytes

| kind | allocations | share | bytes | share |
|---|---:|---:|---:|---:|
| environment | 1,537,491 | 30.1% | 78,316,480 | 40.9% |
| object | 1,201,591 | 23.5% | 53,345,704 | 27.9% |
| array | 1,142,590 | 22.4% | 18,220,688 | 9.5% |
| closure | 900,719 | 17.6% | 28,651,424 | 15.0% |
| promise-or-generator | 163,259 | 3.2% | 7,736,112 | 4.0% |
| string | 124,365 | 2.4% | 3,979,616 | 2.1% |
| regexp | 38,622 | 0.8% | 1,235,904 | 0.6% |
| arguments | 228 | 0.0% | 3,234 | 0.0% |

| first reason | allocations | share |
|---|---:|---:|
| one of several things a variable may hold (phi) | 921,636 | 18.0% |
| scope of a closure whose code may let its scope out | 606,981 | 11.9% |
| passed to a known function that lets it out | 538,538 | 10.5% |
| returned | 518,506 | 10.1% |
| scope of a closure or environment that escapes | 512,870 | 10.0% |
| stored in a property or an element | 441,330 | 8.6% |
| passed to what was read from a property | 241,148 | 4.7% |
| in a variable that a handler reads | 200,513 | 3.9% |
| (not analyzed: promise-or-generator) | 163,259 | 3.2% |
| yielded, awaited or kept by a generator | 136,764 | 2.7% |
| (not analyzed: string) | 124,365 | 2.4% |
| part of an object or an array that is made | 119,654 | 2.3% |
| (not analyzed: array) | 114,337 | 2.2% |
| stored in a variable of an environment | 83,245 | 1.6% |
| (not analyzed: object) | 51,720 | 1.0% |
| receiver of a call of what was read from it or another | 49,130 | 1.0% |
| passed to something else | 48,140 | 0.9% |
| passed in a call that takes a list, or constructs | 46,429 | 0.9% |
| passed in a tail call | 38,982 | 0.8% |
| (not analyzed: regexp) | 38,622 | 0.8% |
| passed to a function that was itself passed in | 34,358 | 0.7% |
| passed to what was read from a variable, not proven | 30,826 | 0.6% |
| (not analyzed: closure) | 18,072 | 0.4% |
| STAYS: nothing but this code sees it | 10,344 | 0.2% |
| used by something not reckoned with | 10,166 | 0.2% |
| passed to one of the language's own functions | 6,308 | 0.1% |
| iterated or spread | 1,260 | 0.0% |
| STAYS: lent to what gives it back | 1,134 | 0.0% |
| (not analyzed: arguments) | 228 | 0.0% |

| site | count | bytes | kind | class | reasons | in | code | text |
|---:|---:|---:|---|---|---|---|---|---|
| 71890 | 511,060 | 24,530,880 | environment | other | STAYS: lent to what gives it back;one of several things a variable may hold (phi);scope of a closure or environment that escapes;scope of a closure whose code may let its scope out;used by something not reckoned with | loop | convertResolvedMessages@67:36867 | `for (let i = 0;i < transformedMessages.length; i++) {` |
| 54082 | 254,520 | 8,144,640 | object | returned | returned;one of several things a variable may hold (phi) | generic | getLastAssistantUsageInfo@49:11470 | `usageInfo = { usage: assistant.usage, index: i };` |
| 72004 | 254,520 | 4,072,320 | array | calls-only | one of several things a variable may hold (phi);passed to a known function that lets it out | generic | convertResolvedMessages@67:36867 | `const converted = unit(cache ? [sources[i]] : [], undefined, (out) => ` |
| 72008 | 254,520 | 8,144,640 | closure | calls-only | passed to a known function that lets it out | generic | convertResolvedMessages@67:36867 | `const converted = unit(cache ? [sources[i]] : [], undefined, (out) => ` |
| 72009 | 204,020 | 9,792,960 | environment | stored | STAYS: lent to what gives it back;one of several things a variable may hold (phi);scope of a closure whose code may let its scope out | generic | convertResolvedMessages@67:36867 | `} else if (msg.role === "toolResult") {` |
| 72018 | 204,020 | 6,528,640 | closure | calls-only | passed to a known function that lets it out | generic | convertResolvedMessages@67:36867 | `lastRole = unit(cache ? sources.slice(i, j) : [], unitExtra, (out) => ` |
| 136926 | 176,731 | 5,655,392 | object | returned | returned | - | generatorResume@345:10 | `` |
| 16312 | 169,478 | 8,134,944 | environment | stored | one of several things a variable may hold (phi);passed to what was read from a variable, not proven;scope of a closure or environment that escapes | - | push@7:2828 | `if (event.type === "text_delta" \|\| event.type === "thinking_delta") {` |
| 42344 | 130,290 | 6,253,920 | object | returned | returned | - | flushSseEvent@25:583 | `raw: state.raw` |
| 42345 | 130,290 | 2,084,640 | array | stored | stored in a property or an element | - | flushSseEvent@25:583 | `state.data = [];` |
| 42346 | 130,290 | 2,084,640 | array | stored | stored in a property or an element | - | flushSseEvent@25:583 | `state.raw = [];` |
| 71790 | 121,402 | 5,827,296 | object | calls-only | passed to what was read from a property | loop | @67:8085 | `partial: output` |
| 71998 | 51,510 | 824,160 | array | calls-only | one of several things a variable may hold (phi);passed to a known function that lets it out | generic | convertResolvedMessages@67:36867 | `const converted = unit(cache ? [sources[i]] : [], undefined, (out) => ` |
| 72002 | 51,510 | 1,648,320 | closure | calls-only | passed to a known function that lets it out | generic | convertResolvedMessages@67:36867 | `const converted = unit(cache ? [sources[i]] : [], undefined, (out) => ` |
| 19423 | 28,255 | 1,356,240 | environment | other | STAYS: lent to what gives it back;one of several things a variable may hold (phi);in a variable that a handler reads;passed to what was read from a property;scope of a closure or environment that escapes;used by something not reckoned with | loop | renderLiveChildren@10:294739 | `this.changeReported = false;` |

## restored6000

processes 1; heap bytes allocated (first VM of each process, cells and extra memory) 227,396,079; allocations made by compiled code 1,676,196 (54,469,637 bytes, 24.0% of the heap's bytes)

| class | allocations | share | bytes | share |
|---|---:|---:|---:|---:|
| stays | 288 | 0.0% | 8,688 | 0.0% |
| stays-past-phi | 214 | 0.0% | 7,344 | 0.0% |
| calls-only | 846,690 | 50.5% | 21,601,673 | 39.7% |
| returned | 225,479 | 13.5% | 7,235,632 | 13.3% |
| homed | 1,410 | 0.1% | 54,624 | 0.1% |
| stored | 79,759 | 4.8% | 2,771,051 | 5.1% |
| other | 417,454 | 24.9% | 20,293,632 | 37.3% |
| not-analyzed | 102,716 | 6.1% | 2,496,993 | 4.6% |
| elided | 1,619 | 0.1% | 0 | 0.0% |
| promoted | 567 | 0.0% | 0 | 0.0% |

frame-allocatable (stays or stays past a phi, size known when compiled): 501 (0.0%), 16,016 bytes

| kind | allocations | share | bytes | share |
|---|---:|---:|---:|---:|
| array | 505,965 | 30.2% | 8,119,840 | 14.9% |
| environment | 435,162 | 26.0% | 21,350,608 | 39.2% |
| closure | 412,474 | 24.6% | 13,179,424 | 24.2% |
| object | 296,312 | 17.7% | 10,792,468 | 19.8% |
| promise-or-generator | 13,336 | 0.8% | 614,896 | 1.1% |
| string | 11,738 | 0.7% | 375,616 | 0.7% |
| regexp | 1,099 | 0.1% | 35,168 | 0.1% |
| arguments | 110 | 0.0% | 1,617 | 0.0% |

| first reason | allocations | share |
|---|---:|---:|
| one of several things a variable may hold (phi) | 586,011 | 35.0% |
| scope of a closure whose code may let its scope out | 388,791 | 23.2% |
| passed to a known function that lets it out | 383,551 | 22.9% |
| (not analyzed: array) | 67,758 | 4.0% |
| passed to what was read from a property | 47,308 | 2.8% |
| scope of a closure or environment that escapes | 37,888 | 2.3% |
| returned | 34,125 | 2.0% |
| stored in a property or an element | 30,346 | 1.8% |
| (not analyzed: promise-or-generator) | 13,336 | 0.8% |
| (not analyzed: string) | 11,738 | 0.7% |
| passed to a function that was itself passed in | 10,411 | 0.6% |
| yielded, awaited or kept by a generator | 10,233 | 0.6% |
| stored in a variable of an environment | 9,795 | 0.6% |
| passed in a call that takes a list, or constructs | 9,277 | 0.6% |
| (not analyzed: object) | 7,603 | 0.5% |
| passed to something else | 7,481 | 0.4% |
| in a variable that a handler reads | 6,023 | 0.4% |
| part of an object or an array that is made | 4,345 | 0.3% |
| passed to what was read from a variable, not proven | 2,910 | 0.2% |
| (not analyzed: closure) | 1,874 | 0.1% |
| (not analyzed: regexp) | 1,099 | 0.1% |
| used by something not reckoned with | 995 | 0.1% |
| STAYS: nothing but this code sees it | 924 | 0.1% |
| passed in a tail call | 884 | 0.1% |
| receiver of a call of what was read from it or another | 633 | 0.0% |
| passed to one of the language's own functions | 488 | 0.0% |
| iterated or spread | 146 | 0.0% |
| STAYS: lent to what gives it back | 113 | 0.0% |
| (not analyzed: arguments) | 110 | 0.0% |

| site | count | bytes | kind | class | reasons | in | code | text |
|---:|---:|---:|---|---|---|---|---|---|
| 71890 | 382,032 | 18,337,536 | environment | other | STAYS: lent to what gives it back;one of several things a variable may hold (phi);scope of a closure or environment that escapes;scope of a closure whose code may let its scope out;used by something not reckoned with | loop | convertResolvedMessages@67:36867 | `for (let i = 0;i < transformedMessages.length; i++) {` |
| 71998 | 191,016 | 3,056,256 | array | calls-only | one of several things a variable may hold (phi);passed to a known function that lets it out | generic | convertResolvedMessages@67:36867 | `const converted = unit(cache ? [sources[i]] : [], undefined, (out) => ` |
| 72002 | 191,016 | 6,112,512 | closure | calls-only | passed to a known function that lets it out | generic | convertResolvedMessages@67:36867 | `const converted = unit(cache ? [sources[i]] : [], undefined, (out) => ` |
| 72004 | 190,953 | 3,055,248 | array | calls-only | one of several things a variable may hold (phi);passed to a known function that lets it out | generic | convertResolvedMessages@67:36867 | `const converted = unit(cache ? [sources[i]] : [], undefined, (out) => ` |
| 72008 | 190,953 | 6,110,496 | closure | calls-only | passed to a known function that lets it out | generic | convertResolvedMessages@67:36867 | `const converted = unit(cache ? [sources[i]] : [], undefined, (out) => ` |
| 54082 | 189,000 | 6,048,000 | object | returned | returned;one of several things a variable may hold (phi) | generic | getLastAssistantUsageInfo@49:11470 | `usageInfo = { usage: assistant.usage, index: i };` |
| 64127 | 18,496 | 887,808 | object | calls-only | passed to what was read from a property | - | set@51:445 | ` }` |
| 16312 | 7,056 | 338,688 | environment | stored | one of several things a variable may hold (phi);passed to what was read from a variable, not proven;scope of a closure or environment that escapes | - | push@7:2828 | `if (event.type === "text_delta" \|\| event.type === "thinking_delta") {` |
| 20298 | 6,189 | 198,048 | object | not-analyzed | - | - | ObjectSnapshot@14:310 | `this.keys = keys;` |
| 20569 | 6,189 | 99,024 | array | calls-only | one of several things a variable may hold (phi);passed in a call that takes a list, or constructs | loop | snapshot@14:757 | `const values = new Array(keys.length);` |
| 20302 | 6,127 | 98,032 | array | calls-only | passed in a call that takes a list, or constructs | - | @14:2959 | `var utf8 = (text) => new Blob([text]);` |
| 42852 | 6,127 | 98,032 | array | returned | returned | - | sessionEntryToContextMessages@26:550020 | `return [message];` |
| 20313 | 6,126 | 196,032 | string | not-analyzed | - | - | encodeItem@14:6407 | `return utf8(`,${JSON.stringify(item) ?? "null"}`);` |
| 54048 | 6,123 | 391,872 | environment | other | passed to what was read from a property;scope of a closure or environment that escapes;used by something not reckoned with | - | transformAssistant@49:18677 | `const isSameModel = assistantMsg.provider === model.provider && assist` |
| 54050 | 6,123 | 391,872 | environment | other | passed to what was read from a property;scope of a closure or environment that escapes;used by something not reckoned with | - | transformAssistant@49:18677 | `const isSameModel = assistantMsg.provider === model.provider && assist` |

## all workloads

processes 7; heap bytes allocated (first VM of each process, cells and extra memory) 13,224,845,808; allocations made by compiled code 8,501,820 (311,205,039 bytes, 2.4% of the heap's bytes)

| class | allocations | share | bytes | share |
|---|---:|---:|---:|---:|
| stays | 26,354 | 0.3% | 814,912 | 0.3% |
| stays-past-phi | 12,143 | 0.1% | 547,440 | 0.2% |
| calls-only | 2,541,770 | 29.9% | 74,784,351 | 24.0% |
| returned | 1,223,659 | 14.4% | 46,702,064 | 15.0% |
| homed | 64,824 | 0.8% | 1,901,472 | 0.6% |
| stored | 2,038,252 | 24.0% | 74,098,333 | 23.8% |
| other | 1,694,625 | 19.9% | 82,179,824 | 26.4% |
| not-analyzed | 856,340 | 10.1% | 30,176,643 | 9.7% |
| elided | 37,842 | 0.4% | 0 | 0.0% |
| promoted | 6,011 | 0.1% | 0 | 0.0% |

frame-allocatable (stays or stays past a phi, size known when compiled): 36,595 (0.4%), 1,331,920 bytes

| kind | allocations | share | bytes | share |
|---|---:|---:|---:|---:|
| environment | 2,431,240 | 28.6% | 122,964,256 | 39.5% |
| object | 2,017,477 | 23.7% | 87,980,348 | 28.3% |
| array | 2,013,955 | 23.7% | 32,206,464 | 10.3% |
| closure | 1,509,497 | 17.8% | 48,092,224 | 15.5% |
| string | 259,641 | 3.1% | 8,305,772 | 2.7% |
| promise-or-generator | 200,192 | 2.4% | 9,435,888 | 3.0% |
| regexp | 69,024 | 0.8% | 2,208,768 | 0.7% |
| arguments | 794 | 0.0% | 11,319 | 0.0% |

| first reason | allocations | share |
|---|---:|---:|
| one of several things a variable may hold (phi) | 1,639,070 | 19.3% |
| scope of a closure whose code may let its scope out | 1,026,597 | 12.1% |
| passed to a known function that lets it out | 943,698 | 11.1% |
| scope of a closure or environment that escapes | 867,616 | 10.2% |
| returned | 720,567 | 8.5% |
| stored in a property or an element | 592,078 | 7.0% |
| passed to what was read from a property | 411,084 | 4.8% |
| in a variable that a handler reads | 328,315 | 3.9% |
| (not analyzed: string) | 259,641 | 3.1% |
| part of an object or an array that is made | 248,501 | 2.9% |
| (not analyzed: array) | 240,286 | 2.8% |
| (not analyzed: promise-or-generator) | 200,192 | 2.4% |
| stored in a variable of an environment | 175,778 | 2.1% |
| yielded, awaited or kept by a generator | 167,759 | 2.0% |
| passed to something else | 106,072 | 1.2% |
| (not analyzed: object) | 86,973 | 1.0% |
| receiver of a call of what was read from it or another | 78,494 | 0.9% |
| passed in a call that takes a list, or constructs | 77,481 | 0.9% |
| (not analyzed: regexp) | 69,024 | 0.8% |
| passed to what was read from a variable, not proven | 64,767 | 0.8% |
| passed to a function that was itself passed in | 62,689 | 0.7% |
| passed in a tail call | 47,427 | 0.6% |
| passed to one of the language's own functions | 26,957 | 0.3% |
| (not analyzed: closure) | 24,598 | 0.3% |
| used by something not reckoned with | 15,739 | 0.2% |
| STAYS: nothing but this code sees it | 15,370 | 0.2% |
| STAYS: lent to what gives it back | 2,614 | 0.0% |
| iterated or spread | 1,639 | 0.0% |
| (not analyzed: arguments) | 794 | 0.0% |

| site | count | bytes | kind | class | reasons | in | code | text |
|---:|---:|---:|---|---|---|---|---|---|
| 71890 | 895,044 | 42,962,112 | environment | other | STAYS: lent to what gives it back;one of several things a variable may hold (phi);scope of a closure or environment that escapes;scope of a closure whose code may let its scope out;used by something not reckoned with | loop | convertResolvedMessages@67:36867 | `for (let i = 0;i < transformedMessages.length; i++) {` |
| 72004 | 446,373 | 7,141,968 | array | calls-only | one of several things a variable may hold (phi);passed to a known function that lets it out | generic | convertResolvedMessages@67:36867 | `const converted = unit(cache ? [sources[i]] : [], undefined, (out) => ` |
| 72008 | 446,373 | 14,283,936 | closure | calls-only | passed to a known function that lets it out | generic | convertResolvedMessages@67:36867 | `const converted = unit(cache ? [sources[i]] : [], undefined, (out) => ` |
| 54082 | 444,420 | 14,221,440 | object | returned | returned;one of several things a variable may hold (phi) | generic | getLastAssistantUsageInfo@49:11470 | `usageInfo = { usage: assistant.usage, index: i };` |
| 71998 | 242,752 | 3,884,032 | array | calls-only | one of several things a variable may hold (phi);passed to a known function that lets it out | generic | convertResolvedMessages@67:36867 | `const converted = unit(cache ? [sources[i]] : [], undefined, (out) => ` |
| 72002 | 242,752 | 7,768,064 | closure | calls-only | passed to a known function that lets it out | generic | convertResolvedMessages@67:36867 | `const converted = unit(cache ? [sources[i]] : [], undefined, (out) => ` |
| 72009 | 204,770 | 9,828,960 | environment | stored | STAYS: lent to what gives it back;one of several things a variable may hold (phi);scope of a closure whose code may let its scope out | generic | convertResolvedMessages@67:36867 | `} else if (msg.role === "toolResult") {` |
| 72018 | 204,770 | 6,552,640 | closure | calls-only | passed to a known function that lets it out | generic | convertResolvedMessages@67:36867 | `lastRole = unit(cache ? sources.slice(i, j) : [], unitExtra, (out) => ` |
| 136926 | 199,280 | 6,376,960 | object | returned | returned | - | generatorResume@345:10 | `` |
| 16312 | 199,143 | 9,558,864 | environment | stored | one of several things a variable may hold (phi);passed to what was read from a variable, not proven;scope of a closure or environment that escapes | - | push@7:2828 | `if (event.type === "text_delta" \|\| event.type === "thinking_delta") {` |
| 42344 | 144,171 | 6,920,208 | object | returned | returned | - | flushSseEvent@25:583 | `raw: state.raw` |
| 42345 | 144,171 | 2,306,736 | array | stored | stored in a property or an element | - | flushSseEvent@25:583 | `state.data = [];` |
| 42346 | 144,171 | 2,306,736 | array | stored | stored in a property or an element | - | flushSseEvent@25:583 | `state.raw = [];` |
| 71790 | 134,431 | 6,452,688 | object | calls-only | passed to what was read from a property | loop | @67:8085 | `partial: output` |
| 41260 | 57,607 | 1,843,424 | string | not-analyzed | - | - | fg@21:76841 | `return `${ansi}${text}\x1B[39m`;` |

