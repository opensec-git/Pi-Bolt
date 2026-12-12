## codemode

processes 4; heap bytes allocated (first VM of each process, cells and extra memory) 24,635,596; allocations made by compiled code 211,079 (8,401,844 bytes, 34.1% of the heap's bytes)

| class | allocations | share | bytes | share |
|---|---:|---:|---:|---:|
| stays | 1,105 | 0.5% | 35,472 | 0.4% |
| stays-past-phi | 936 | 0.4% | 34,496 | 0.4% |
| calls-only | 29,282 | 13.9% | 1,193,380 | 14.2% |
| returned | 12,125 | 5.7% | 521,184 | 6.2% |
| homed | 1,356 | 0.6% | 47,552 | 0.6% |
| stored | 112,097 | 53.1% | 4,349,596 | 51.8% |
| other | 20,400 | 9.7% | 1,149,760 | 13.7% |
| not-analyzed | 28,111 | 13.3% | 1,070,404 | 12.7% |
| elided | 2,091 | 1.0% | 0 | 0.0% |
| promoted | 36 | 0.0% | 0 | 0.0% |

frame-allocatable (stays or stays past a phi, size known when compiled): 1,932 (0.9%), 68,224 bytes

| kind | allocations | share | bytes | share |
|---|---:|---:|---:|---:|
| closure | 88,783 | 42.1% | 2,830,432 | 33.7% |
| object | 44,823 | 21.2% | 2,375,440 | 28.3% |
| environment | 33,309 | 15.8% | 2,167,536 | 25.8% |
| array | 26,344 | 12.5% | 423,728 | 5.0% |
| promise-or-generator | 9,876 | 4.7% | 470,656 | 5.6% |
| regexp | 2,340 | 1.1% | 74,880 | 0.9% |
| string | 1,548 | 0.7% | 49,536 | 0.6% |
| arguments | 516 | 0.2% | 9,636 | 0.1% |

| first reason | allocations | share |
|---|---:|---:|
| stored in a property or an element | 40,760 | 19.3% |
| part of an object or an array that is made | 20,688 | 9.8% |
| stored in a variable of an environment | 20,116 | 9.5% |
| scope of a closure or environment that escapes | 17,969 | 8.5% |
| one of several things a variable may hold (phi) | 12,597 | 6.0% |
| returned | 11,689 | 5.5% |
| (not analyzed: promise-or-generator) | 9,876 | 4.7% |
| passed to what was read from a property | 9,046 | 4.3% |
| yielded, awaited or kept by a generator | 8,416 | 4.0% |
| (not analyzed: array) | 8,113 | 3.8% |
| scope of a closure whose code may let its scope out | 7,664 | 3.6% |
| in a variable that a handler reads | 6,344 | 3.0% |
| passed to something else | 6,184 | 2.9% |
| (not analyzed: closure) | 4,260 | 2.0% |
| used by something not reckoned with | 3,312 | 1.6% |
| (not analyzed: object) | 2,787 | 1.3% |
| passed to a known function that lets it out | 2,500 | 1.2% |
| passed to what was read from a variable, not proven | 2,472 | 1.2% |
| (not analyzed: regexp) | 2,340 | 1.1% |
| passed in a call that takes a list, or constructs | 2,189 | 1.0% |
| passed in a tail call | 2,148 | 1.0% |
| (not analyzed: string) | 1,548 | 0.7% |
| STAYS: nothing but this code sees it | 1,485 | 0.7% |
| receiver of a call of what was read from it or another | 1,072 | 0.5% |
| passed to a function that was itself passed in | 620 | 0.3% |
| passed to one of the language's own functions | 544 | 0.3% |
| (not analyzed: arguments) | 516 | 0.2% |
| STAYS: lent to what gives it back | 144 | 0.1% |
| iterated or spread | 140 | 0.1% |
Loops with a narrowed bound or start: 1,796 narrowings compiled, 60 of them entered, 3,540 entries in all

| site | entries | code | text |
|---:|---:|---|---|
| 138640 | 432 | every@320:10 | `` |
| 138641 | 432 | every@320:10 | `` |
| 15538 | 240 | callFunctionRaw@4:44478 | `for (let i = 0;i < argc; i++) {` |
| 135869 | 208 | @227:926 | `` |
| 15286 | 192 | handleHostCall@4:29367 | `for (let i = 0;i < argc; i++) {` |
| 22330 | 172 | @19:1244430 | `for (let i = 0;i < list.length; i += 2)` |
| 20560 | 160 | snapshot@14:757 | `for (let i = 0;i < keys.length; i++) {` |
| 14333 | 144 | decodeWtf8@4:57936 | `for (let i = 0;i < bytes.length - 1; i++) {` |
| 15539 | 96 | callFunctionRaw@4:44478 | `for (let i = 0;i < argc; i++) {` |
| 131975 | 96 | unpackJSTransferables@191:8327 | `` |
| 138720 | 84 | map@358:10 | `` |
| 138722 | 84 | map@358:10 | `` |
| 138690 | 64 | from@340:10 | `` |
| 138691 | 64 | from@340:10 | `` |
| 130511 | 56 | removeListener@177:9752 | `` |


| site | count | bytes | kind | class | reasons | in | code | text |
|---:|---:|---:|---|---|---|---|---|---|
| 22333 | 6,172 | 296,256 | object | calls-only | one of several things a variable may hold (phi);passed to something else | generic | @19:1244430 | `entries.push({ provider, id: list[i], name: list[i + 1] });` |
| 133563 | 1,040 | 49,920 | environment | stored | part of an object or an array that is made;scope of a closure or environment that escapes | - | makeBitMapDescriptor@203:2178 | `` |
| 133564 | 1,040 | 33,280 | closure | stored | part of an object or an array that is made | - | makeBitMapDescriptor@203:2178 | `` |
| 133565 | 1,040 | 33,280 | closure | stored | part of an object or an array that is made | - | makeBitMapDescriptor@203:2178 | `` |
| 133566 | 1,040 | 49,920 | object | returned | returned | - | makeBitMapDescriptor@203:2178 | `` |
| 133346 | 988 | 47,424 | environment | stored | part of an object or an array that is made;scope of a closure or environment that escapes | - | makeBitMapDescriptor@202:2645 | `` |
| 133347 | 988 | 31,616 | closure | stored | part of an object or an array that is made | - | makeBitMapDescriptor@202:2645 | `` |
| 133348 | 988 | 31,616 | closure | stored | part of an object or an array that is made | - | makeBitMapDescriptor@202:2645 | `` |
| 133349 | 988 | 47,424 | object | returned | returned | - | makeBitMapDescriptor@202:2645 | `` |
| 34781 | 880 | 28,160 | object | returned | returned | - | @19:1536864 | `  try {` |
| 130477 | 836 | 13,376 | array | calls-only | passed in a call that takes a list, or constructs;passed in a tail call | loop | emit@177:4121 | `` |
| 6062 | 828 | 39,744 | object | calls-only | passed to what was read from a variable, not proven | loop | @0:1409 | `set: __exportSetter.bind(all, name)` |
| 15656 | 823 | 52,672 | object | not-analyzed | - | - | JSValueHandle@4:60061 | `}` |
| 6065 | 720 | 23,040 | object | calls-only | passed to what was read from a variable, not proven | loop | @0:343 | `get: __accessProp.bind(mod, key),` |
| 6056 | 696 | 33,408 | environment | stored | returned;scope of a closure or environment that escapes | - | @0:1186 | `` |

## headless

processes 3; heap bytes allocated (first VM of each process, cells and extra memory) 29,644,560; allocations made by compiled code 114,129 (4,365,663 bytes, 14.7% of the heap's bytes)

| class | allocations | share | bytes | share |
|---|---:|---:|---:|---:|
| stays | 342 | 0.3% | 12,144 | 0.3% |
| stays-past-phi | 666 | 0.6% | 23,184 | 0.5% |
| calls-only | 19,909 | 17.4% | 819,275 | 18.8% |
| returned | 11,167 | 9.8% | 419,120 | 9.6% |
| homed | 639 | 0.6% | 23,040 | 0.5% |
| stored | 46,906 | 41.1% | 1,763,089 | 40.4% |
| other | 13,163 | 11.5% | 625,888 | 14.3% |
| not-analyzed | 18,697 | 16.4% | 679,923 | 15.6% |
| elided | 1,101 | 1.0% | 0 | 0.0% |
| promoted | 63 | 0.1% | 0 | 0.0% |

frame-allocatable (stays or stays past a phi, size known when compiled): 1,005 (0.9%), 35,280 bytes

| kind | allocations | share | bytes | share |
|---|---:|---:|---:|---:|
| closure | 32,047 | 28.1% | 1,018,784 | 23.3% |
| object | 29,630 | 26.0% | 1,426,924 | 32.7% |
| array | 20,373 | 17.9% | 335,424 | 7.7% |
| environment | 20,360 | 17.8% | 1,148,544 | 26.3% |
| promise-or-generator | 7,201 | 6.3% | 343,872 | 7.9% |
| string | 1,437 | 1.3% | 45,984 | 1.1% |
| regexp | 1,290 | 1.1% | 41,280 | 0.9% |
| arguments | 315 | 0.3% | 4,851 | 0.1% |

| first reason | allocations | share |
|---|---:|---:|
| stored in a property or an element | 17,247 | 15.1% |
| scope of a closure or environment that escapes | 10,857 | 9.5% |
| returned | 10,708 | 9.4% |
| one of several things a variable may hold (phi) | 9,102 | 8.0% |
| part of an object or an array that is made | 7,962 | 7.0% |
| (not analyzed: promise-or-generator) | 7,201 | 6.3% |
| yielded, awaited or kept by a generator | 6,185 | 5.4% |
| stored in a variable of an environment | 5,652 | 5.0% |
| (not analyzed: array) | 5,598 | 4.9% |
| passed to what was read from a property | 5,278 | 4.6% |
| scope of a closure whose code may let its scope out | 4,807 | 4.2% |
| in a variable that a handler reads | 3,417 | 3.0% |
| (not analyzed: closure) | 2,640 | 2.3% |
| passed to something else | 2,370 | 2.1% |
| passed to a known function that lets it out | 2,064 | 1.8% |
| passed to what was read from a variable, not proven | 1,653 | 1.4% |
| (not analyzed: string) | 1,437 | 1.3% |
| used by something not reckoned with | 1,365 | 1.2% |
| (not analyzed: regexp) | 1,290 | 1.1% |
| passed in a call that takes a list, or constructs | 1,257 | 1.1% |
| (not analyzed: object) | 1,017 | 0.9% |
| passed in a tail call | 945 | 0.8% |
| receiver of a call of what was read from it or another | 666 | 0.6% |
| passed to a function that was itself passed in | 513 | 0.4% |
| STAYS: nothing but this code sees it | 438 | 0.4% |
| passed to one of the language's own functions | 426 | 0.4% |
| (not analyzed: arguments) | 315 | 0.3% |
| STAYS: lent to what gives it back | 165 | 0.1% |
| iterated or spread | 78 | 0.1% |
Loops with a narrowed bound or start: 1,796 narrowings compiled, 51 of them entered, 1,476 entries in all

| site | entries | code | text |
|---:|---:|---|---|
| 22330 | 129 | @19:1244430 | `for (let i = 0;i < list.length; i += 2)` |
| 138664 | 117 | flatIntoArray@332:10 | `` |
| 138665 | 117 | flatIntoArray@332:10 | `` |
| 45098 | 108 | sameArray@26:472271 | `for (let i = 0;i < left.length; i++)` |
| 138673 | 63 | flatIntoArrayWithCallback@333:10 | `` |
| 138674 | 63 | flatIntoArrayWithCallback@333:10 | `` |
| 20560 | 57 | snapshot@14:757 | `for (let i = 0;i < keys.length; i++) {` |
| 20561 | 54 | matches@14:1822 | `for (const key in record) {` |
| 46532 | 48 | startsWithAscii@26:382365 | `for (let index = 0;index < text.length; index++) {` |
| 138690 | 48 | from@340:10 | `` |
| 138691 | 48 | from@340:10 | `` |
| 20455 | 36 | IsMinLength3@11:3908 | `if (value.length < minLength)` |
| 20456 | 36 | IsMinLength3@11:3908 | `if (value.length < minLength)` |
| 138720 | 33 | map@358:10 | `` |
| 138722 | 33 | map@358:10 | `` |


| site | count | bytes | kind | class | reasons | in | code | text |
|---:|---:|---:|---|---|---|---|---|---|
| 22333 | 4,629 | 222,192 | object | calls-only | one of several things a variable may hold (phi);passed to something else | generic | @19:1244430 | `entries.push({ provider, id: list[i], name: list[i + 1] });` |
| 138693 | 2,587 | 82,784 | object | returned | returned | - | generatorResume@345:10 | `` |
| 16147 | 2,427 | 116,496 | environment | stored | one of several things a variable may hold (phi);passed to what was read from a variable, not proven;scope of a closure or environment that escapes | - | push@7:2828 | `if (event.type === "text_delta" \|\| event.type === "thinking_delta") {` |
| 42687 | 1,935 | 92,880 | object | returned | returned | - | flushSseEvent@25:583 | `raw: state.raw` |
| 42688 | 1,935 | 30,960 | array | stored | stored in a property or an element | - | flushSseEvent@25:583 | `state.data = [];` |
| 42689 | 1,935 | 30,960 | array | stored | stored in a property or an element | - | flushSseEvent@25:583 | `state.raw = [];` |
| 72894 | 1,803 | 86,544 | object | calls-only | passed to what was read from a property | loop | @67:8085 | `partial: output` |
| 34781 | 660 | 21,120 | object | returned | returned | - | @19:1536864 | `  try {` |
| 6062 | 621 | 29,808 | object | calls-only | passed to what was read from a variable, not proven | loop | @0:1409 | `set: __exportSetter.bind(all, name)` |
| 6065 | 540 | 17,280 | object | calls-only | passed to what was read from a variable, not proven | loop | @0:343 | `get: __accessProp.bind(mod, key),` |
| 6056 | 522 | 25,056 | environment | stored | returned;scope of a closure or environment that escapes | - | @0:1186 | `` |
| 6057 | 522 | 16,704 | closure | returned | returned | - | @0:1186 | `` |
| 22331 | 477 | 22,896 | object | calls-only | one of several things a variable may hold (phi);passed to what was read from a property;passed to something else | loop | @19:1244430 | `entries.push({ provider, id: list[i], name: list[i + 1] });` |
| 68233 | 402 | 12,864 | object | not-analyzed | - | - | APIResource@63:145801 | `this._client = client;` |
| 19166 | 360 | 23,040 | environment | other | passed in a tail call;scope of a closure or environment that escapes;used by something not reckoned with | - | @10:202547 | `var multiply = (m, [x, y, z]) => m.map((row) => row[0] * x + row[1] * ` |

## interactive

processes 3; heap bytes allocated (first VM of each process, cells and extra memory) 131,812,756; allocations made by compiled code 391,832 (13,456,255 bytes, 10.2% of the heap's bytes)

| class | allocations | share | bytes | share |
|---|---:|---:|---:|---:|
| stays | 960 | 0.2% | 32,592 | 0.2% |
| stays-past-phi | 1,169 | 0.3% | 51,424 | 0.4% |
| calls-only | 62,460 | 15.9% | 2,395,595 | 17.8% |
| returned | 47,231 | 12.1% | 1,874,640 | 13.9% |
| homed | 3,114 | 0.8% | 96,192 | 0.7% |
| stored | 134,907 | 34.4% | 4,814,081 | 35.8% |
| other | 43,378 | 11.1% | 2,120,384 | 15.8% |
| not-analyzed | 54,080 | 13.8% | 2,071,347 | 15.4% |
| elided | 3,076 | 0.8% | 0 | 0.0% |
| promoted | 378 | 0.1% | 0 | 0.0% |

frame-allocatable (stays or stays past a phi, size known when compiled): 2,126 (0.5%), 83,968 bytes

| kind | allocations | share | bytes | share |
|---|---:|---:|---:|---:|
| object | 95,046 | 24.3% | 4,595,852 | 34.2% |
| array | 79,954 | 20.4% | 1,304,304 | 9.7% |
| environment | 78,740 | 20.1% | 4,214,624 | 31.3% |
| closure | 62,673 | 16.0% | 1,987,776 | 14.8% |
| promise-or-generator | 16,790 | 4.3% | 798,288 | 5.9% |
| string | 12,156 | 3.1% | 388,896 | 2.9% |
| regexp | 5,052 | 1.3% | 161,664 | 1.2% |
| arguments | 342 | 0.1% | 4,851 | 0.0% |

| first reason | allocations | share |
|---|---:|---:|
| stored in a property or an element | 48,340 | 12.3% |
| scope of a closure or environment that escapes | 45,282 | 11.6% |
| returned | 43,968 | 11.2% |
| one of several things a variable may hold (phi) | 25,512 | 6.5% |
| passed to what was read from a property | 20,817 | 5.3% |
| in a variable that a handler reads | 18,787 | 4.8% |
| part of an object or an array that is made | 17,615 | 4.5% |
| (not analyzed: promise-or-generator) | 16,790 | 4.3% |
| yielded, awaited or kept by a generator | 14,197 | 3.6% |
| (not analyzed: array) | 13,397 | 3.4% |
| scope of a closure whose code may let its scope out | 12,485 | 3.2% |
| (not analyzed: string) | 12,156 | 3.1% |
| stored in a variable of an environment | 10,776 | 2.8% |
| passed to something else | 7,158 | 1.8% |
| passed to a known function that lets it out | 5,652 | 1.4% |
| (not analyzed: regexp) | 5,052 | 1.3% |
| passed in a tail call | 4,734 | 1.2% |
| (not analyzed: object) | 4,704 | 1.2% |
| receiver of a call of what was read from it or another | 4,294 | 1.1% |
| passed in a call that takes a list, or constructs | 4,148 | 1.1% |
| (not analyzed: closure) | 3,780 | 1.0% |
| passed to what was read from a variable, not proven | 3,569 | 0.9% |
| passed to a function that was itself passed in | 2,529 | 0.6% |
| used by something not reckoned with | 2,289 | 0.6% |
| STAYS: nothing but this code sees it | 1,093 | 0.3% |
| passed to one of the language's own functions | 822 | 0.2% |
| (not analyzed: arguments) | 342 | 0.1% |
| STAYS: lent to what gives it back | 303 | 0.1% |
| iterated or spread | 162 | 0.0% |
Loops with a narrowed bound or start: 1,796 narrowings compiled, 131 of them entered, 41,079 entries in all

| site | entries | code | text |
|---:|---:|---|---|
| 18013 | 5,009 | ansiCodeLength@10:140349 | `for (let j = pos + 2;j < str.length; j++) {` |
| 19541 | 2,323 | renderLiveChildren@10:294739 | `for (let j = Math.max(0, changeAt - before.offsets[i]);j < lines.length; j++)` |
| 17904 | 2,190 | renderLayoutFrame@10:647166 | `for (let row = 0;row < safeHeight; row++)` |
| 17577 | 2,148 | paintBox@10:644896 | `for (let row = firstRow;row < lastRow; row++) {` |
| 17579 | 2,148 | paintBox@10:644896 | `for (let row = firstRow;row < lastRow; row++) {` |
| 19322 | 1,607 | applyLineResets@10:334632 | `for (let i = 0;i < lines.length; i++) {` |
| 64745 | 1,587 | sameSources@51:1211 | `for (let i = 0;i < a.length; i++) {` |
| 64834 | 1,587 | unit@51:3771 | `for (let i = 0;i < entry.items.length; i++)` |
| 19529 | 1,480 | renderLiveChildren@10:294739 | `for (let i = tail;i < count; i++) {` |
| 19530 | 1,480 | renderLiveChildren@10:294739 | `for (let i = tail;i < count; i++) {` |
| 84177 | 1,230 | followTexts@97:69155 | `for (let i = 0;i < content.length; i++) {` |
| 20717 | 750 | jsonBodyParts@14:7540 | `for (let j = 1;j < encoded.length; j++)` |
| 72450 | 750 | convertResolvedMessages@67:36867 | `while (j < transformedMessages.length && transformedMessages[j].role === "toolResult")` |
| 19539 | 682 | renderLiveChildren@10:294739 | `for (let i = firstChanged;i < count; i++) {` |
| 19540 | 682 | renderLiveChildren@10:294739 | `for (let i = firstChanged;i < count; i++) {` |


| site | count | bytes | kind | class | reasons | in | code | text |
|---:|---:|---:|---|---|---|---|---|---|
| 138693 | 13,094 | 419,008 | object | returned | returned | - | generatorResume@345:10 | `` |
| 16147 | 12,585 | 604,080 | environment | stored | one of several things a variable may hold (phi);passed to what was read from a variable, not proven;scope of a closure or environment that escapes | - | push@7:2828 | `if (event.type === "text_delta" \|\| event.type === "thinking_delta") {` |
| 42687 | 9,675 | 464,400 | object | returned | returned | - | flushSseEvent@25:583 | `raw: state.raw` |
| 42688 | 9,675 | 154,800 | array | stored | stored in a property or an element | - | flushSseEvent@25:583 | `state.data = [];` |
| 42689 | 9,675 | 154,800 | array | stored | stored in a property or an element | - | flushSseEvent@25:583 | `state.raw = [];` |
| 72894 | 9,015 | 432,720 | object | calls-only | passed to what was read from a property | loop | @67:8085 | `partial: output` |
| 18013 | 5,009 | 0 | loop-bound | loop-bound | - | loop | ansiCodeLength@10:140349 | `for (let j = pos + 2;j < str.length; j++) {` |
| 22333 | 4,629 | 222,192 | object | calls-only | one of several things a variable may hold (phi);passed to something else | generic | @19:1244430 | `entries.push({ provider, id: list[i], name: list[i + 1] });` |
| 19541 | 2,323 | 0 | loop-bound | loop-bound | - | loop | renderLiveChildren@10:294739 | `for (let j = Math.max(0, changeAt - before.offsets[i]);j < lines.lengt` |
| 17904 | 2,190 | 0 | loop-bound | loop-bound | - | loop | renderLayoutFrame@10:647166 | `for (let row = 0;row < safeHeight; row++)` |
| 17577 | 2,148 | 0 | loop-bound | loop-bound | - | loop | paintBox@10:644896 | `for (let row = firstRow;row < lastRow; row++) {` |
| 17579 | 2,148 | 0 | loop-bound | loop-bound | - | loop | paintBox@10:644896 | `for (let row = firstRow;row < lastRow; row++) {` |
| 54690 | 1,950 | 93,600 | environment | other | one of several things a variable may hold (phi);in a variable that a handler reads;passed to what was read from a property;passed in a tail call;scope of a closure or environment that escapes;used by something not reckoned with | - | @49:20230 | `const msg = source.content == null ? { ...source, content: [] } : sour` |
| 72373 | 1,950 | 93,600 | environment | other | STAYS: lent to what gives it back;one of several things a variable may hold (phi);scope of a closure or environment that escapes;scope of a closure whose code may let its scope out;used by something not reckoned with | loop | convertResolvedMessages@67:36867 | `for (let i = 0;i < transformedMessages.length; i++) {` |
| 18016 | 1,831 | 87,888 | environment | other | passed to what was read from a property;scope of a closure or environment that escapes;used by something not reckoned with | - | setRenderOwner@10:287027 | `const owners = liveRenderOwners(child);` |

## long60k

processes 1; heap bytes allocated (first VM of each process, cells and extra memory) 171,651,205; allocations made by compiled code 2,088,790 (52,123,917 bytes, 30.4% of the heap's bytes)

| class | allocations | share | bytes | share |
|---|---:|---:|---:|---:|
| stays | 17,582 | 0.8% | 546,976 | 1.0% |
| stays-past-phi | 3,616 | 0.2% | 103,168 | 0.2% |
| calls-only | 264,789 | 12.7% | 8,938,121 | 17.1% |
| returned | 148,451 | 7.1% | 7,266,160 | 13.9% |
| homed | 27,176 | 1.3% | 692,128 | 1.3% |
| stored | 374,894 | 17.9% | 13,166,411 | 25.3% |
| other | 325,952 | 15.6% | 15,152,528 | 29.1% |
| not-analyzed | 208,308 | 10.0% | 6,258,425 | 12.0% |
| elided | 3,499 | 0.2% | 0 | 0.0% |
| promoted | 14 | 0.0% | 0 | 0.0% |

frame-allocatable (stays or stays past a phi, size known when compiled): 19,302 (0.9%), 619,808 bytes

| kind | allocations | share | bytes | share |
|---|---:|---:|---:|---:|
| object | 425,552 | 20.4% | 19,300,196 | 37.0% |
| environment | 383,712 | 18.4% | 19,269,696 | 37.0% |
| array | 286,389 | 13.7% | 4,576,128 | 8.8% |
| closure | 135,607 | 6.5% | 4,336,832 | 8.3% |
| string | 111,845 | 5.4% | 3,576,472 | 6.9% |
| regexp | 24,241 | 1.2% | 775,712 | 1.5% |
| promise-or-generator | 6,821 | 0.3% | 287,264 | 0.6% |
| arguments | 114 | 0.0% | 1,617 | 0.0% |

| first reason | allocations | share |
|---|---:|---:|
| scope of a closure or environment that escapes | 273,148 | 13.1% |
| returned | 124,414 | 6.0% |
| one of several things a variable may hold (phi) | 112,370 | 5.4% |
| (not analyzed: string) | 111,845 | 5.4% |
| part of an object or an array that is made | 107,217 | 5.1% |
| in a variable that a handler reads | 105,257 | 5.0% |
| passed to what was read from a property | 96,793 | 4.6% |
| stored in a variable of an environment | 72,290 | 3.5% |
| stored in a property or an element | 72,194 | 3.5% |
| (not analyzed: array) | 44,854 | 2.1% |
| passed to something else | 43,305 | 2.1% |
| passed to what was read from a variable, not proven | 27,489 | 1.3% |
| receiver of a call of what was read from it or another | 24,565 | 1.2% |
| (not analyzed: regexp) | 24,241 | 1.2% |
| (not analyzed: object) | 22,946 | 1.1% |
| passed to one of the language's own functions | 19,339 | 0.9% |
| scope of a closure whose code may let its scope out | 18,354 | 0.9% |
| passed in a call that takes a list, or constructs | 17,618 | 0.8% |
| passed to a known function that lets it out | 16,002 | 0.8% |
| passed to a function that was itself passed in | 15,391 | 0.7% |
| (not analyzed: promise-or-generator) | 6,821 | 0.3% |
| yielded, awaited or kept by a generator | 6,593 | 0.3% |
| passed in a tail call | 3,805 | 0.2% |
| STAYS: nothing but this code sees it | 3,020 | 0.1% |
| used by something not reckoned with | 2,289 | 0.1% |
| STAYS: lent to what gives it back | 1,064 | 0.1% |
| (not analyzed: closure) | 872 | 0.0% |
| (not analyzed: arguments) | 114 | 0.0% |
| iterated or spread | 71 | 0.0% |
Loops with a narrowed bound or start: 1,796 narrowings compiled, 130 of them entered, 714,509 entries in all

| site | entries | code | text |
|---:|---:|---|---|
| 17577 | 119,742 | paintBox@10:644896 | `for (let row = firstRow;row < lastRow; row++) {` |
| 17579 | 119,742 | paintBox@10:644896 | `for (let row = firstRow;row < lastRow; row++) {` |
| 17904 | 112,631 | renderLayoutFrame@10:647166 | `for (let row = 0;row < safeHeight; row++)` |
| 18013 | 89,386 | ansiCodeLength@10:140349 | `for (let j = pos + 2;j < str.length; j++) {` |
| 19519 | 15,024 | renderLiveChildren@10:294739 | `for (let i = 0;i < again.length; i++) {` |
| 41482 | 12,527 | getActiveFormatter@21:25798 | `for (let i = scopes.length - 1;i >= 0; i--) {` |
| 19205 | 12,513 | changedSince@10:282693 | `for (let i = this.starts.length - changes;i < this.starts.length; i++)` |
| 19964 | 10,948 | renderInlineTokens@10:559616 | `for (let i = 0;i < tokens.length; i++) {` |
| 19541 | 10,825 | renderLiveChildren@10:294739 | `for (let j = Math.max(0, changeAt - before.offsets[i]);j < lines.length; j++)` |
| 19539 | 10,673 | renderLiveChildren@10:294739 | `for (let i = firstChanged;i < count; i++) {` |
| 19540 | 10,673 | renderLiveChildren@10:294739 | `for (let i = firstChanged;i < count; i++) {` |
| 138678 | 10,351 | forEach@336:10 | `` |
| 138679 | 10,351 | forEach@336:10 | `` |
| 19514 | 10,012 | renderLiveChildren@10:294739 | `for (let i = 0;i < changed.length; i++) {` |
| 19322 | 8,328 | applyLineResets@10:334632 | `for (let i = 0;i < lines.length; i++) {` |


| site | count | bytes | kind | class | reasons | in | code | text |
|---:|---:|---:|---|---|---|---|---|---|
| 17577 | 119,742 | 0 | loop-bound | loop-bound | - | loop | paintBox@10:644896 | `for (let row = firstRow;row < lastRow; row++) {` |
| 17579 | 119,742 | 0 | loop-bound | loop-bound | - | loop | paintBox@10:644896 | `for (let row = firstRow;row < lastRow; row++) {` |
| 17904 | 112,631 | 0 | loop-bound | loop-bound | - | loop | renderLayoutFrame@10:647166 | `for (let row = 0;row < safeHeight; row++)` |
| 18013 | 89,386 | 0 | loop-bound | loop-bound | - | loop | ansiCodeLength@10:140349 | `for (let j = pos + 2;j < str.length; j++) {` |
| 35307 | 39,106 | 1,877,088 | environment | other | passed to what was read from a property;scope of a closure or environment that escapes;used by something not reckoned with | - | getMatcher@20:13803 | `if (this.multiRegexes[index])` |
| 41601 | 38,043 | 1,217,376 | string | not-analyzed | - | - | fg@21:76841 | `return `${ansi}${text}\x1B[39m`;` |
| 18070 | 27,588 | 1,324,224 | object | returned | returned | - | intersect@10:634839 | `return { x, y, width: Math.max(0, right - x), height: Math.max(0, bott` |
| 19506 | 25,093 | 1,204,464 | environment | other | STAYS: lent to what gives it back;one of several things a variable may hold (phi);in a variable that a handler reads;passed to what was read from a property;scope of a closure or environment that escapes;used by something not reckoned with | loop | renderLiveChildren@10:294739 | `this.changeReported = false;` |
| 19513 | 25,093 | 401,488 | array | stored | stored in a variable of an environment | loop | renderLiveChildren@10:294739 | `again = [];` |
| 17915 | 25,080 | 1,203,840 | environment | other | passed to what was read from a property;scope of a closure or environment that escapes;used by something not reckoned with | loop | layoutComponent@10:636663 | `const safeWidth = Math.max(1, Math.floor(width));` |
| 17916 | 25,080 | 1,203,840 | environment | other | STAYS: lent to what gives it back;passed to what was read from a property;scope of a closure or environment that escapes;used by something not reckoned with | loop | layoutComponent@10:636663 | `const safeWidth = Math.max(1, Math.floor(width));` |
| 41433 | 21,385 | 1,026,480 | environment | other | passed to what was read from a property;passed to what was read from a variable, not proven;scope of a closure or environment that escapes;used by something not reckoned with | - | @21:29990 | `if (!textBuffer)` |
| 41302 | 20,516 | 656,512 | string | not-analyzed | - | - | spanClass@21:27832 | `return node.sublanguage ? node.kind : `${classPrefix}${node.kind}`;` |
| 35356 | 19,198 | 614,336 | object | not-analyzed | - | - | Response@20:875 | `if (mode.data === undefined)` |
| 35461 | 19,198 | 614,336 | object | stored | part of an object or an array that is made | - | startNewMode@20:28361 | `top = Object.create(mode, { parent: { value: top } });` |

## replay101

processes 2; heap bytes allocated (first VM of each process, cells and extra memory) 12,752,992,542; allocations made by compiled code 8,332,765 (244,649,690 bytes, 1.9% of the heap's bytes)

| class | allocations | share | bytes | share |
|---|---:|---:|---:|---:|
| stays | 7,524 | 0.1% | 226,656 | 0.1% |
| stays-past-phi | 7,162 | 0.1% | 386,080 | 0.2% |
| calls-only | 1,880,584 | 22.6% | 58,256,482 | 23.8% |
| returned | 803,185 | 9.6% | 30,360,848 | 12.4% |
| homed | 33,123 | 0.4% | 1,058,512 | 0.4% |
| stored | 1,449,815 | 17.4% | 53,383,894 | 21.8% |
| other | 1,678,491 | 20.1% | 81,607,104 | 33.4% |
| not-analyzed | 491,849 | 5.9% | 19,370,114 | 7.9% |
| elided | 29,690 | 0.4% | 0 | 0.0% |
| promoted | 5,052 | 0.1% | 0 | 0.0% |

frame-allocatable (stays or stays past a phi, size known when compiled): 14,684 (0.2%), 612,704 bytes

| kind | allocations | share | bytes | share |
|---|---:|---:|---:|---:|
| environment | 2,304,384 | 27.7% | 115,131,280 | 47.1% |
| closure | 1,410,848 | 16.9% | 44,975,552 | 18.4% |
| object | 1,201,931 | 14.4% | 53,360,696 | 21.8% |
| array | 1,142,746 | 13.7% | 18,223,104 | 7.4% |
| promise-or-generator | 163,337 | 2.0% | 7,739,856 | 3.2% |
| string | 124,380 | 1.5% | 3,980,096 | 1.6% |
| regexp | 38,621 | 0.5% | 1,235,872 | 0.5% |
| arguments | 228 | 0.0% | 3,234 | 0.0% |

| first reason | allocations | share |
|---|---:|---:|
| one of several things a variable may hold (phi) | 924,816 | 11.1% |
| scope of a closure or environment that escapes | 768,455 | 9.2% |
| in a variable that a handler reads | 711,664 | 8.5% |
| scope of a closure whose code may let its scope out | 607,059 | 7.3% |
| passed to a known function that lets it out | 538,546 | 6.5% |
| returned | 518,621 | 6.2% |
| passed to what was read from a property | 492,684 | 5.9% |
| stored in a property or an element | 441,320 | 5.3% |
| passed in a tail call | 294,509 | 3.5% |
| (not analyzed: promise-or-generator) | 163,337 | 2.0% |
| yielded, awaited or kept by a generator | 136,920 | 1.6% |
| (not analyzed: string) | 124,380 | 1.5% |
| part of an object or an array that is made | 119,720 | 1.4% |
| (not analyzed: array) | 114,341 | 1.4% |
| stored in a variable of an environment | 83,340 | 1.0% |
| (not analyzed: object) | 51,720 | 0.6% |
| receiver of a call of what was read from it or another | 49,149 | 0.6% |
| passed to something else | 48,141 | 0.6% |
| passed in a call that takes a list, or constructs | 46,434 | 0.6% |
| (not analyzed: regexp) | 38,621 | 0.5% |
| passed to a function that was itself passed in | 34,358 | 0.4% |
| passed to what was read from a variable, not proven | 30,823 | 0.4% |
| (not analyzed: closure) | 18,072 | 0.2% |
| STAYS: nothing but this code sees it | 10,349 | 0.1% |
| used by something not reckoned with | 10,166 | 0.1% |
| passed to one of the language's own functions | 6,308 | 0.1% |
| iterated or spread | 1,260 | 0.0% |
| STAYS: lent to what gives it back | 1,134 | 0.0% |
| (not analyzed: arguments) | 228 | 0.0% |
Loops with a narrowed bound or start: 1,796 narrowings compiled, 130 of them entered, 1,946,290 entries in all

| site | entries | code | text |
|---:|---:|---|---|
| 64745 | 506,018 | sameSources@51:1211 | `for (let i = 0;i < a.length; i++) {` |
| 64834 | 506,018 | unit@51:3771 | `for (let i = 0;i < entry.items.length; i++)` |
| 20717 | 204,020 | jsonBodyParts@14:7540 | `for (let j = 1;j < encoded.length; j++)` |
| 72450 | 204,020 | convertResolvedMessages@67:36867 | `while (j < transformedMessages.length && transformedMessages[j].role === "toolResult")` |
| 18013 | 59,988 | ansiCodeLength@10:140349 | `for (let j = pos + 2;j < str.length; j++) {` |
| 17577 | 41,584 | paintBox@10:644896 | `for (let row = firstRow;row < lastRow; row++) {` |
| 17579 | 41,584 | paintBox@10:644896 | `for (let row = firstRow;row < lastRow; row++) {` |
| 19541 | 39,781 | renderLiveChildren@10:294739 | `for (let j = Math.max(0, changeAt - before.offsets[i]);j < lines.length; j++)` |
| 17904 | 38,509 | renderLayoutFrame@10:647166 | `for (let row = 0;row < safeHeight; row++)` |
| 19529 | 24,475 | renderLiveChildren@10:294739 | `for (let i = tail;i < count; i++) {` |
| 19530 | 24,475 | renderLiveChildren@10:294739 | `for (let i = tail;i < count; i++) {` |
| 19322 | 20,757 | applyLineResets@10:334632 | `for (let i = 0;i < lines.length; i++) {` |
| 84177 | 16,564 | followTexts@97:69155 | `for (let i = 0;i < content.length; i++) {` |
| 19539 | 9,429 | renderLiveChildren@10:294739 | `for (let i = firstChanged;i < count; i++) {` |
| 19540 | 9,429 | renderLiveChildren@10:294739 | `for (let i = firstChanged;i < count; i++) {` |


| site | count | bytes | kind | class | reasons | in | code | text |
|---:|---:|---:|---|---|---|---|---|---|
| 54690 | 511,060 | 24,530,880 | environment | other | one of several things a variable may hold (phi);in a variable that a handler reads;passed to what was read from a property;passed in a tail call;scope of a closure or environment that escapes;used by something not reckoned with | - | @49:20230 | `const msg = source.content == null ? { ...source, content: [] } : sour` |
| 72373 | 511,060 | 24,530,880 | environment | other | STAYS: lent to what gives it back;one of several things a variable may hold (phi);scope of a closure or environment that escapes;scope of a closure whose code may let its scope out;used by something not reckoned with | loop | convertResolvedMessages@67:36867 | `for (let i = 0;i < transformedMessages.length; i++) {` |
| 64745 | 506,018 | 0 | loop-bound | loop-bound | - | loop | sameSources@51:1211 | `for (let i = 0;i < a.length; i++) {` |
| 64834 | 506,018 | 0 | loop-bound | loop-bound | - | loop | unit@51:3771 | `for (let i = 0;i < entry.items.length; i++)` |
| 54638 | 254,520 | 8,144,640 | object | returned | returned;one of several things a variable may hold (phi) | generic | getLastAssistantUsageInfo@49:11470 | `usageInfo = { usage: assistant.usage, index: i };` |
| 54696 | 254,520 | 8,144,640 | closure | calls-only | passed to what was read from a property | - | @49:20230 | `const result = cache ? cache.derive(source, "", () => transformAssista` |
| 72446 | 254,520 | 4,072,320 | array | calls-only | one of several things a variable may hold (phi);passed to a known function that lets it out | generic | convertResolvedMessages@67:36867 | `const converted = unit(cache ? [sources[i]] : [], undefined, (out) => ` |
| 72448 | 254,520 | 8,144,640 | closure | calls-only | passed to a known function that lets it out | generic | convertResolvedMessages@67:36867 | `const converted = unit(cache ? [sources[i]] : [], undefined, (out) => ` |
| 20717 | 204,020 | 0 | loop-bound | loop-bound | - | loop | jsonBodyParts@14:7540 | `for (let j = 1;j < encoded.length; j++)` |
| 54694 | 204,020 | 9,792,960 | environment | other | passed in a tail call;scope of a closure or environment that escapes;used by something not reckoned with | - | @49:20230 | `if (msg.role === "toolResult") {` |
| 54695 | 204,020 | 6,528,640 | closure | calls-only | passed in a tail call | - | @49:20230 | `return msg;` |
| 72449 | 204,020 | 9,792,960 | environment | stored | STAYS: lent to what gives it back;one of several things a variable may hold (phi);scope of a closure whose code may let its scope out | generic | convertResolvedMessages@67:36867 | `} else if (msg.role === "toolResult") {` |
| 72450 | 204,020 | 0 | loop-bound | loop-bound | - | loop | convertResolvedMessages@67:36867 | `while (j < transformedMessages.length && transformedMessages[j].role =` |
| 72454 | 204,020 | 6,528,640 | closure | calls-only | passed to a known function that lets it out | generic | convertResolvedMessages@67:36867 | `lastRole = unit(cache ? sources.slice(i, j) : [], unitExtra, (out) => ` |
| 138693 | 176,809 | 5,657,888 | object | returned | returned | - | generatorResume@345:10 | `` |

## restored6000

processes 1; heap bytes allocated (first VM of each process, cells and extra memory) 261,504,863; allocations made by compiled code 3,223,034 (88,150,917 bytes, 33.7% of the heap's bytes)

| class | allocations | share | bytes | share |
|---|---:|---:|---:|---:|
| stays | 288 | 0.0% | 8,688 | 0.0% |
| stays-past-phi | 214 | 0.0% | 7,344 | 0.0% |
| calls-only | 1,039,659 | 32.3% | 27,776,681 | 31.5% |
| returned | 225,479 | 7.0% | 7,235,632 | 8.2% |
| homed | 1,410 | 0.0% | 54,624 | 0.1% |
| stored | 79,758 | 2.5% | 2,771,019 | 3.1% |
| other | 990,502 | 30.7% | 47,799,936 | 54.2% |
| not-analyzed | 102,716 | 3.2% | 2,496,993 | 2.8% |
| elided | 1,619 | 0.1% | 0 | 0.0% |
| promoted | 567 | 0.0% | 0 | 0.0% |

frame-allocatable (stays or stays past a phi, size known when compiled): 501 (0.0%), 16,016 bytes

| kind | allocations | share | bytes | share |
|---|---:|---:|---:|---:|
| environment | 1,008,210 | 31.3% | 48,856,912 | 55.4% |
| closure | 605,442 | 18.8% | 19,354,400 | 22.0% |
| array | 505,965 | 15.7% | 8,119,840 | 9.2% |
| object | 296,312 | 9.2% | 10,792,468 | 12.2% |
| promise-or-generator | 13,336 | 0.4% | 614,896 | 0.7% |
| string | 11,738 | 0.4% | 375,616 | 0.4% |
| regexp | 1,099 | 0.0% | 35,168 | 0.0% |
| arguments | 110 | 0.0% | 1,617 | 0.0% |

| first reason | allocations | share |
|---|---:|---:|
| one of several things a variable may hold (phi) | 587,561 | 18.2% |
| scope of a closure whose code may let its scope out | 388,791 | 12.1% |
| in a variable that a handler reads | 388,055 | 12.0% |
| passed to a known function that lets it out | 383,551 | 11.9% |
| passed to what was read from a property | 236,711 | 7.3% |
| scope of a closure or environment that escapes | 228,904 | 7.1% |
| (not analyzed: array) | 67,758 | 2.1% |
| returned | 34,125 | 1.1% |
| stored in a property or an element | 30,345 | 0.9% |
| (not analyzed: promise-or-generator) | 13,336 | 0.4% |
| (not analyzed: string) | 11,738 | 0.4% |
| passed to a function that was itself passed in | 10,411 | 0.3% |
| yielded, awaited or kept by a generator | 10,233 | 0.3% |
| stored in a variable of an environment | 9,795 | 0.3% |
| passed in a call that takes a list, or constructs | 9,277 | 0.3% |
| (not analyzed: object) | 7,603 | 0.2% |
| passed to something else | 7,481 | 0.2% |
| part of an object or an array that is made | 4,345 | 0.1% |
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
Loops with a narrowed bound or start: 1,796 narrowings compiled, 48 of them entered, 780,822 entries in all

| site | entries | code | text |
|---:|---:|---|---|
| 64745 | 369,721 | sameSources@51:1211 | `for (let i = 0;i < a.length; i++) {` |
| 64834 | 369,721 | unit@51:3771 | `for (let i = 0;i < entry.items.length; i++)` |
| 138664 | 6,385 | flatIntoArray@332:10 | `` |
| 138665 | 6,385 | flatIntoArray@332:10 | `` |
| 20561 | 6,247 | matches@14:1822 | `for (const key in record) {` |
| 20560 | 6,189 | snapshot@14:757 | `for (let i = 0;i < keys.length; i++) {` |
| 64836 | 6,123 | unit@51:3771 | `for (let i = 0;keep && i < items.length; i++) {` |
| 64838 | 6,123 | unit@51:3771 | `for (let i = 0;i < items.length; i++)` |
| 54626 | 947 | @49:21932 | `for (let i = unchangedFrom;i < end; i++)` |
| 54627 | 947 | @49:21932 | `for (let i = unchangedFrom;i < end; i++)` |
| 45098 | 558 | sameArray@26:472271 | `for (let i = 0;i < left.length; i++)` |
| 138673 | 195 | flatIntoArrayWithCallback@333:10 | `` |
| 138674 | 195 | flatIntoArrayWithCallback@333:10 | `` |
| 43479 | 126 | estimateFromAssistantUsage@26:800517 | `for (let i = usageInfo.index + 1;i < messages.length; i++) {` |
| 46452 | 126 | getLastAssistantUsageInfo@26:799882 | `for (let i = messages.length - 1;i >= 0; i--) {` |


| site | count | bytes | kind | class | reasons | in | code | text |
|---:|---:|---:|---|---|---|---|---|---|
| 54690 | 382,032 | 18,337,536 | environment | other | one of several things a variable may hold (phi);in a variable that a handler reads;passed to what was read from a property;passed in a tail call;scope of a closure or environment that escapes;used by something not reckoned with | - | @49:20230 | `const msg = source.content == null ? { ...source, content: [] } : sour` |
| 72373 | 382,032 | 18,337,536 | environment | other | STAYS: lent to what gives it back;one of several things a variable may hold (phi);scope of a closure or environment that escapes;scope of a closure whose code may let its scope out;used by something not reckoned with | loop | convertResolvedMessages@67:36867 | `for (let i = 0;i < transformedMessages.length; i++) {` |
| 64745 | 369,721 | 0 | loop-bound | loop-bound | - | loop | sameSources@51:1211 | `for (let i = 0;i < a.length; i++) {` |
| 64834 | 369,721 | 0 | loop-bound | loop-bound | - | loop | unit@51:3771 | `for (let i = 0;i < entry.items.length; i++)` |
| 54692 | 191,016 | 9,168,768 | environment | other | passed in a tail call;scope of a closure or environment that escapes;used by something not reckoned with | - | @49:20230 | `if (msg.role === "user") {` |
| 72443 | 191,016 | 3,056,256 | array | calls-only | one of several things a variable may hold (phi);passed to a known function that lets it out | generic | convertResolvedMessages@67:36867 | `const converted = unit(cache ? [sources[i]] : [], undefined, (out) => ` |
| 72445 | 191,016 | 6,112,512 | closure | calls-only | passed to a known function that lets it out | generic | convertResolvedMessages@67:36867 | `const converted = unit(cache ? [sources[i]] : [], undefined, (out) => ` |
| 54696 | 190,953 | 6,110,496 | closure | calls-only | passed to what was read from a property | - | @49:20230 | `const result = cache ? cache.derive(source, "", () => transformAssista` |
| 72446 | 190,953 | 3,055,248 | array | calls-only | one of several things a variable may hold (phi);passed to a known function that lets it out | generic | convertResolvedMessages@67:36867 | `const converted = unit(cache ? [sources[i]] : [], undefined, (out) => ` |
| 72448 | 190,953 | 6,110,496 | closure | calls-only | passed to a known function that lets it out | generic | convertResolvedMessages@67:36867 | `const converted = unit(cache ? [sources[i]] : [], undefined, (out) => ` |
| 54638 | 189,000 | 6,048,000 | object | returned | returned;one of several things a variable may hold (phi) | generic | getLastAssistantUsageInfo@49:11470 | `usageInfo = { usage: assistant.usage, index: i };` |
| 64767 | 18,496 | 887,808 | object | calls-only | passed to what was read from a property | - | set@51:445 | ` }` |
| 16147 | 7,056 | 338,688 | environment | stored | one of several things a variable may hold (phi);passed to what was read from a variable, not proven;scope of a closure or environment that escapes | - | push@7:2828 | `if (event.type === "text_delta" \|\| event.type === "thinking_delta") {` |
| 138664 | 6,385 | 0 | loop-bound | loop-bound | - | loop | flatIntoArray@332:10 | `` |
| 138665 | 6,385 | 0 | loop-bound | loop-bound | - | loop | flatIntoArray@332:10 | `` |

## resume2292

processes 1; heap bytes allocated (first VM of each process, cells and extra memory) 288,198,362; allocations made by compiled code 2,323,729 (69,250,615 bytes, 24.0% of the heap's bytes)

| class | allocations | share | bytes | share |
|---|---:|---:|---:|---:|
| stays | 30,647 | 1.3% | 908,640 | 1.3% |
| stays-past-phi | 4,808 | 0.2% | 81,824 | 0.1% |
| calls-only | 453,592 | 19.5% | 15,621,273 | 22.6% |
| returned | 135,738 | 5.8% | 6,294,768 | 9.1% |
| homed | 52,044 | 2.2% | 1,202,528 | 1.7% |
| stored | 481,926 | 20.7% | 15,977,019 | 23.1% |
| other | 358,776 | 15.4% | 16,683,984 | 24.1% |
| not-analyzed | 329,652 | 14.2% | 12,480,579 | 18.0% |
| elided | 9,481 | 0.4% | 0 | 0.0% |
| promoted | 5 | 0.0% | 0 | 0.0% |

frame-allocatable (stays or stays past a phi, size known when compiled): 26,318 (1.1%), 844,272 bytes

| kind | allocations | share | bytes | share |
|---|---:|---:|---:|---:|
| object | 484,207 | 20.8% | 23,733,556 | 34.3% |
| environment | 459,984 | 19.8% | 23,493,920 | 33.9% |
| array | 455,633 | 19.6% | 7,383,664 | 10.7% |
| closure | 239,690 | 10.3% | 7,666,432 | 11.1% |
| string | 159,508 | 6.9% | 5,104,224 | 7.4% |
| regexp | 55,920 | 2.4% | 1,789,440 | 2.6% |
| promise-or-generator | 1,653 | 0.1% | 79,280 | 0.1% |
| arguments | 74 | 0.0% | 99 | 0.0% |

| first reason | allocations | share |
|---|---:|---:|
| scope of a closure or environment that escapes | 323,341 | 13.9% |
| one of several things a variable may hold (phi) | 170,700 | 7.3% |
| (not analyzed: string) | 159,508 | 6.9% |
| passed to what was read from a property | 139,089 | 6.0% |
| in a variable that a handler reads | 137,298 | 5.9% |
| returned | 122,435 | 5.3% |
| stored in a property or an element | 104,954 | 4.5% |
| part of an object or an array that is made | 102,513 | 4.4% |
| receiver of a call of what was read from it or another | 79,571 | 3.4% |
| passed to something else | 77,113 | 3.3% |
| stored in a variable of an environment | 75,682 | 3.3% |
| (not analyzed: object) | 70,183 | 3.0% |
| (not analyzed: regexp) | 55,920 | 2.4% |
| (not analyzed: array) | 50,895 | 2.2% |
| passed in a call that takes a list, or constructs | 50,660 | 2.2% |
| scope of a closure whose code may let its scope out | 31,330 | 1.3% |
| passed to a function that was itself passed in | 25,745 | 1.1% |
| passed to what was read from a variable, not proven | 21,989 | 0.9% |
| passed to a known function that lets it out | 20,252 | 0.9% |
| passed to one of the language's own functions | 18,549 | 0.8% |
| STAYS: nothing but this code sees it | 6,307 | 0.3% |
| passed in a tail call | 5,966 | 0.3% |
| used by something not reckoned with | 1,863 | 0.1% |
| (not analyzed: promise-or-generator) | 1,653 | 0.1% |
| yielded, awaited or kept by a generator | 1,448 | 0.1% |
| STAYS: lent to what gives it back | 837 | 0.0% |
| (not analyzed: closure) | 770 | 0.0% |
| (not analyzed: arguments) | 74 | 0.0% |
| iterated or spread | 24 | 0.0% |
Loops with a narrowed bound or start: 1,796 narrowings compiled, 98 of them entered, 467,060 entries in all

| site | entries | code | text |
|---:|---:|---|---|
| 18013 | 171,510 | ansiCodeLength@10:140349 | `for (let j = pos + 2;j < str.length; j++) {` |
| 19322 | 56,614 | applyLineResets@10:334632 | `for (let i = 0;i < lines.length; i++) {` |
| 138678 | 25,733 | forEach@336:10 | `` |
| 138679 | 25,733 | forEach@336:10 | `` |
| 19541 | 24,019 | renderLiveChildren@10:294739 | `for (let j = Math.max(0, changeAt - before.offsets[i]);j < lines.length; j++)` |
| 18027 | 23,077 | flattenLines@10:150936 | `for (let i = start;i < lines.length; i++)` |
| 19964 | 19,146 | renderInlineTokens@10:559616 | `for (let i = 0;i < tokens.length; i++) {` |
| 19529 | 12,557 | renderLiveChildren@10:294739 | `for (let i = tail;i < count; i++) {` |
| 19530 | 12,557 | renderLiveChildren@10:294739 | `for (let i = tail;i < count; i++) {` |
| 41482 | 10,386 | getActiveFormatter@21:25798 | `for (let i = scopes.length - 1;i >= 0; i--) {` |
| 19902 | 7,639 | renderLive@10:545960 | `for (let i = same;i < fresh.length; i++)` |
| 84177 | 6,712 | followTexts@97:69155 | `for (let i = 0;i < content.length; i++) {` |
| 138664 | 5,711 | flatIntoArray@332:10 | `` |
| 138665 | 5,711 | flatIntoArray@332:10 | `` |
| 19533 | 4,582 | renderLiveChildren@10:294739 | `for (let i = 0;i < tailChildren.length; i++) {` |


| site | count | bytes | kind | class | reasons | in | code | text |
|---:|---:|---:|---|---|---|---|---|---|
| 18013 | 171,510 | 0 | loop-bound | loop-bound | - | loop | ansiCodeLength@10:140349 | `for (let j = pos + 2;j < str.length; j++) {` |
| 19322 | 56,614 | 0 | loop-bound | loop-bound | - | loop | applyLineResets@10:334632 | `for (let i = 0;i < lines.length; i++) {` |
| 41601 | 51,692 | 1,654,144 | string | not-analyzed | - | - | fg@21:76841 | `return `${ansi}${text}\x1B[39m`;` |
| 35307 | 37,612 | 1,805,376 | environment | other | passed to what was read from a property;scope of a closure or environment that escapes;used by something not reckoned with | - | getMatcher@20:13803 | `if (this.multiRegexes[index])` |
| 138678 | 25,733 | 0 | loop-bound | loop-bound | - | loop | forEach@336:10 | `` |
| 138679 | 25,733 | 0 | loop-bound | loop-bound | - | loop | forEach@336:10 | `` |
| 54025 | 24,818 | 397,088 | array | calls-only | passed to what was read from a property;passed in a call that takes a list, or constructs | - | @31:52536 | `let c = u.apply(r, p);` |
| 54195 | 24,818 | 1,191,264 | environment | other | one of several things a variable may hold (phi);passed to what was read from a property;scope of a closure or environment that escapes;used by something not reckoned with | loop | inlineTokens@31:37709 | `for (;e; ) {` |
| 54197 | 24,816 | 794,112 | object | calls-only | passed to something else | loop | @31:38937 | `if (this.options.extensions?.inline?.some((a) => (o = a.call({ lexer: ` |
| 19541 | 24,019 | 0 | loop-bound | loop-bound | - | loop | renderLiveChildren@10:294739 | `for (let j = Math.max(0, changeAt - before.offsets[i]);j < lines.lengt` |
| 18027 | 23,077 | 0 | loop-bound | loop-bound | - | loop | flattenLines@10:150936 | `for (let i = start;i < lines.length; i++)` |
| 17432 | 22,620 | 361,920 | array | returned | returned | - | wrapSingleLine@10:157600 | `return [line];` |
| 41433 | 21,532 | 1,033,536 | environment | other | passed to what was read from a property;passed to what was read from a variable, not proven;scope of a closure or environment that escapes;used by something not reckoned with | - | @21:29990 | `if (!textBuffer)` |
| 41302 | 20,772 | 664,704 | string | not-analyzed | - | - | spanClass@21:27832 | `return node.sublanguage ? node.kind : `${classPrefix}${node.kind}`;` |
| 19959 | 19,146 | 919,008 | environment | other | STAYS: lent to what gives it back;one of several things a variable may hold (phi);passed to a known function that lets it out;scope of a closure whose code may let its scope out;used by something not reckoned with | loop | renderInlineTokens@10:559616 | `const resolvedStyleContext = styleContext ?? this.getDefaultInlineStyl` |

## all workloads

processes 15; heap bytes allocated (first VM of each process, cells and extra memory) 13,660,439,884; allocations made by compiled code 16,685,358 (480,398,901 bytes, 3.5% of the heap's bytes)

| class | allocations | share | bytes | share |
|---|---:|---:|---:|---:|
| stays | 58,448 | 0.4% | 1,771,168 | 0.4% |
| stays-past-phi | 18,571 | 0.1% | 687,520 | 0.1% |
| calls-only | 3,750,275 | 22.5% | 115,000,807 | 23.9% |
| returned | 1,383,376 | 8.3% | 53,972,352 | 11.2% |
| homed | 118,862 | 0.7% | 3,174,576 | 0.7% |
| stored | 2,680,303 | 16.1% | 96,225,109 | 20.0% |
| other | 3,430,662 | 20.6% | 165,139,584 | 34.4% |
| not-analyzed | 1,233,413 | 7.4% | 44,427,785 | 9.2% |
| elided | 50,557 | 0.3% | 0 | 0.0% |
| promoted | 6,115 | 0.0% | 0 | 0.0% |

frame-allocatable (stays or stays past a phi, size known when compiled): 65,868 (0.4%), 2,280,272 bytes

| kind | allocations | share | bytes | share |
|---|---:|---:|---:|---:|
| environment | 4,288,699 | 25.7% | 214,282,512 | 44.6% |
| object | 2,577,501 | 15.4% | 115,585,132 | 24.1% |
| closure | 2,575,090 | 15.4% | 82,170,208 | 17.1% |
| array | 2,517,404 | 15.1% | 40,366,192 | 8.4% |
| string | 422,612 | 2.5% | 13,520,824 | 2.8% |
| promise-or-generator | 219,014 | 1.3% | 10,334,112 | 2.2% |
| regexp | 128,563 | 0.8% | 4,114,016 | 0.9% |
| arguments | 1,699 | 0.0% | 25,905 | 0.0% |

| first reason | allocations | share |
|---|---:|---:|
| one of several things a variable may hold (phi) | 1,842,658 | 11.0% |
| scope of a closure or environment that escapes | 1,667,956 | 10.0% |
| in a variable that a handler reads | 1,370,822 | 8.2% |
| scope of a closure whose code may let its scope out | 1,070,490 | 6.4% |
| passed to what was read from a property | 1,000,418 | 6.0% |
| passed to a known function that lets it out | 968,567 | 5.8% |
| returned | 865,960 | 5.2% |
| stored in a property or an element | 755,160 | 4.5% |
| (not analyzed: string) | 422,612 | 2.5% |
| part of an object or an array that is made | 380,060 | 2.3% |
| passed in a tail call | 315,007 | 1.9% |
| (not analyzed: array) | 304,956 | 1.8% |
| stored in a variable of an environment | 277,651 | 1.7% |
| (not analyzed: promise-or-generator) | 219,014 | 1.3% |
| passed to something else | 191,752 | 1.1% |
| yielded, awaited or kept by a generator | 183,992 | 1.1% |
| (not analyzed: object) | 160,960 | 1.0% |
| receiver of a call of what was read from it or another | 159,950 | 1.0% |
| passed in a call that takes a list, or constructs | 131,583 | 0.8% |
| (not analyzed: regexp) | 128,563 | 0.8% |
| passed to what was read from a variable, not proven | 90,905 | 0.5% |
| passed to a function that was itself passed in | 89,567 | 0.5% |
| passed to one of the language's own functions | 46,476 | 0.3% |
| (not analyzed: closure) | 32,268 | 0.2% |
| STAYS: nothing but this code sees it | 23,616 | 0.1% |
| used by something not reckoned with | 22,279 | 0.1% |
| STAYS: lent to what gives it back | 3,760 | 0.0% |
| iterated or spread | 1,881 | 0.0% |
| (not analyzed: arguments) | 1,699 | 0.0% |
Loops with a narrowed bound or start: 1,796 narrowings compiled, 174 of them entered, 3,954,776 entries in all

| site | entries | code | text |
|---:|---:|---|---|
| 64745 | 877,353 | sameSources@51:1211 | `for (let i = 0;i < a.length; i++) {` |
| 64834 | 877,353 | unit@51:3771 | `for (let i = 0;i < entry.items.length; i++)` |
| 18013 | 325,893 | ansiCodeLength@10:140349 | `for (let j = pos + 2;j < str.length; j++) {` |
| 72450 | 204,808 | convertResolvedMessages@67:36867 | `while (j < transformedMessages.length && transformedMessages[j].role === "toolResult")` |
| 20717 | 204,800 | jsonBodyParts@14:7540 | `for (let j = 1;j < encoded.length; j++)` |
| 17577 | 163,618 | paintBox@10:644896 | `for (let row = firstRow;row < lastRow; row++) {` |
| 17579 | 163,618 | paintBox@10:644896 | `for (let row = firstRow;row < lastRow; row++) {` |
| 17904 | 153,468 | renderLayoutFrame@10:647166 | `for (let row = 0;row < safeHeight; row++)` |
| 19322 | 87,306 | applyLineResets@10:334632 | `for (let i = 0;i < lines.length; i++) {` |
| 19541 | 76,948 | renderLiveChildren@10:294739 | `for (let j = Math.max(0, changeAt - before.offsets[i]);j < lines.length; j++)` |
| 19529 | 38,571 | renderLiveChildren@10:294739 | `for (let i = tail;i < count; i++) {` |
| 19530 | 38,571 | renderLiveChildren@10:294739 | `for (let i = tail;i < count; i++) {` |
| 138678 | 37,820 | forEach@336:10 | `` |
| 138679 | 37,820 | forEach@336:10 | `` |
| 18027 | 37,027 | flattenLines@10:150936 | `for (let i = start;i < lines.length; i++)` |


| site | count | bytes | kind | class | reasons | in | code | text |
|---:|---:|---:|---|---|---|---|---|---|
| 54690 | 895,202 | 42,969,696 | environment | other | one of several things a variable may hold (phi);in a variable that a handler reads;passed to what was read from a property;passed in a tail call;scope of a closure or environment that escapes;used by something not reckoned with | - | @49:20230 | `const msg = source.content == null ? { ...source, content: [] } : sour` |
| 72373 | 895,158 | 42,967,584 | environment | other | STAYS: lent to what gives it back;one of several things a variable may hold (phi);scope of a closure or environment that escapes;scope of a closure whose code may let its scope out;used by something not reckoned with | loop | convertResolvedMessages@67:36867 | `for (let i = 0;i < transformedMessages.length; i++) {` |
| 64745 | 877,353 | 0 | loop-bound | loop-bound | - | loop | sameSources@51:1211 | `for (let i = 0;i < a.length; i++) {` |
| 64834 | 877,353 | 0 | loop-bound | loop-bound | - | loop | unit@51:3771 | `for (let i = 0;i < entry.items.length; i++)` |
| 54696 | 446,407 | 14,285,024 | closure | calls-only | passed to what was read from a property | - | @49:20230 | `const result = cache ? cache.derive(source, "", () => transformAssista` |
| 72446 | 446,407 | 7,142,512 | array | calls-only | one of several things a variable may hold (phi);passed to a known function that lets it out | generic | convertResolvedMessages@67:36867 | `const converted = unit(cache ? [sources[i]] : [], undefined, (out) => ` |
| 72448 | 446,407 | 14,285,024 | closure | calls-only | passed to a known function that lets it out | generic | convertResolvedMessages@67:36867 | `const converted = unit(cache ? [sources[i]] : [], undefined, (out) => ` |
| 54638 | 444,454 | 14,222,528 | object | returned | returned;one of several things a variable may hold (phi) | generic | getLastAssistantUsageInfo@49:11470 | `usageInfo = { usage: assistant.usage, index: i };` |
| 18013 | 325,893 | 0 | loop-bound | loop-bound | - | loop | ansiCodeLength@10:140349 | `for (let j = pos + 2;j < str.length; j++) {` |
| 54692 | 242,775 | 11,653,200 | environment | other | passed in a tail call;scope of a closure or environment that escapes;used by something not reckoned with | - | @49:20230 | `if (msg.role === "user") {` |
| 72443 | 242,775 | 3,884,400 | array | calls-only | one of several things a variable may hold (phi);passed to a known function that lets it out | generic | convertResolvedMessages@67:36867 | `const converted = unit(cache ? [sources[i]] : [], undefined, (out) => ` |
| 72445 | 242,775 | 7,768,800 | closure | calls-only | passed to a known function that lets it out | generic | convertResolvedMessages@67:36867 | `const converted = unit(cache ? [sources[i]] : [], undefined, (out) => ` |
| 54694 | 204,848 | 9,832,704 | environment | other | passed in a tail call;scope of a closure or environment that escapes;used by something not reckoned with | - | @49:20230 | `if (msg.role === "toolResult") {` |
| 54695 | 204,848 | 6,555,136 | closure | calls-only | passed in a tail call | - | @49:20230 | `return msg;` |
| 72450 | 204,808 | 0 | loop-bound | loop-bound | - | loop | convertResolvedMessages@67:36867 | `while (j < transformedMessages.length && transformedMessages[j].role =` |

