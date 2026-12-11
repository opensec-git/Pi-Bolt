## codemode

processes 4; heap bytes allocated (first VM of each process, cells and extra memory) 24,606,738; allocations made by compiled code 207,538 (8,399,332 bytes, 34.1% of the heap's bytes)

| class | allocations | share | bytes | share |
|---|---:|---:|---:|---:|
| stays | 1,057 | 0.5% | 33,232 | 0.4% |
| stays-past-phi | 944 | 0.5% | 34,752 | 0.4% |
| calls-only | 28,508 | 13.7% | 1,166,180 | 13.9% |
| returned | 10,288 | 5.0% | 466,688 | 5.6% |
| homed | 1,372 | 0.7% | 48,576 | 0.6% |
| stored | 114,504 | 55.2% | 4,427,052 | 52.7% |
| other | 20,568 | 9.9% | 1,152,320 | 13.7% |
| not-analyzed | 28,113 | 13.5% | 1,070,532 | 12.7% |
| elided | 2,148 | 1.0% | 0 | 0.0% |
| promoted | 36 | 0.0% | 0 | 0.0% |

frame-allocatable (stays or stays past a phi, size known when compiled): 1,892 (0.9%), 66,240 bytes

| kind | allocations | share | bytes | share |
|---|---:|---:|---:|---:|
| closure | 88,780 | 42.8% | 2,829,952 | 33.7% |
| object | 44,825 | 21.6% | 2,373,456 | 28.3% |
| environment | 33,308 | 16.0% | 2,167,488 | 25.8% |
| array | 26,345 | 12.7% | 423,728 | 5.0% |
| promise-or-generator | 9,876 | 4.8% | 470,656 | 5.6% |
| regexp | 2,340 | 1.1% | 74,880 | 0.9% |
| string | 1,548 | 0.7% | 49,536 | 0.6% |
| arguments | 516 | 0.2% | 9,636 | 0.1% |

| first reason | allocations | share |
|---|---:|---:|
| stored in a property or an element | 41,220 | 19.9% |
| stored in a variable of an environment | 21,892 | 10.5% |
| part of an object or an array that is made | 20,824 | 10.0% |
| scope of a closure or environment that escapes | 17,960 | 8.7% |
| passed to what was read from a property | 15,672 | 7.6% |
| returned | 9,956 | 4.8% |
| (not analyzed: promise-or-generator) | 9,876 | 4.8% |
| yielded, awaited or kept by a generator | 8,416 | 4.1% |
| (not analyzed: array) | 8,113 | 3.9% |
| scope of a closure whose code may let its scope out | 7,664 | 3.7% |
| one of several things a variable may hold (phi) | 6,617 | 3.2% |
| in a variable that a handler reads | 6,344 | 3.1% |
| passed to something else | 6,192 | 3.0% |
| (not analyzed: closure) | 4,260 | 2.1% |
| used by something not reckoned with | 3,320 | 1.6% |
| (not analyzed: object) | 2,789 | 1.3% |
| passed to what was read from a variable, not proven | 2,472 | 1.2% |
| (not analyzed: regexp) | 2,340 | 1.1% |
| passed in a call that takes a list, or constructs | 2,193 | 1.1% |
| passed to a known function that lets it out | 1,776 | 0.9% |
| (not analyzed: string) | 1,548 | 0.7% |
| STAYS: nothing but this code sees it | 1,538 | 0.7% |
| passed in a tail call | 1,480 | 0.7% |
| receiver of a call of what was read from it or another | 1,156 | 0.6% |
| passed to a function that was itself passed in | 620 | 0.3% |
| passed to one of the language's own functions | 544 | 0.3% |
| (not analyzed: arguments) | 516 | 0.2% |
| iterated or spread | 140 | 0.1% |
| STAYS: lent to what gives it back | 100 | 0.0% |

| site | count | bytes | kind | class | reasons | in | code | text |
|---:|---:|---:|---|---|---|---|---|---|
| 23779 | 6,800 | 326,400 | object | calls-only | one of several things a variable may hold (phi);passed to what was read from a property;passed to something else | loop | @19:1244430 | `list[i + 1] });       }       return entries;     },     models   }; }` |
| 141125 | 1,040 | 49,920 | environment | stored | part of an object or an array that is made;scope of a closure or environment that escapes | - | makeBitMapDescriptor@203:2178 | `` |
| 141126 | 1,040 | 33,280 | closure | stored | part of an object or an array that is made | - | makeBitMapDescriptor@203:2178 | `` |
| 141127 | 1,040 | 33,280 | closure | stored | part of an object or an array that is made | - | makeBitMapDescriptor@203:2178 | `` |
| 141128 | 1,040 | 49,920 | object | returned | returned | - | makeBitMapDescriptor@203:2178 | `` |
| 140917 | 988 | 47,424 | environment | stored | part of an object or an array that is made;scope of a closure or environment that escapes | - | makeBitMapDescriptor@202:2645 | `` |
| 140918 | 988 | 31,616 | closure | stored | part of an object or an array that is made | - | makeBitMapDescriptor@202:2645 | `` |
| 140919 | 988 | 31,616 | closure | stored | part of an object or an array that is made | - | makeBitMapDescriptor@202:2645 | `` |
| 140920 | 988 | 47,424 | object | returned | returned | - | makeBitMapDescriptor@202:2645 | `` |
| 36374 | 880 | 28,160 | object | returned | returned | - | @19:1536864 | `};       try {         return { provider: provider.id, models: provide` |
| 138121 | 836 | 13,376 | array | calls-only | passed in a call that takes a list, or constructs;passed in a tail call | loop | emit@177:4121 | `` |
| 5228 | 828 | 39,744 | object | calls-only | passed to what was read from a variable, not proven | loop | @0:1409 | `__exportSetter.bind(all, name)     }); }; var __esm = (fn, res, err) =` |
| 13210 | 825 | 52,800 | object | not-analyzed | - | - | JSValueHandle@4:60061 | `   get _isBorrowed() {     return this.borrowed;   }   get disposed() ` |
| 5217 | 720 | 23,040 | object | calls-only | passed to what was read from a variable, not proven | loop | @0:343 | `__accessProp.bind(mod, key),           enumerable: true         });   ` |
| 14228 | 676 | 32,448 | environment | stored | one of several things a variable may hold (phi);passed to what was read from a variable, not proven;scope of a closure or environment that escapes | - | push@7:2828 | `event.type === "text_delta" \|\| event.type === "thinking_delta") {     ` |
| 141272 | 624 | 29,952 | environment | stored | stored in a property or an element;passed to what was read from a variable, not proven;scope of a closure or environment that escapes | - | defineColorAlias@204:14438 | `` |
| 141273 | 624 | 29,952 | object | calls-only | passed to what was read from a variable, not proven;passed to something else | - | defineColorAlias@204:14438 | `` |
| 141274 | 624 | 19,968 | closure | stored | stored in a property or an element | - | defineColorAlias@204:14438 | `` |
| 141275 | 624 | 19,968 | closure | stored | stored in a property or an element | - | defineColorAlias@204:14438 | `` |
| 139488 | 572 | 27,456 | object | calls-only | passed to what was read from a property | loop | injectFakeEmitter@191:2150 | `` |
| 71295 | 536 | 17,152 | object | not-analyzed | - | - | APIResource@63:145801 | `this._client = client;   } }  // ../../node_modules/openai/internal/ut` |
| 12634 | 528 | 16,896 | object | returned | returned | - | writeString@4:30594 | `encoded.length };   }   readCString(ptr) {     const mem = new Uint8Ar` |
| 143266 | 520 | 24,960 | environment | stored | stored in a property or an element;passed to what was read from a variable, not proven;scope of a closure or environment that escapes;scope of a closure whose code may let its scope out | - | @227:187 | `` |
| 143267 | 520 | 16,640 | closure | other | returned;stored in a property or an element;passed to what was read from a variable, not proven;used by something not reckoned with | - | @227:187 | `` |
| 143268 | 520 | 33,280 | object | stored | stored in a property or an element | - | @227:187 | `` |
| 143269 | 520 | 16,640 | closure | stored | stored in a property or an element | - | @227:187 | `` |
| 143270 | 520 | 16,640 | closure | stored | stored in a property or an element | - | @227:187 | `` |
| 20508 | 480 | 30,720 | environment | other | passed in a tail call;scope of a closure or environment that escapes;used by something not reckoned with | - | @10:202547 | `[x, y, z]) => m.map((row) => row[0] * x + row[1] * y + row[2] * z); va` |
| 20509 | 480 | 15,360 | environment | other | passed in a tail call;scope of a closure or environment that escapes;used by something not reckoned with | - | @10:202547 | `[x, y, z]) => m.map((row) => row[0] * x + row[1] * y + row[2] * z); va` |
| 20511 | 480 | 7,680 | array | not-analyzed | - | - | map@360:10 | `` |
| 55493 | 448 | 21,504 | environment | stored | passed in a tail call;scope of a closure or environment that escapes | - | @26:1170040 | `event.type === "message_update") {       const runner = this._extensio` |
| 118129 | 432 | 13,824 | closure | calls-only | passed to what was read from a property | generic | checkGlobals@116:2650 | `parts.every((part) => IDENTIFIER.test(part)) \|\| RESERVED_GLOBALS.has(p` |
| 118153 | 432 | 13,824 | object | stored | stored in a property or an element | loop | @116:4474 | `global.spread === true })),       memoryLimitBytes: options.memoryLimi` |
| 139595 | 432 | 20,736 | environment | stored | part of an object or an array that is made;one of several things a variable may hold (phi);in a variable that a handler reads;scope of a closure or environment that escapes | loop | applyWorkerProcessOverrides@191:15878 | `` |
| 146007 | 428 | 13,696 | object | returned | returned | - | generatorResume@345:10 | `` |
| 146049 | 420 | 6,720 | array | returned | returned | - | performIteration@368:10 | `` |
| 33975 | 384 | 18,432 | environment | stored | scope of a closure whose code may let its scope out | - | readLatestData@19:1344907 | `   async read(provider, options) {     const credential = (await this.` |
| 33976 | 384 | 12,288 | promise-or-generator | not-analyzed | - | - | readLatestData@19:1344907 | `   async read(provider, options) {     const credential = (await this.` |
| 33977 | 384 | 24,576 | promise-or-generator | not-analyzed | - | - | readLatestData@19:1344907 | `   async read(provider, options) {     const credential = (await this.` |
| 33978 | 384 | 12,288 | closure | other | yielded, awaited or kept by a generator | - | readLatestData@19:1344907 | `   async read(provider, options) {     const credential = (await this.` |

## headless

processes 3; heap bytes allocated (first VM of each process, cells and extra memory) 29,473,368; allocations made by compiled code 112,611 (4,361,775 bytes, 14.8% of the heap's bytes)

| class | allocations | share | bytes | share |
|---|---:|---:|---:|---:|
| stays | 306 | 0.3% | 10,464 | 0.2% |
| stays-past-phi | 681 | 0.6% | 23,664 | 0.5% |
| calls-only | 19,308 | 17.1% | 797,931 | 18.3% |
| returned | 9,732 | 8.6% | 376,704 | 8.6% |
| homed | 651 | 0.6% | 23,808 | 0.5% |
| stored | 48,753 | 43.3% | 1,822,305 | 41.8% |
| other | 13,284 | 11.8% | 627,312 | 14.4% |
| not-analyzed | 18,690 | 16.6% | 679,587 | 15.6% |
| elided | 1,143 | 1.0% | 0 | 0.0% |
| promoted | 63 | 0.1% | 0 | 0.0% |

frame-allocatable (stays or stays past a phi, size known when compiled): 984 (0.9%), 34,080 bytes

| kind | allocations | share | bytes | share |
|---|---:|---:|---:|---:|
| closure | 32,040 | 28.5% | 1,018,272 | 23.3% |
| object | 29,616 | 26.3% | 1,424,892 | 32.7% |
| array | 20,373 | 18.1% | 335,424 | 7.7% |
| environment | 20,346 | 18.1% | 1,147,536 | 26.3% |
| promise-or-generator | 7,194 | 6.4% | 343,536 | 7.9% |
| string | 1,437 | 1.3% | 45,984 | 1.1% |
| regexp | 1,290 | 1.1% | 41,280 | 0.9% |
| arguments | 315 | 0.3% | 4,851 | 0.1% |

| first reason | allocations | share |
|---|---:|---:|
| stored in a property or an element | 17,592 | 15.6% |
| scope of a closure or environment that escapes | 10,851 | 9.6% |
| passed to what was read from a property | 10,227 | 9.1% |
| returned | 9,399 | 8.3% |
| part of an object or an array that is made | 8,064 | 7.2% |
| (not analyzed: promise-or-generator) | 7,194 | 6.4% |
| stored in a variable of an environment | 6,984 | 6.2% |
| yielded, awaited or kept by a generator | 6,171 | 5.5% |
| (not analyzed: array) | 5,598 | 5.0% |
| scope of a closure whose code may let its scope out | 4,800 | 4.3% |
| one of several things a variable may hold (phi) | 4,644 | 4.1% |
| in a variable that a handler reads | 3,417 | 3.0% |
| (not analyzed: closure) | 2,640 | 2.3% |
| passed to something else | 2,385 | 2.1% |
| passed to what was read from a variable, not proven | 1,653 | 1.5% |
| passed to a known function that lets it out | 1,494 | 1.3% |
| (not analyzed: string) | 1,437 | 1.3% |
| used by something not reckoned with | 1,371 | 1.2% |
| (not analyzed: regexp) | 1,290 | 1.1% |
| passed in a call that takes a list, or constructs | 1,260 | 1.1% |
| (not analyzed: object) | 1,017 | 0.9% |
| receiver of a call of what was read from it or another | 750 | 0.7% |
| STAYS: nothing but this code sees it | 525 | 0.5% |
| passed to a function that was itself passed in | 513 | 0.5% |
| passed in a tail call | 432 | 0.4% |
| passed to one of the language's own functions | 426 | 0.4% |
| (not analyzed: arguments) | 315 | 0.3% |
| STAYS: lent to what gives it back | 84 | 0.1% |
| iterated or spread | 78 | 0.1% |

| site | count | bytes | kind | class | reasons | in | code | text |
|---:|---:|---:|---|---|---|---|---|---|
| 23779 | 5,100 | 244,800 | object | calls-only | one of several things a variable may hold (phi);passed to what was read from a property;passed to something else | loop | @19:1244430 | `list[i + 1] });       }       return entries;     },     models   }; }` |
| 146007 | 2,580 | 82,560 | object | returned | returned | - | generatorResume@345:10 | `` |
| 14228 | 2,427 | 116,496 | environment | stored | one of several things a variable may hold (phi);passed to what was read from a variable, not proven;scope of a closure or environment that escapes | - | push@7:2828 | `event.type === "text_delta" \|\| event.type === "thinking_delta") {     ` |
| 44375 | 1,935 | 92,880 | object | returned | returned | - | flushSseEvent@25:583 | `state.raw   };   state.event = null;   state.data = [];   state.raw = ` |
| 44376 | 1,935 | 30,960 | array | stored | stored in a property or an element | - | flushSseEvent@25:583 | `state.data = [];   state.raw = [];   return event; } function decodeSs` |
| 44377 | 1,935 | 30,960 | array | stored | stored in a property or an element | - | flushSseEvent@25:583 | `state.raw = [];   return event; } function decodeSseLine(line, state, ` |
| 75769 | 1,803 | 86,544 | object | calls-only | passed to what was read from a property | loop | @67:8085 | `output             });           }           if (choice?.delta?.tool_c` |
| 36374 | 660 | 21,120 | object | returned | returned | - | @19:1536864 | `};       try {         return { provider: provider.id, models: provide` |
| 5228 | 621 | 29,808 | object | calls-only | passed to what was read from a variable, not proven | loop | @0:1409 | `__exportSetter.bind(all, name)     }); }; var __esm = (fn, res, err) =` |
| 5217 | 540 | 17,280 | object | calls-only | passed to what was read from a variable, not proven | loop | @0:343 | `__accessProp.bind(mod, key),           enumerable: true         });   ` |
| 71295 | 402 | 12,864 | object | not-analyzed | - | - | APIResource@63:145801 | `this._client = client;   } }  // ../../node_modules/openai/internal/ut` |
| 20508 | 360 | 23,040 | environment | other | passed in a tail call;scope of a closure or environment that escapes;used by something not reckoned with | - | @10:202547 | `[x, y, z]) => m.map((row) => row[0] * x + row[1] * y + row[2] * z); va` |
| 20509 | 360 | 11,520 | environment | other | passed in a tail call;scope of a closure or environment that escapes;used by something not reckoned with | - | @10:202547 | `[x, y, z]) => m.map((row) => row[0] * x + row[1] * y + row[2] * z); va` |
| 20511 | 360 | 5,760 | array | not-analyzed | - | - | map@360:10 | `` |
| 33975 | 297 | 14,256 | environment | stored | scope of a closure whose code may let its scope out | - | readLatestData@19:1344907 | `   async read(provider, options) {     const credential = (await this.` |
| 33976 | 297 | 9,504 | promise-or-generator | not-analyzed | - | - | readLatestData@19:1344907 | `   async read(provider, options) {     const credential = (await this.` |
| 33977 | 297 | 19,008 | promise-or-generator | not-analyzed | - | - | readLatestData@19:1344907 | `   async read(provider, options) {     const credential = (await this.` |
| 33978 | 297 | 9,504 | closure | other | yielded, awaited or kept by a generator | - | readLatestData@19:1344907 | `   async read(provider, options) {     const credential = (await this.` |
| 33979 | 297 | 19,008 | environment | other | STAYS: lent to what gives it back;stored in a variable of an environment;one of several things a variable may hold (phi);in a variable that a handler reads;passed to what was read from a property;scope of a closure or environment that escapes;yielded, awaited or kept by a generator | - | @19:1344917 | `options?.signal?.throwIfAborted();     if (!this.authPath) {       con` |
| 33986 | 294 | 14,112 | environment | stored | scope of a closure whose code may let its scope out | - | read@19:1346272 | `   async modify(provider, fn, options) {     let latestData = this.rea` |
| 33988 | 294 | 9,408 | promise-or-generator | not-analyzed | - | - | read@19:1346272 | `   async modify(provider, fn, options) {     let latestData = this.rea` |
| 33989 | 294 | 18,816 | promise-or-generator | not-analyzed | - | - | read@19:1346272 | `   async modify(provider, fn, options) {     let latestData = this.rea` |
| 33990 | 294 | 9,408 | closure | other | yielded, awaited or kept by a generator | - | read@19:1346272 | `   async modify(provider, fn, options) {     let latestData = this.rea` |
| 33991 | 294 | 14,112 | environment | other | yielded, awaited or kept by a generator | - | @19:1346292 | `this.readLatestData(options))[provider];     options?.signal?.throwIfA` |
| 36403 | 288 | 4,608 | array | stays-past-phi | one of several things a variable may hold (phi) | - | recomposeProvider@19:1542626 | `this.virtualModels.get(providerId)?.values() ?? []].map((entry) => ent` |
| 36404 | 288 | 4,608 | array | not-analyzed | - | - | recomposeProvider@19:1542626 | `...this.virtualModels.get(providerId)?.values() ?? []].map((entry) => ` |
| 36405 | 288 | 4,608 | array | other | receiver of a call of what was read from it or another;used by something not reckoned with | - | recomposeProvider@19:1542626 | `...this.virtualModels.get(providerId)?.values() ?? []].map((entry) => ` |
| 36408 | 288 | 4,608 | array | not-analyzed | - | - | map@360:10 | `` |
| 16379 | 279 | 13,392 | environment | stored | scope of a closure whose code may let its scope out | - | readCredential@8:38654 | `   async checkProviderAuth(provider, credential, signal) {     if (cre` |
| 16381 | 279 | 8,928 | promise-or-generator | not-analyzed | - | - | readCredential@8:38654 | `   async checkProviderAuth(provider, credential, signal) {     if (cre` |
| 16382 | 279 | 17,856 | promise-or-generator | not-analyzed | - | - | readCredential@8:38654 | `   async checkProviderAuth(provider, credential, signal) {     if (cre` |
| 16384 | 279 | 8,928 | closure | other | yielded, awaited or kept by a generator | - | readCredential@8:38654 | `   async checkProviderAuth(provider, credential, signal) {     if (cre` |
| 16397 | 279 | 13,392 | environment | other | yielded, awaited or kept by a generator | - | @8:38675 | `this.credentials.read(providerId, { signal });     } catch (error) {  ` |
| 16398 | 279 | 8,928 | object | calls-only | passed to what was read from a property | - | @8:38675 | `});     } catch (error) {       throw new ModelsError("auth", `Credent` |
| 135114 | 273 | 13,104 | object | calls-only | passed to what was read from a property | - | setName@160:27818 | `` |
| 55493 | 252 | 12,096 | environment | stored | passed in a tail call;scope of a closure or environment that escapes | - | @26:1170040 | `event.type === "message_update") {       const runner = this._extensio` |
| 146049 | 249 | 3,984 | array | returned | returned | - | performIteration@368:10 | `` |
| 145624 | 246 | 11,808 | environment | stored | passed to a function that was itself passed in;scope of a closure or environment that escapes | - | Promise@289:10 | `` |
| 145625 | 246 | 7,872 | promise-or-generator | not-analyzed | - | - | Promise@289:10 | `` |
| 145626 | 246 | 7,872 | closure | calls-only | passed to a function that was itself passed in | - | Promise@289:10 | `` |

## interactive

processes 3; heap bytes allocated (first VM of each process, cells and extra memory) 130,509,137; allocations made by compiled code 347,594 (13,332,559 bytes, 10.2% of the heap's bytes)

| class | allocations | share | bytes | share |
|---|---:|---:|---:|---:|
| stays | 921 | 0.3% | 30,816 | 0.2% |
| stays-past-phi | 1,230 | 0.4% | 53,376 | 0.4% |
| calls-only | 61,383 | 17.7% | 2,357,403 | 17.7% |
| returned | 44,278 | 12.7% | 1,733,840 | 13.0% |
| homed | 3,126 | 0.9% | 96,960 | 0.7% |
| stored | 136,627 | 39.3% | 4,912,993 | 36.8% |
| other | 42,941 | 12.4% | 2,090,080 | 15.7% |
| not-analyzed | 53,620 | 15.4% | 2,057,091 | 15.4% |
| elided | 3,090 | 0.9% | 0 | 0.0% |
| promoted | 378 | 0.1% | 0 | 0.0% |

frame-allocatable (stays or stays past a phi, size known when compiled): 2,148 (0.6%), 84,144 bytes

| kind | allocations | share | bytes | share |
|---|---:|---:|---:|---:|
| object | 94,109 | 27.1% | 4,544,764 | 34.1% |
| array | 79,092 | 22.8% | 1,291,008 | 9.7% |
| environment | 77,885 | 22.4% | 4,172,064 | 31.3% |
| closure | 62,586 | 18.0% | 1,984,608 | 14.9% |
| promise-or-generator | 16,777 | 4.8% | 797,664 | 6.0% |
| string | 11,751 | 3.4% | 375,936 | 2.8% |
| regexp | 5,052 | 1.5% | 161,664 | 1.2% |
| arguments | 342 | 0.1% | 4,851 | 0.0% |

| first reason | allocations | share |
|---|---:|---:|
| stored in a property or an element | 49,116 | 14.1% |
| scope of a closure or environment that escapes | 44,736 | 12.9% |
| returned | 41,383 | 11.9% |
| passed to what was read from a property | 25,437 | 7.3% |
| one of several things a variable may hold (phi) | 21,228 | 6.1% |
| in a variable that a handler reads | 18,498 | 5.3% |
| part of an object or an array that is made | 17,502 | 5.0% |
| (not analyzed: promise-or-generator) | 16,777 | 4.8% |
| yielded, awaited or kept by a generator | 14,171 | 4.1% |
| (not analyzed: array) | 13,344 | 3.8% |
| scope of a closure whose code may let its scope out | 12,247 | 3.5% |
| stored in a variable of an environment | 11,904 | 3.4% |
| (not analyzed: string) | 11,751 | 3.4% |
| passed to something else | 7,449 | 2.1% |
| (not analyzed: regexp) | 5,052 | 1.5% |
| passed to a known function that lets it out | 4,953 | 1.4% |
| (not analyzed: object) | 4,704 | 1.4% |
| receiver of a call of what was read from it or another | 4,428 | 1.3% |
| passed in a call that takes a list, or constructs | 4,164 | 1.2% |
| passed in a tail call | 3,873 | 1.1% |
| (not analyzed: closure) | 3,780 | 1.1% |
| passed to what was read from a variable, not proven | 3,555 | 1.0% |
| passed to a function that was itself passed in | 2,529 | 0.7% |
| used by something not reckoned with | 2,295 | 0.7% |
| STAYS: nothing but this code sees it | 1,170 | 0.3% |
| passed to one of the language's own functions | 822 | 0.2% |
| (not analyzed: arguments) | 342 | 0.1% |
| STAYS: lent to what gives it back | 222 | 0.1% |
| iterated or spread | 162 | 0.0% |

| site | count | bytes | kind | class | reasons | in | code | text |
|---:|---:|---:|---|---|---|---|---|---|
| 146007 | 13,081 | 418,592 | object | returned | returned | - | generatorResume@345:10 | `` |
| 14228 | 12,585 | 604,080 | environment | stored | one of several things a variable may hold (phi);passed to what was read from a variable, not proven;scope of a closure or environment that escapes | - | push@7:2828 | `event.type === "text_delta" \|\| event.type === "thinking_delta") {     ` |
| 44375 | 9,675 | 464,400 | object | returned | returned | - | flushSseEvent@25:583 | `state.raw   };   state.event = null;   state.data = [];   state.raw = ` |
| 44376 | 9,675 | 154,800 | array | stored | stored in a property or an element | - | flushSseEvent@25:583 | `state.data = [];   state.raw = [];   return event; } function decodeSs` |
| 44377 | 9,675 | 154,800 | array | stored | stored in a property or an element | - | flushSseEvent@25:583 | `state.raw = [];   return event; } function decodeSseLine(line, state, ` |
| 75769 | 9,015 | 432,720 | object | calls-only | passed to what was read from a property | loop | @67:8085 | `output             });           }           if (choice?.delta?.tool_c` |
| 23779 | 5,100 | 244,800 | object | calls-only | one of several things a variable may hold (phi);passed to what was read from a property;passed to something else | loop | @19:1244430 | `list[i + 1] });       }       return entries;     },     models   }; }` |
| 56926 | 1,950 | 93,600 | environment | other | one of several things a variable may hold (phi);in a variable that a handler reads;passed to what was read from a property;passed in a tail call;scope of a closure or environment that escapes;used by something not reckoned with | - | @49:20230 | `source.content == null ? { ...source, content: [] } : source;     if (` |
| 75295 | 1,950 | 93,600 | environment | other | STAYS: lent to what gives it back;one of several things a variable may hold (phi);scope of a closure or environment that escapes;scope of a closure whose code may let its scope out;used by something not reckoned with | loop | convertResolvedMessages@67:36867 | `i < transformedMessages.length; i++) {     const msg = transformedMess` |
| 19084 | 1,785 | 85,680 | environment | other | passed to what was read from a property;scope of a closure or environment that escapes;used by something not reckoned with | - | setRenderOwner@10:287027 | `liveRenderOwners(child);   if (owners === undefined)     renderOwners.` |
| 93037 | 1,401 | 67,248 | environment | stored | in a variable that a handler reads;passed to what was read from a property;scope of a closure or environment that escapes | - | @97:391487 | `this.isInitialized)           this.handleEvent(event);         else   ` |
| 93981 | 1,401 | 67,248 | environment | other | STAYS: lent to what gives it back;stored in a property or an element;one of several things a variable may hold (phi);in a variable that a handler reads;passed to what was read from a property;passed in a call that takes a list, or constructs;scope of a closure or environment that escapes;used by something not reckoned with | loop | handleEvent@97:391739 | `this.footer.invalidate();     this.programStatus.handleEvent(event);  ` |
| 20629 | 1,395 | 66,960 | environment | stored | passed to what was read from a property;scope of a closure or environment that escapes | - | requestViewRender@10:322223 | `this.handlingInput && !this.nextFrameForInput) {       this.nextFrameF` |
| 55493 | 1,386 | 66,528 | environment | stored | passed in a tail call;scope of a closure or environment that escapes | - | @26:1170040 | `event.type === "message_update") {       const runner = this._extensio` |
| 21068 | 1,287 | 61,776 | environment | other | STAYS: lent to what gives it back;one of several things a variable may hold (phi);in a variable that a handler reads;passed to what was read from a property;scope of a closure or environment that escapes;used by something not reckoned with | loop | renderLiveChildren@10:294739 | `this.changeReported = false;     const children = this.ownChildren(); ` |
| 21108 | 1,287 | 20,592 | array | stored | stored in a variable of an environment | loop | renderLiveChildren@10:294739 | `again = [];       for (let i = 0;i < changed.length; i++) {         co` |
| 43260 | 1,227 | 39,264 | string | not-analyzed | - | - | fg@21:76841 | `text}\x1B[39m`;   }   bg(color, text) {     const ansi = this.tokenAns` |
| 90855 | 1,212 | 58,176 | environment | stored | returned;scope of a closure or environment that escapes | - | @97:277533 | `getTui();       const value = Reflect.get(tui, property, tui);       i` |
| 90856 | 1,212 | 58,176 | environment | stored | returned;scope of a closure or environment that escapes | - | @97:277533 | `getTui();       const value = Reflect.get(tui, property, tui);       i` |
| 17576 | 1,155 | 36,960 | string | not-analyzed | - | loop | @10:234920 | `candidate}+`));     if (!name)       break;     if (seen.has(name))   ` |
| 145624 | 1,152 | 55,296 | environment | stored | passed to a function that was itself passed in;scope of a closure or environment that escapes | - | Promise@289:10 | `` |
| 145625 | 1,152 | 36,864 | promise-or-generator | not-analyzed | - | - | Promise@289:10 | `` |
| 145626 | 1,152 | 36,864 | closure | calls-only | passed to a function that was itself passed in | - | Promise@289:10 | `` |
| 145627 | 1,152 | 36,864 | closure | calls-only | passed to a function that was itself passed in | - | Promise@289:10 | `` |
| 70256 | 1,125 | 18,000 | array | other | stored in a variable of an environment;one of several things a variable may hold (phi);in a variable that a handler reads;iterated or spread | loop | @63:80847 | `row[1]];     let didClear = false;     for (const value of values) {  ` |
| 70258 | 1,125 | 18,000 | array | returned | returned | - | @63:80847 | `name, null];       }       yield [name, value];     }   } } var buildH` |
| 70259 | 1,125 | 18,000 | array | returned | returned | - | @63:80847 | `value];     }   } } var buildHeaders = (newHeaders) => {   const targe` |
| 90857 | 1,080 | 34,560 | closure | returned | returned | - | @97:277533 | `method = value;       return (...args) => {         const currentTui =` |
| 49496 | 1,062 | 50,976 | object | calls-only | passed to something else;passed in a tail call | - | declarationKey@26:729287 | `JSON.stringify({     name: tool.name,     description: tool.descriptio` |
| 90858 | 1,050 | 16,800 | array | calls-only | passed in a tail call | - | @97:277766 | `getTui();         if (currentTui !== methodTui) {           const curr` |
| 56932 | 900 | 28,800 | closure | calls-only | passed to what was read from a property | - | @49:20230 | `source, "", () => transformAssistant(msg, model, normalizeToolCallId))` |
| 56958 | 900 | 28,800 | object | returned | returned;one of several things a variable may hold (phi) | generic | getLastAssistantUsageInfo@49:11470 | `i };       }     }     if (Number.isFinite(message.timestamp)) {      ` |
| 75397 | 900 | 14,400 | array | calls-only | one of several things a variable may hold (phi);passed to a known function that lets it out | generic | convertResolvedMessages@67:36867 | `sources[i]] : [], undefined, (out) => {         const assistantMsg = {` |
| 75399 | 900 | 28,800 | closure | calls-only | passed to a known function that lets it out | generic | convertResolvedMessages@67:36867 | `undefined, (out) => {         const assistantMsg = {           role: "` |
| 146049 | 804 | 12,864 | array | returned | returned | - | performIteration@368:10 | `` |
| 48768 | 780 | 37,440 | object | calls-only | passed to what was read from a variable, not proven | - | @26:731102 | `{ ...partialMessage }           });           if (pending)            ` |
| 54792 | 750 | 48,000 | object | stored | stored in a property or an element;passed to something else | loop | @26:1182664 | `definition.name,       description: definition.description,       para` |
| 54794 | 750 | 48,000 | object | calls-only | one of several things a variable may hold (phi);passed to something else | loop | @26:1182664 | `definition.namespace } : {},       ...definition.annotations ? { annot` |
| 54796 | 750 | 48,000 | object | calls-only | one of several things a variable may hold (phi);passed to something else | loop | @26:1182664 | `{ ...definition.annotations } } : {},       ...definition.reachesTools` |
| 56930 | 750 | 36,000 | environment | other | passed in a tail call;scope of a closure or environment that escapes;used by something not reckoned with | - | @49:20230 | `msg.role === "toolResult") {       const normalizedId = toolCallIdMap.` |

## long60k

processes 1; heap bytes allocated (first VM of each process, cells and extra memory) 170,096,204; allocations made by compiled code 1,377,941 (52,240,446 bytes, 30.7% of the heap's bytes)

| class | allocations | share | bytes | share |
|---|---:|---:|---:|---:|
| stays | 17,569 | 1.3% | 546,384 | 1.0% |
| stays-past-phi | 3,617 | 0.3% | 103,200 | 0.2% |
| calls-only | 270,609 | 19.6% | 9,083,721 | 17.4% |
| returned | 140,250 | 10.2% | 7,122,160 | 13.6% |
| homed | 27,180 | 2.0% | 692,384 | 1.3% |
| stored | 387,007 | 28.1% | 13,675,611 | 26.2% |
| other | 319,888 | 23.2% | 14,758,912 | 28.3% |
| not-analyzed | 208,294 | 15.1% | 6,258,074 | 12.0% |
| elided | 3,513 | 0.3% | 0 | 0.0% |
| promoted | 14 | 0.0% | 0 | 0.0% |

frame-allocatable (stays or stays past a phi, size known when compiled): 19,290 (1.4%), 619,248 bytes

| kind | allocations | share | bytes | share |
|---|---:|---:|---:|---:|
| object | 425,550 | 30.9% | 19,299,604 | 36.9% |
| environment | 383,702 | 27.8% | 19,269,216 | 36.9% |
| array | 286,381 | 20.8% | 4,576,032 | 8.8% |
| closure | 139,301 | 10.1% | 4,454,880 | 8.5% |
| string | 111,821 | 8.1% | 3,575,801 | 6.8% |
| regexp | 24,251 | 1.8% | 776,032 | 1.5% |
| promise-or-generator | 6,821 | 0.5% | 287,264 | 0.5% |
| arguments | 114 | 0.0% | 1,617 | 0.0% |

| first reason | allocations | share |
|---|---:|---:|
| scope of a closure or environment that escapes | 273,135 | 19.8% |
| returned | 123,778 | 9.0% |
| (not analyzed: string) | 111,821 | 8.1% |
| one of several things a variable may hold (phi) | 110,876 | 8.0% |
| part of an object or an array that is made | 107,255 | 7.8% |
| in a variable that a handler reads | 105,257 | 7.6% |
| passed to what was read from a property | 104,648 | 7.6% |
| stored in a variable of an environment | 73,079 | 5.3% |
| stored in a property or an element | 72,344 | 5.3% |
| (not analyzed: array) | 44,852 | 3.3% |
| passed to something else | 43,310 | 3.1% |
| passed to what was read from a variable, not proven | 27,478 | 2.0% |
| receiver of a call of what was read from it or another | 24,581 | 1.8% |
| (not analyzed: regexp) | 24,251 | 1.8% |
| (not analyzed: object) | 22,946 | 1.7% |
| passed to one of the language's own functions | 19,339 | 1.4% |
| scope of a closure whose code may let its scope out | 18,350 | 1.3% |
| passed in a call that takes a list, or constructs | 17,620 | 1.3% |
| passed to a function that was itself passed in | 15,391 | 1.1% |
| passed to a known function that lets it out | 13,140 | 1.0% |
| (not analyzed: promise-or-generator) | 6,821 | 0.5% |
| yielded, awaited or kept by a generator | 6,593 | 0.5% |
| passed in a tail call | 3,640 | 0.3% |
| STAYS: nothing but this code sees it | 3,050 | 0.2% |
| used by something not reckoned with | 2,292 | 0.2% |
| STAYS: lent to what gives it back | 1,037 | 0.1% |
| (not analyzed: closure) | 872 | 0.1% |
| (not analyzed: arguments) | 114 | 0.0% |
| iterated or spread | 71 | 0.0% |

| site | count | bytes | kind | class | reasons | in | code | text |
|---:|---:|---:|---|---|---|---|---|---|
| 36775 | 39,106 | 1,877,088 | environment | other | passed to what was read from a property;scope of a closure or environment that escapes;used by something not reckoned with | - | getMatcher@20:13803 | `this.multiRegexes[index])           return this.multiRegexes[index];  ` |
| 43260 | 38,033 | 1,217,056 | string | not-analyzed | - | - | fg@21:76841 | `text}\x1B[39m`;   }   bg(color, text) {     const ansi = this.tokenAns` |
| 19232 | 27,588 | 1,324,224 | object | returned | returned | - | intersect@10:634839 | `Math.max(0, bottom - y) }; } function renderCached(context, component,` |
| 21068 | 25,093 | 1,204,464 | environment | other | STAYS: lent to what gives it back;one of several things a variable may hold (phi);in a variable that a handler reads;passed to what was read from a property;scope of a closure or environment that escapes;used by something not reckoned with | loop | renderLiveChildren@10:294739 | `this.changeReported = false;     const children = this.ownChildren(); ` |
| 21108 | 25,093 | 401,488 | array | stored | stored in a variable of an environment | loop | renderLiveChildren@10:294739 | `again = [];       for (let i = 0;i < changed.length; i++) {         co` |
| 19014 | 25,080 | 1,203,840 | environment | other | passed to what was read from a property;scope of a closure or environment that escapes;used by something not reckoned with | loop | layoutComponent@10:636663 | `Math.max(1, Math.floor(width));   const node = getLayoutNode(component` |
| 19015 | 25,080 | 1,203,840 | environment | other | STAYS: lent to what gives it back;passed to what was read from a property;scope of a closure or environment that escapes;used by something not reckoned with | loop | layoutComponent@10:636663 | `Math.max(1, Math.floor(width));   const node = getLayoutNode(component` |
| 39169 | 21,385 | 1,026,480 | environment | other | passed to what was read from a property;passed to what was read from a variable, not proven;scope of a closure or environment that escapes;used by something not reckoned with | - | @21:29990 | `textBuffer)       return;     const formatter = getActiveFormatter(sco` |
| 38978 | 20,516 | 656,512 | string | not-analyzed | - | - | spanClass@21:27832 | `node.kind}`; } function visitTokenTree(root, classPrefix, text, open, ` |
| 36923 | 19,198 | 614,336 | object | not-analyzed | - | - | Response@20:875 | `mode.data === undefined)         mode.data = {};       this.data = mod` |
| 37086 | 19,198 | 307,168 | array | other | one of several things a variable may hold (phi);in a variable that a handler reads;iterated or spread | - | doBeginMatch@20:29489 | `newMode["on:begin"]];         for (const cb of beforeCallbacks) {     ` |
| 37123 | 19,198 | 614,336 | object | stored | part of an object or an array that is made | - | startNewMode@20:28361 | `top } });         return top;       }       function endOfMode(mode, m` |
| 37124 | 19,198 | 614,336 | object | calls-only | passed to one of the language's own functions | - | startNewMode@20:28361 | `top } });         return top;       }       function endOfMode(mode, m` |
| 17893 | 17,556 | 561,792 | object | calls-only | passed to what was read from a property | - | renderCached@10:635133 | `});   else {     known.others ??= new Map;     known.others.set(safeWi` |
| 19018 | 17,556 | 842,688 | object | stored | STAYS: lent to what gives it back;part of an object or an array that is made | - | layoutComponent@10:636663 | `allocatedHeight };     return {       component,       rect,       cli` |
| 19019 | 17,556 | 280,896 | array | stored | part of an object or an array that is made | - | layoutComponent@10:636663 | `intersect(clip, rect),       children: [],       lines,       lineOffs` |
| 19021 | 17,556 | 1,404,480 | object | returned | returned | - | layoutComponent@10:636663 | `,       layer: 0     };   }   if (node.type === "scroll") {     const ` |
| 19084 | 15,083 | 723,984 | environment | other | passed to what was read from a property;scope of a closure or environment that escapes;used by something not reckoned with | - | setRenderOwner@10:287027 | `liveRenderOwners(child);   if (owners === undefined)     renderOwners.` |
| 21214 | 11,616 | 185,856 | array | not-analyzed | - | - | map@360:10 | `` |
| 21397 | 11,096 | 532,608 | environment | other | STAYS: lent to what gives it back;one of several things a variable may hold (phi);passed to a known function that lets it out;scope of a closure whose code may let its scope out;used by something not reckoned with | loop | renderInlineTokens@10:559616 | `styleContext ?? this.getDefaultInlineStyleContext();     const { apply` |
| 21401 | 11,096 | 355,072 | closure | stays | - | loop | renderInlineTokens@10:559616 | `applyText, stylePrefix } = resolvedStyleContext;     const applyTextWi` |
| 36982 | 10,258 | 164,128 | array | stored | part of an object or an array that is made | - | openNode@20:2660 | `, children: [] };       this.add(node);       this.stack.push(node);  ` |
| 36983 | 10,258 | 328,256 | object | calls-only | passed to what was read from a property | - | openNode@20:2660 | `, children: [] };       this.add(node);       this.stack.push(node);  ` |
| 38817 | 10,258 | 328,256 | string | not-analyzed | - | - | @21:29014 | `className}">`;     return true;   }, () => {     html += SPAN_CLOSE;  ` |
| 18409 | 10,037 | 481,776 | object | returned | returned | - | renderChildForContainer@10:290132 | `live.revision }; } function childChangedFrom(before, index, child, ren` |
| 14228 | 10,024 | 481,152 | environment | stored | one of several things a variable may hold (phi);passed to what was read from a variable, not proven;scope of a closure or environment that escapes | - | push@7:2828 | `event.type === "text_delta" \|\| event.type === "thinking_delta") {     ` |
| 21100 | 10,012 | 160,192 | array | stored | stored in a property or an element | loop | renderLiveChildren@10:294739 | `changed.length > 0)       this.changedChildren = [];     const renderA` |
| 56806 | 9,563 | 459,024 | environment | other | one of several things a variable may hold (phi);passed to what was read from a property;scope of a closure or environment that escapes;used by something not reckoned with | loop | inlineTokens@31:37709 | `e; ) {       if (e.length < i)         i = e.length;       else {     ` |
| 56811 | 9,561 | 305,952 | object | calls-only | passed to something else | loop | @31:38937 | `a.call({ lexer: this }, e, t)) ? (e = e.substring(o.raw.length), t.pus` |
| 56276 | 9,247 | 147,952 | array | calls-only | passed to what was read from a property;passed in a call that takes a list, or constructs | - | @31:52536 | `u.apply(r, p);             return c === false && (c = a.apply(r, p)), ` |
| 56937 | 8,639 | 414,672 | environment | other | one of several things a variable may hold (phi);passed to what was read from a property;scope of a closure or environment that escapes;used by something not reckoned with | loop | blockTokens@31:33531 | `e; ) {       if (e.length < s)         s = e.length;       else {     ` |
| 56941 | 8,637 | 276,384 | object | calls-only | passed to something else | loop | @31:33908 | `o.call({ lexer: this }, e, t)) ? (e = e.substring(r.raw.length), t.pus` |
| 17781 | 7,796 | 124,736 | array | returned | returned | - | wrapSingleLine@10:157600 | `line];   if (width > 0 && Number.isInteger(width) && isPrintableAscii(` |
| 56141 | 7,189 | 345,072 | object | returned | returned | - | inlineText@31:32152 | `n };     }   } }; var x = class l {   tokens;   options;   state;   in` |
| 56198 | 7,189 | 230,048 | object | calls-only | passed to a function that was itself passed in | - | @31:40560 | `h.call({ lexer: this }, p), typeof c == "number" && c >= 0 && (a = Mat` |
| 56823 | 7,189 | 230,048 | closure | calls-only | passed to what was read from a property | generic | inlineTokens@31:37709 | `this.options.extensions.startInline.forEach((h) => {           c = h.c` |
| 56814 | 7,187 | 459,968 | environment | other | one of several things a variable may hold (phi);passed to what was read from a property;scope of a closure or environment that escapes;used by something not reckoned with | loop | inlineTokens@31:37709 | `this.options.extensions?.startInline) {         let a = 1 / 0, p = e.s` |
| 56148 | 7,113 | 113,808 | array | stored | returned;part of an object or an array that is made;one of several things a variable may hold (phi) | - | inline@31:37051 | `this.inlineQueue.push({ src: e, tokens: t }), t;   }   linkInText(e) {` |
| 56149 | 7,113 | 227,616 | object | calls-only | passed to what was read from a property | - | inline@31:37051 | `t }), t;   }   linkInText(e) {     if (!e.includes("["))       return ` |
| 43149 | 6,596 | 316,608 | object | calls-only | one of several things a variable may hold (phi);passed to something else | generic | visitTokenTree@21:27979 | `className !== undefined });     }   }   return true; } function tokenT` |

## replay101

processes 2; heap bytes allocated (first VM of each process, cells and extra memory) 12,752,322,172; allocations made by compiled code 6,386,385 (244,641,338 bytes, 1.9% of the heap's bytes)

| class | allocations | share | bytes | share |
|---|---:|---:|---:|---:|
| stays | 7,498 | 0.1% | 225,472 | 0.1% |
| stays-past-phi | 8,171 | 0.1% | 418,400 | 0.2% |
| calls-only | 1,882,004 | 29.5% | 58,247,938 | 23.8% |
| returned | 787,748 | 12.3% | 29,463,648 | 12.0% |
| homed | 33,130 | 0.5% | 1,059,008 | 0.4% |
| stored | 1,459,556 | 22.9% | 54,184,886 | 22.1% |
| other | 1,681,601 | 26.3% | 81,670,352 | 33.4% |
| not-analyzed | 491,904 | 7.7% | 19,371,634 | 7.9% |
| elided | 29,721 | 0.5% | 0 | 0.0% |
| promoted | 5,052 | 0.1% | 0 | 0.0% |

frame-allocatable (stays or stays past a phi, size known when compiled): 15,667 (0.2%), 643,840 bytes

| kind | allocations | share | bytes | share |
|---|---:|---:|---:|---:|
| environment | 2,304,318 | 36.1% | 115,126,976 | 47.1% |
| closure | 1,410,822 | 22.1% | 44,974,464 | 18.4% |
| object | 1,201,848 | 18.8% | 53,355,752 | 21.8% |
| array | 1,142,770 | 17.9% | 18,223,472 | 7.4% |
| promise-or-generator | 163,316 | 2.6% | 7,738,848 | 3.2% |
| string | 124,463 | 1.9% | 3,982,752 | 1.6% |
| regexp | 38,620 | 0.6% | 1,235,840 | 0.5% |
| arguments | 228 | 0.0% | 3,234 | 0.0% |

| first reason | allocations | share |
|---|---:|---:|
| one of several things a variable may hold (phi) | 927,877 | 14.5% |
| scope of a closure or environment that escapes | 768,441 | 12.0% |
| in a variable that a handler reads | 711,649 | 11.1% |
| scope of a closure whose code may let its scope out | 604,008 | 9.5% |
| passed to a known function that lets it out | 536,130 | 8.4% |
| returned | 506,571 | 7.9% |
| passed to what was read from a property | 495,798 | 7.8% |
| stored in a property or an element | 447,710 | 7.0% |
| passed in a tail call | 289,136 | 4.5% |
| (not analyzed: promise-or-generator) | 163,316 | 2.6% |
| yielded, awaited or kept by a generator | 136,878 | 2.1% |
| (not analyzed: string) | 124,463 | 1.9% |
| part of an object or an array that is made | 120,958 | 1.9% |
| (not analyzed: array) | 114,336 | 1.8% |
| stored in a variable of an environment | 85,430 | 1.3% |
| passed to something else | 52,182 | 0.8% |
| receiver of a call of what was read from it or another | 52,014 | 0.8% |
| (not analyzed: object) | 51,720 | 0.8% |
| passed in a call that takes a list, or constructs | 46,437 | 0.7% |
| (not analyzed: regexp) | 38,620 | 0.6% |
| passed to a function that was itself passed in | 34,358 | 0.5% |
| passed to what was read from a variable, not proven | 30,828 | 0.5% |
| (not analyzed: closure) | 18,072 | 0.3% |
| STAYS: nothing but this code sees it | 10,379 | 0.2% |
| used by something not reckoned with | 10,170 | 0.2% |
| passed to one of the language's own functions | 6,308 | 0.1% |
| iterated or spread | 1,260 | 0.0% |
| STAYS: lent to what gives it back | 1,108 | 0.0% |
| (not analyzed: arguments) | 228 | 0.0% |

| site | count | bytes | kind | class | reasons | in | code | text |
|---:|---:|---:|---|---|---|---|---|---|
| 56926 | 511,060 | 24,530,880 | environment | other | one of several things a variable may hold (phi);in a variable that a handler reads;passed to what was read from a property;passed in a tail call;scope of a closure or environment that escapes;used by something not reckoned with | - | @49:20230 | `source.content == null ? { ...source, content: [] } : source;     if (` |
| 75295 | 511,060 | 24,530,880 | environment | other | STAYS: lent to what gives it back;one of several things a variable may hold (phi);scope of a closure or environment that escapes;scope of a closure whose code may let its scope out;used by something not reckoned with | loop | convertResolvedMessages@67:36867 | `i < transformedMessages.length; i++) {     const msg = transformedMess` |
| 56932 | 254,520 | 8,144,640 | closure | calls-only | passed to what was read from a property | - | @49:20230 | `source, "", () => transformAssistant(msg, model, normalizeToolCallId))` |
| 56958 | 254,520 | 8,144,640 | object | returned | returned;one of several things a variable may hold (phi) | generic | getLastAssistantUsageInfo@49:11470 | `i };       }     }     if (Number.isFinite(message.timestamp)) {      ` |
| 75397 | 254,520 | 4,072,320 | array | calls-only | one of several things a variable may hold (phi);passed to a known function that lets it out | generic | convertResolvedMessages@67:36867 | `sources[i]] : [], undefined, (out) => {         const assistantMsg = {` |
| 75399 | 254,520 | 8,144,640 | closure | calls-only | passed to a known function that lets it out | generic | convertResolvedMessages@67:36867 | `undefined, (out) => {         const assistantMsg = {           role: "` |
| 56930 | 204,020 | 9,792,960 | environment | other | passed in a tail call;scope of a closure or environment that escapes;used by something not reckoned with | - | @49:20230 | `msg.role === "toolResult") {       const normalizedId = toolCallIdMap.` |
| 56931 | 204,020 | 6,528,640 | closure | calls-only | passed in a tail call | - | @49:20230 | `msg;       const make = () => {         const imageAware = vision ? ms` |
| 75400 | 204,020 | 9,792,960 | environment | stored | STAYS: lent to what gives it back;one of several things a variable may hold (phi);scope of a closure whose code may let its scope out | generic | convertResolvedMessages@67:36867 | `msg.role === "toolResult") {       let j = i;       while (j < transfo` |
| 75412 | 204,020 | 6,528,640 | closure | calls-only | passed to a known function that lets it out | generic | convertResolvedMessages@67:36867 | `unitExtra, (out) => {         const imageBlocks = [];         for (con` |
| 146007 | 176,788 | 5,657,216 | object | returned | returned | - | generatorResume@345:10 | `` |
| 14228 | 169,478 | 8,134,944 | environment | stored | one of several things a variable may hold (phi);passed to what was read from a variable, not proven;scope of a closure or environment that escapes | - | push@7:2828 | `event.type === "text_delta" \|\| event.type === "thinking_delta") {     ` |
| 44375 | 130,290 | 6,253,920 | object | returned | returned | - | flushSseEvent@25:583 | `state.raw   };   state.event = null;   state.data = [];   state.raw = ` |
| 44376 | 130,290 | 2,084,640 | array | stored | stored in a property or an element | - | flushSseEvent@25:583 | `state.data = [];   state.raw = [];   return event; } function decodeSs` |
| 44377 | 130,290 | 2,084,640 | array | stored | stored in a property or an element | - | flushSseEvent@25:583 | `state.raw = [];   return event; } function decodeSseLine(line, state, ` |
| 75769 | 121,402 | 5,827,296 | object | calls-only | passed to what was read from a property | loop | @67:8085 | `output             });           }           if (choice?.delta?.tool_c` |
| 56928 | 51,510 | 2,472,480 | environment | other | passed in a tail call;scope of a closure or environment that escapes;used by something not reckoned with | - | @49:20230 | `msg.role === "user") {       if (vision \|\| !Array.isArray(msg.content)` |
| 56929 | 51,510 | 1,648,320 | closure | calls-only | passed in a tail call | - | @49:20230 | `content = msg.content;       const make = () => ({         ...msg,    ` |
| 75394 | 51,510 | 824,160 | array | calls-only | one of several things a variable may hold (phi);passed to a known function that lets it out | generic | convertResolvedMessages@67:36867 | `sources[i]] : [], undefined, (out) => {         if (typeof msg.content` |
| 75396 | 51,510 | 1,648,320 | closure | calls-only | passed to a known function that lets it out | generic | convertResolvedMessages@67:36867 | `undefined, (out) => {         if (typeof msg.content === "string") {  ` |
| 21068 | 28,332 | 1,359,936 | environment | other | STAYS: lent to what gives it back;one of several things a variable may hold (phi);in a variable that a handler reads;passed to what was read from a property;scope of a closure or environment that escapes;used by something not reckoned with | loop | renderLiveChildren@10:294739 | `this.changeReported = false;     const children = this.ownChildren(); ` |
| 21108 | 28,332 | 453,312 | array | stored | stored in a variable of an environment | loop | renderLiveChildren@10:294739 | `again = [];       for (let i = 0;i < changed.length; i++) {         co` |
| 19084 | 23,852 | 1,144,896 | environment | other | passed to what was read from a property;scope of a closure or environment that escapes;used by something not reckoned with | - | setRenderOwner@10:287027 | `liveRenderOwners(child);   if (owners === undefined)     renderOwners.` |
| 93037 | 18,790 | 901,920 | environment | stored | in a variable that a handler reads;passed to what was read from a property;scope of a closure or environment that escapes | - | @97:391487 | `this.isInitialized)           this.handleEvent(event);         else   ` |
| 93981 | 18,790 | 901,920 | environment | other | STAYS: lent to what gives it back;stored in a property or an element;one of several things a variable may hold (phi);in a variable that a handler reads;passed to what was read from a property;passed in a call that takes a list, or constructs;scope of a closure or environment that escapes;used by something not reckoned with | loop | handleEvent@97:391739 | `this.footer.invalidate();     this.programStatus.handleEvent(event);  ` |
| 55493 | 18,588 | 892,224 | environment | stored | passed in a tail call;scope of a closure or environment that escapes | - | @26:1170040 | `event.type === "message_update") {       const runner = this._extensio` |
| 43260 | 18,367 | 587,744 | string | not-analyzed | - | - | fg@21:76841 | `text}\x1B[39m`;   }   bg(color, text) {     const ansi = this.tokenAns` |
| 20629 | 18,046 | 866,208 | environment | stored | passed to what was read from a property;scope of a closure or environment that escapes | - | requestViewRender@10:322223 | `this.handlingInput && !this.nextFrameForInput) {       this.nextFrameF` |
| 90855 | 16,239 | 779,472 | environment | stored | returned;scope of a closure or environment that escapes | - | @97:277533 | `getTui();       const value = Reflect.get(tui, property, tui);       i` |
| 90856 | 16,239 | 779,472 | environment | stored | returned;scope of a closure or environment that escapes | - | @97:277533 | `getTui();       const value = Reflect.get(tui, property, tui);       i` |
| 145624 | 15,360 | 737,280 | environment | stored | passed to a function that was itself passed in;scope of a closure or environment that escapes | - | Promise@289:10 | `` |
| 145625 | 15,360 | 491,520 | promise-or-generator | not-analyzed | - | - | Promise@289:10 | `` |
| 145626 | 15,360 | 491,520 | closure | calls-only | passed to a function that was itself passed in | - | Promise@289:10 | `` |
| 145627 | 15,360 | 491,520 | closure | calls-only | passed to a function that was itself passed in | - | Promise@289:10 | `` |
| 70256 | 15,150 | 242,400 | array | other | stored in a variable of an environment;one of several things a variable may hold (phi);in a variable that a handler reads;iterated or spread | loop | @63:80847 | `row[1]];     let didClear = false;     for (const value of values) {  ` |
| 70258 | 15,150 | 242,400 | array | returned | returned | - | @63:80847 | `name, null];       }       yield [name, value];     }   } } var buildH` |
| 70259 | 15,150 | 242,400 | array | returned | returned | - | @63:80847 | `value];     }   } } var buildHeaders = (newHeaders) => {   const targe` |
| 90857 | 13,764 | 440,448 | closure | returned | returned | - | @97:277533 | `method = value;       return (...args) => {         const currentTui =` |
| 90858 | 13,174 | 210,784 | array | calls-only | passed in a tail call | - | @97:277766 | `getTui();         if (currentTui !== methodTui) {           const curr` |
| 19232 | 11,451 | 549,648 | object | returned | returned | - | intersect@10:634839 | `Math.max(0, bottom - y) }; } function renderCached(context, component,` |

## restored6000

processes 1; heap bytes allocated (first VM of each process, cells and extra memory) 261,066,515; allocations made by compiled code 2,442,212 (88,150,293 bytes, 33.8% of the heap's bytes)

| class | allocations | share | bytes | share |
|---|---:|---:|---:|---:|
| stays | 276 | 0.0% | 8,128 | 0.0% |
| stays-past-phi | 277 | 0.0% | 9,360 | 0.0% |
| calls-only | 1,039,515 | 42.6% | 27,769,513 | 31.5% |
| returned | 224,835 | 9.2% | 7,218,048 | 8.2% |
| homed | 1,414 | 0.1% | 54,880 | 0.1% |
| stored | 86,370 | 3.5% | 3,078,651 | 3.5% |
| other | 984,609 | 40.3% | 47,514,720 | 53.9% |
| not-analyzed | 102,716 | 4.2% | 2,496,993 | 2.8% |
| elided | 1,633 | 0.1% | 0 | 0.0% |
| promoted | 567 | 0.0% | 0 | 0.0% |

frame-allocatable (stays or stays past a phi, size known when compiled): 552 (0.0%), 17,472 bytes

| kind | allocations | share | bytes | share |
|---|---:|---:|---:|---:|
| environment | 1,008,210 | 41.3% | 48,856,912 | 55.4% |
| closure | 605,442 | 24.8% | 19,354,304 | 22.0% |
| array | 505,965 | 20.7% | 8,119,840 | 9.2% |
| object | 296,312 | 12.1% | 10,791,940 | 12.2% |
| promise-or-generator | 13,336 | 0.5% | 614,896 | 0.7% |
| string | 11,738 | 0.5% | 375,616 | 0.4% |
| regexp | 1,099 | 0.0% | 35,168 | 0.0% |
| arguments | 110 | 0.0% | 1,617 | 0.0% |

| first reason | allocations | share |
|---|---:|---:|
| one of several things a variable may hold (phi) | 586,249 | 24.0% |
| scope of a closure whose code may let its scope out | 388,791 | 15.9% |
| in a variable that a handler reads | 388,055 | 15.9% |
| passed to a known function that lets it out | 383,189 | 15.7% |
| passed to what was read from a property | 238,415 | 9.8% |
| scope of a closure or environment that escapes | 228,902 | 9.4% |
| (not analyzed: array) | 67,758 | 2.8% |
| returned | 33,523 | 1.4% |
| stored in a property or an element | 30,460 | 1.2% |
| (not analyzed: promise-or-generator) | 13,336 | 0.5% |
| (not analyzed: string) | 11,738 | 0.5% |
| passed to a function that was itself passed in | 10,411 | 0.4% |
| stored in a variable of an environment | 10,237 | 0.4% |
| yielded, awaited or kept by a generator | 10,233 | 0.4% |
| passed in a call that takes a list, or constructs | 9,278 | 0.4% |
| (not analyzed: object) | 7,603 | 0.3% |
| passed to something else | 7,544 | 0.3% |
| part of an object or an array that is made | 4,379 | 0.2% |
| passed to what was read from a variable, not proven | 2,910 | 0.1% |
| passed in a tail call | 2,675 | 0.1% |
| (not analyzed: closure) | 1,874 | 0.1% |
| (not analyzed: regexp) | 1,099 | 0.0% |
| used by something not reckoned with | 997 | 0.0% |
| STAYS: nothing but this code sees it | 953 | 0.0% |
| receiver of a call of what was read from it or another | 773 | 0.0% |
| passed to one of the language's own functions | 488 | 0.0% |
| iterated or spread | 146 | 0.0% |
| (not analyzed: arguments) | 110 | 0.0% |
| STAYS: lent to what gives it back | 86 | 0.0% |

| site | count | bytes | kind | class | reasons | in | code | text |
|---:|---:|---:|---|---|---|---|---|---|
| 56926 | 382,032 | 18,337,536 | environment | other | one of several things a variable may hold (phi);in a variable that a handler reads;passed to what was read from a property;passed in a tail call;scope of a closure or environment that escapes;used by something not reckoned with | - | @49:20230 | `source.content == null ? { ...source, content: [] } : source;     if (` |
| 75295 | 382,032 | 18,337,536 | environment | other | STAYS: lent to what gives it back;one of several things a variable may hold (phi);scope of a closure or environment that escapes;scope of a closure whose code may let its scope out;used by something not reckoned with | loop | convertResolvedMessages@67:36867 | `i < transformedMessages.length; i++) {     const msg = transformedMess` |
| 56928 | 191,016 | 9,168,768 | environment | other | passed in a tail call;scope of a closure or environment that escapes;used by something not reckoned with | - | @49:20230 | `msg.role === "user") {       if (vision \|\| !Array.isArray(msg.content)` |
| 75394 | 191,016 | 3,056,256 | array | calls-only | one of several things a variable may hold (phi);passed to a known function that lets it out | generic | convertResolvedMessages@67:36867 | `sources[i]] : [], undefined, (out) => {         if (typeof msg.content` |
| 75396 | 191,016 | 6,112,512 | closure | calls-only | passed to a known function that lets it out | generic | convertResolvedMessages@67:36867 | `undefined, (out) => {         if (typeof msg.content === "string") {  ` |
| 56932 | 190,953 | 6,110,496 | closure | calls-only | passed to what was read from a property | - | @49:20230 | `source, "", () => transformAssistant(msg, model, normalizeToolCallId))` |
| 75397 | 190,953 | 3,055,248 | array | calls-only | one of several things a variable may hold (phi);passed to a known function that lets it out | generic | convertResolvedMessages@67:36867 | `sources[i]] : [], undefined, (out) => {         const assistantMsg = {` |
| 75399 | 190,953 | 6,110,496 | closure | calls-only | passed to a known function that lets it out | generic | convertResolvedMessages@67:36867 | `undefined, (out) => {         const assistantMsg = {           role: "` |
| 56958 | 189,000 | 6,048,000 | object | returned | returned;one of several things a variable may hold (phi) | generic | getLastAssistantUsageInfo@49:11470 | `i };       }     }     if (Number.isFinite(message.timestamp)) {      ` |
| 67747 | 18,496 | 887,808 | object | calls-only | passed to what was read from a property | - | set@51:445 | `});   }   finish(exclusive) {     const order = exclusive ? this.base ` |
| 14228 | 7,056 | 338,688 | environment | stored | one of several things a variable may hold (phi);passed to what was read from a variable, not proven;scope of a closure or environment that escapes | - | push@7:2828 | `event.type === "text_delta" \|\| event.type === "thinking_delta") {     ` |
| 21906 | 6,189 | 198,048 | object | not-analyzed | - | - | ObjectSnapshot@14:310 | `this.keys = keys;     this.values = values;   } }  class ArraySnapshot` |
| 21930 | 6,189 | 99,024 | array | calls-only | one of several things a variable may hold (phi);passed in a call that takes a list, or constructs | loop | snapshot@14:757 | `new Array(keys.length);       for (let i = 0;i < keys.length; i++) {  ` |
| 44903 | 6,127 | 98,032 | array | returned | returned | - | sessionEntryToContextMessages@26:550020 | `message];   }   if (entry.type === "custom_message") {     return [   ` |
| 21927 | 6,126 | 196,032 | string | not-analyzed | - | - | encodeItem@14:6407 | `JSON.stringify(item) ?? "null"}`); } function jsonBodyParts(body, key,` |
| 21928 | 6,126 | 98,016 | array | calls-only | passed in a call that takes a list, or constructs | - | @14:2959 | `text]); var EMPTY = new Blob([]); function conversationFor(key) {   re` |
| 56850 | 6,123 | 391,872 | environment | other | passed to what was read from a property;scope of a closure or environment that escapes;used by something not reckoned with | - | transformAssistant@49:18246 | `assistantMsg.provider === model.provider && assistantMsg.api === model` |
| 56851 | 6,123 | 391,872 | environment | other | passed to what was read from a property;scope of a closure or environment that escapes;used by something not reckoned with | - | transformAssistant@49:18246 | `assistantMsg.provider === model.provider && assistantMsg.api === model` |
| 56852 | 6,123 | 97,968 | array | stored | stored in a variable of an environment | - | transformAssistant@49:18246 | `transformedContent = [];   assistantMsg.content.forEach((block) => {  ` |
| 56858 | 6,123 | 293,904 | object | returned | returned | - | transformAssistant@49:18246 | `}; } function containsOnlyText(blocks) {   for (const block of blocks)` |
| 67867 | 6,123 | 97,968 | array | stored | part of an object or an array that is made;passed to a function that was itself passed in | loop | unit@51:3771 | `order.set(position, sources[0], undefined);     const items = [];     ` |
| 67868 | 6,123 | 489,840 | object | calls-only | passed to what was read from a property | loop | unit@51:3771 | `undefined       };       order.set(position, sources[0], kept);       ` |
| 74739 | 6,123 | 97,968 | array | not-analyzed | - | - | map@360:10 | `` |
| 74746 | 6,123 | 97,968 | array | not-analyzed | - | - | map@360:10 | `` |
| 74750 | 6,123 | 97,968 | array | not-analyzed | - | - | filter@325:10 | `` |
| 74880 | 6,123 | 195,936 | object | calls-only | passed to what was read from a property | - | @67:40190 | `compat.requiresNonNullAssistantContent ? "" : null         };         ` |
| 74882 | 6,123 | 97,968 | array | not-analyzed | - | - | filter@325:10 | `` |
| 74884 | 6,123 | 97,968 | array | not-analyzed | - | - | filter@325:10 | `` |
| 74886 | 6,123 | 97,968 | array | not-analyzed | - | - | map@360:10 | `` |
| 74888 | 6,123 | 195,936 | object | stored | stored in a property or an element | loop | @67:40511 | `sanitizeSurrogates(block.text)         }));         const assistantTex` |
| 74892 | 6,123 | 97,968 | array | not-analyzed | - | - | map@360:10 | `` |
| 74893 | 6,123 | 97,968 | array | not-analyzed | - | - | filter@325:10 | `` |
| 74895 | 6,123 | 97,968 | array | not-analyzed | - | - | filter@325:10 | `` |
| 74899 | 6,123 | 97,968 | array | not-analyzed | - | - | filter@325:10 | `` |
| 54818 | 6,001 | 96,016 | array | returned | returned | - | @26:1192124 | `entry.message] : []);     if (systemMessages.length === 0)       retur` |
| 48071 | 6,000 | 288,000 | environment | stored | passed to what was read from a property;scope of a closure or environment that escapes | loop | projectContextEntry@26:551925 | `sessionEntryToContextMessages(entry);   if (!edit)     return messages` |
| 48074 | 6,000 | 192,000 | object | stored | stored in a property or an element | loop | @26:553064 | `projectContextEntry(sourceEntry, edits.get(sourceEntry.id))   }));   r` |
| 74780 | 6,000 | 192,000 | object | calls-only | passed to what was read from a property | - | @67:39186 | `sanitizeSurrogates(msg.content)           });           return true;  ` |
| 146007 | 4,410 | 141,120 | object | returned | returned | - | generatorResume@345:10 | `` |
| 67776 | 3,123 | 99,936 | object | calls-only | passed to what was read from a property | - | derive@51:5293 | `});     return value;   }   sentValues() {     return new SentValues(t` |

## resume2292

processes 1; heap bytes allocated (first VM of each process, cells and extra memory) 288,154,834; allocations made by compiled code 1,856,667 (69,249,927 bytes, 24.0% of the heap's bytes)

| class | allocations | share | bytes | share |
|---|---:|---:|---:|---:|
| stays | 30,634 | 1.6% | 908,048 | 1.3% |
| stays-past-phi | 4,808 | 0.3% | 81,824 | 0.1% |
| calls-only | 451,090 | 24.3% | 15,540,601 | 22.4% |
| returned | 128,395 | 6.9% | 5,694,608 | 8.2% |
| homed | 52,048 | 2.8% | 1,202,784 | 1.7% |
| stored | 493,999 | 26.6% | 16,766,363 | 24.2% |
| other | 356,541 | 19.2% | 16,575,120 | 23.9% |
| not-analyzed | 329,652 | 17.8% | 12,480,579 | 18.0% |
| elided | 9,495 | 0.5% | 0 | 0.0% |
| promoted | 5 | 0.0% | 0 | 0.0% |

frame-allocatable (stays or stays past a phi, size known when compiled): 26,305 (1.4%), 843,680 bytes

| kind | allocations | share | bytes | share |
|---|---:|---:|---:|---:|
| object | 484,207 | 26.1% | 23,733,028 | 34.3% |
| environment | 459,984 | 24.8% | 23,493,920 | 33.9% |
| array | 455,633 | 24.5% | 7,383,664 | 10.7% |
| closure | 239,688 | 12.9% | 7,666,272 | 11.1% |
| string | 159,508 | 8.6% | 5,104,224 | 7.4% |
| regexp | 55,920 | 3.0% | 1,789,440 | 2.6% |
| promise-or-generator | 1,653 | 0.1% | 79,280 | 0.1% |
| arguments | 74 | 0.0% | 99 | 0.0% |

| first reason | allocations | share |
|---|---:|---:|
| scope of a closure or environment that escapes | 323,340 | 17.4% |
| one of several things a variable may hold (phi) | 175,912 | 9.5% |
| (not analyzed: string) | 159,508 | 8.6% |
| in a variable that a handler reads | 137,298 | 7.4% |
| passed to what was read from a property | 134,020 | 7.2% |
| returned | 115,143 | 6.2% |
| stored in a property or an element | 109,650 | 5.9% |
| part of an object or an array that is made | 104,844 | 5.6% |
| passed to something else | 83,825 | 4.5% |
| receiver of a call of what was read from it or another | 80,704 | 4.3% |
| stored in a variable of an environment | 78,422 | 4.2% |
| (not analyzed: object) | 70,183 | 3.8% |
| (not analyzed: regexp) | 55,920 | 3.0% |
| (not analyzed: array) | 50,895 | 2.7% |
| passed in a call that takes a list, or constructs | 50,662 | 2.7% |
| passed to a function that was itself passed in | 25,745 | 1.4% |
| scope of a closure whose code may let its scope out | 24,618 | 1.3% |
| passed to what was read from a variable, not proven | 21,989 | 1.2% |
| passed to one of the language's own functions | 18,549 | 1.0% |
| passed to a known function that lets it out | 17,777 | 1.0% |
| STAYS: nothing but this code sees it | 6,335 | 0.3% |
| passed in a tail call | 4,685 | 0.3% |
| used by something not reckoned with | 1,864 | 0.1% |
| (not analyzed: promise-or-generator) | 1,653 | 0.1% |
| yielded, awaited or kept by a generator | 1,448 | 0.1% |
| STAYS: lent to what gives it back | 810 | 0.0% |
| (not analyzed: closure) | 770 | 0.0% |
| (not analyzed: arguments) | 74 | 0.0% |
| iterated or spread | 24 | 0.0% |

| site | count | bytes | kind | class | reasons | in | code | text |
|---:|---:|---:|---|---|---|---|---|---|
| 43260 | 51,692 | 1,654,144 | string | not-analyzed | - | - | fg@21:76841 | `text}\x1B[39m`;   }   bg(color, text) {     const ansi = this.tokenAns` |
| 36775 | 37,612 | 1,805,376 | environment | other | passed to what was read from a property;scope of a closure or environment that escapes;used by something not reckoned with | - | getMatcher@20:13803 | `this.multiRegexes[index])           return this.multiRegexes[index];  ` |
| 56276 | 24,818 | 397,088 | array | calls-only | passed to what was read from a property;passed in a call that takes a list, or constructs | - | @31:52536 | `u.apply(r, p);             return c === false && (c = a.apply(r, p)), ` |
| 56806 | 24,818 | 1,191,264 | environment | other | one of several things a variable may hold (phi);passed to what was read from a property;scope of a closure or environment that escapes;used by something not reckoned with | loop | inlineTokens@31:37709 | `e; ) {       if (e.length < i)         i = e.length;       else {     ` |
| 56811 | 24,816 | 794,112 | object | calls-only | passed to something else | loop | @31:38937 | `a.call({ lexer: this }, e, t)) ? (e = e.substring(o.raw.length), t.pus` |
| 17781 | 22,620 | 361,920 | array | returned | returned | - | wrapSingleLine@10:157600 | `line];   if (width > 0 && Number.isInteger(width) && isPrintableAscii(` |
| 39169 | 21,532 | 1,033,536 | environment | other | passed to what was read from a property;passed to what was read from a variable, not proven;scope of a closure or environment that escapes;used by something not reckoned with | - | @21:29990 | `textBuffer)       return;     const formatter = getActiveFormatter(sco` |
| 38978 | 20,772 | 664,704 | string | not-analyzed | - | - | spanClass@21:27832 | `node.kind}`; } function visitTokenTree(root, classPrefix, text, open, ` |
| 21397 | 19,146 | 919,008 | environment | other | STAYS: lent to what gives it back;one of several things a variable may hold (phi);passed to a known function that lets it out;scope of a closure whose code may let its scope out;used by something not reckoned with | loop | renderInlineTokens@10:559616 | `styleContext ?? this.getDefaultInlineStyleContext();     const { apply` |
| 21401 | 19,146 | 612,672 | closure | stays | - | loop | renderInlineTokens@10:559616 | `applyText, stylePrefix } = resolvedStyleContext;     const applyTextWi` |
| 56937 | 19,019 | 912,912 | environment | other | one of several things a variable may hold (phi);passed to what was read from a property;scope of a closure or environment that escapes;used by something not reckoned with | loop | blockTokens@31:33531 | `e; ) {       if (e.length < s)         s = e.length;       else {     ` |
| 56941 | 19,017 | 608,544 | object | calls-only | passed to something else | loop | @31:33908 | `o.call({ lexer: this }, e, t)) ? (e = e.substring(r.raw.length), t.pus` |
| 36923 | 18,426 | 589,632 | object | not-analyzed | - | - | Response@20:875 | `mode.data === undefined)         mode.data = {};       this.data = mod` |
| 37086 | 18,426 | 294,816 | array | other | one of several things a variable may hold (phi);in a variable that a handler reads;iterated or spread | - | doBeginMatch@20:29489 | `newMode["on:begin"]];         for (const cb of beforeCallbacks) {     ` |
| 37123 | 18,426 | 589,632 | object | stored | part of an object or an array that is made | - | startNewMode@20:28361 | `top } });         return top;       }       function endOfMode(mode, m` |
| 37124 | 18,426 | 589,632 | object | calls-only | passed to one of the language's own functions | - | startNewMode@20:28361 | `top } });         return top;       }       function endOfMode(mode, m` |
| 19084 | 18,180 | 872,640 | environment | other | passed to what was read from a property;scope of a closure or environment that escapes;used by something not reckoned with | - | setRenderOwner@10:287027 | `liveRenderOwners(child);   if (owners === undefined)     renderOwners.` |
| 20400 | 17,922 | 286,752 | array | calls-only | receiver of a call of what was read from it or another | - | getActiveCodes@10:145602 | `this.bold)       codes.push("1");     if (this.dim)       codes.push("` |
| 21488 | 17,146 | 823,008 | environment | other | stored in a property or an element;stored in a variable of an environment;one of several things a variable may hold (phi);in a variable that a handler reads;passed to what was read from a property;scope of a closure or environment that escapes;used by something not reckoned with | loop | renderToken@10:554273 | `token.type) {       case "heading": {         const headingLevel = tok` |
| 21491 | 17,146 | 274,336 | array | homed | returned;one of several things a variable may hold (phi);in a variable that a handler reads;receiver of a call of what was read from it or another;passed to something else;passed in a call that takes a list, or constructs | loop | renderToken@10:554273 | `token.type) {       case "heading": {         const headingLevel = tok` |
| 21214 | 15,710 | 251,360 | array | not-analyzed | - | - | map@360:10 | `` |
| 18471 | 15,682 | 501,824 | object | calls-only | passed to what was read from a property | - | lexInlineTokens@10:511842 | `, next: 0 });       try {         return super.inlineTokens(src, token` |
| 18490 | 15,682 | 250,912 | array | stored | stored in a property or an element;receiver of a call of what was read from it or another;passed to something else | loop | latexStart@10:510937 | `undefined) {         const delimiters = [];         const delimiter = ` |
| 18491 | 15,682 | 501,824 | regexp | not-analyzed | - | loop | latexStart@10:510937 | `undefined) {         const delimiters = [];         const delimiter = ` |
| 56141 | 15,682 | 752,736 | object | returned | returned | - | inlineText@31:32152 | `n };     }   } }; var x = class l {   tokens;   options;   state;   in` |
| 56198 | 15,682 | 501,824 | object | calls-only | passed to a function that was itself passed in | - | @31:40560 | `h.call({ lexer: this }, p), typeof c == "number" && c >= 0 && (a = Mat` |
| 56790 | 15,682 | 752,736 | environment | other | stored in a variable of an environment;one of several things a variable may hold (phi);passed to what was read from a property;scope of a closure or environment that escapes;used by something not reckoned with | loop | inlineTokens@31:37709 | `e, t = []) {     this.tokenizer.lexer = this;     let n = e;     if (t` |
| 56791 | 15,682 | 752,736 | environment | other | stored in a variable of an environment;one of several things a variable may hold (phi);passed to what was read from a property;scope of a closure or environment that escapes;used by something not reckoned with | loop | inlineTokens@31:37709 | `e, t = []) {     this.tokenizer.lexer = this;     let n = e;     if (t` |
| 56793 | 15,682 | 501,824 | environment | other | stored in a variable of an environment;one of several things a variable may hold (phi);passed to what was read from a property;scope of a closure or environment that escapes;used by something not reckoned with | loop | inlineTokens@31:37709 | `t = []) {     this.tokenizer.lexer = this;     let n = e;     if (this` |
| 56799 | 15,682 | 501,824 | closure | calls-only | passed to what was read from a property | loop | inlineTokens@31:37709 | `this.tokenizer.rules.inline.anyPunctuation, (o) => "+".repeat(o.length` |
| 56801 | 15,682 | 501,824 | closure | calls-only | passed to what was read from a property | loop | inlineTokens@31:37709 | `this.tokenizer.rules.inline.blockSkip, (o, u, a) => {       let p = a ` |
| 56823 | 15,682 | 501,824 | closure | calls-only | passed to what was read from a property | generic | inlineTokens@31:37709 | `this.options.extensions.startInline.forEach((h) => {           c = h.c` |
| 56814 | 15,680 | 1,003,520 | environment | other | one of several things a variable may hold (phi);passed to what was read from a property;scope of a closure or environment that escapes;used by something not reckoned with | loop | inlineTokens@31:37709 | `this.options.extensions?.startInline) {         let a = 1 / 0, p = e.s` |
| 56097 | 14,541 | 232,656 | array | calls-only | receiver of a call of what was read from it or another | - | @30:15340 | `arguments_.length === 1) {       return applyStyle(builder, "" + argum` |
| 21167 | 14,324 | 687,552 | environment | stored | part of an object or an array that is made;one of several things a variable may hold (phi);scope of a closure or environment that escapes | - | blockParts@10:538510 | `resumedBlocks.get(token);     if (token.type === "list") {       const` |
| 21231 | 14,324 | 687,552 | environment | stored | stored in a variable of an environment;one of several things a variable may hold (phi);in a variable that a handler reads;passed to what was read from a property;scope of a closure or environment that escapes | loop | renderBlock@10:533940 | `markdownCaching ? renderedBlocks.get(token) : undefined;     if (known` |
| 21232 | 14,324 | 1,604,288 | environment | stored | STAYS: lent to what gives it back;stored in a variable of an environment;one of several things a variable may hold (phi);in a variable that a handler reads;passed to what was read from a property;scope of a closure or environment that escapes | loop | renderBlock@10:533940 | `markdownCaching ? renderedBlocks.get(token) : undefined;     if (known` |
| 21233 | 14,324 | 229,184 | array | stored | stored in a variable of an environment | loop | renderBlock@10:533940 | `lines = [];     const add = (line) => {       if (isImageLine(line)) {` |
| 21235 | 14,324 | 458,368 | closure | stored | stored in a variable of an environment | loop | renderBlock@10:533940 | `add = (line) => {       if (isImageLine(line)) {         lines.push(li` |
| 21237 | 14,324 | 458,368 | closure | stored | stored in a variable of an environment | loop | renderBlock@10:533940 | `addWrapped = (line) => {       for (const wrappedLine of this.wrapLine` |

## all workloads

processes 15; heap bytes allocated (first VM of each process, cells and extra memory) 13,656,228,968; allocations made by compiled code 12,730,948 (480,375,670 bytes, 3.5% of the heap's bytes)

| class | allocations | share | bytes | share |
|---|---:|---:|---:|---:|
| stays | 58,261 | 0.5% | 1,762,544 | 0.4% |
| stays-past-phi | 19,728 | 0.2% | 724,576 | 0.2% |
| calls-only | 3,752,417 | 29.5% | 114,963,287 | 23.9% |
| returned | 1,345,526 | 10.6% | 52,075,696 | 10.8% |
| homed | 118,921 | 0.9% | 3,178,400 | 0.7% |
| stored | 2,726,816 | 21.4% | 98,867,861 | 20.6% |
| other | 3,419,432 | 26.9% | 164,388,816 | 34.2% |
| not-analyzed | 1,232,989 | 9.7% | 44,414,490 | 9.2% |
| elided | 50,743 | 0.4% | 0 | 0.0% |
| promoted | 6,115 | 0.0% | 0 | 0.0% |

frame-allocatable (stays or stays past a phi, size known when compiled): 66,838 (0.5%), 2,308,704 bytes

| kind | allocations | share | bytes | share |
|---|---:|---:|---:|---:|
| environment | 4,287,753 | 33.7% | 214,234,112 | 44.6% |
| closure | 2,578,659 | 20.3% | 82,282,752 | 17.1% |
| object | 2,576,467 | 20.2% | 115,523,436 | 24.0% |
| array | 2,516,559 | 19.8% | 40,353,168 | 8.4% |
| string | 422,266 | 3.3% | 13,509,849 | 2.8% |
| promise-or-generator | 218,973 | 1.7% | 10,332,144 | 2.2% |
| regexp | 128,572 | 1.0% | 4,114,304 | 0.9% |
| arguments | 1,699 | 0.0% | 25,905 | 0.0% |

| first reason | allocations | share |
|---|---:|---:|
| one of several things a variable may hold (phi) | 1,833,403 | 14.4% |
| scope of a closure or environment that escapes | 1,667,365 | 13.1% |
| in a variable that a handler reads | 1,370,518 | 10.8% |
| scope of a closure whose code may let its scope out | 1,060,478 | 8.3% |
| passed to what was read from a property | 1,024,217 | 8.0% |
| passed to a known function that lets it out | 958,459 | 7.5% |
| returned | 839,753 | 6.6% |
| stored in a property or an element | 768,092 | 6.0% |
| (not analyzed: string) | 422,266 | 3.3% |
| part of an object or an array that is made | 383,826 | 3.0% |
| passed in a tail call | 305,921 | 2.4% |
| (not analyzed: array) | 304,896 | 2.4% |
| stored in a variable of an environment | 287,948 | 2.3% |
| (not analyzed: promise-or-generator) | 218,973 | 1.7% |
| passed to something else | 202,887 | 1.6% |
| yielded, awaited or kept by a generator | 183,910 | 1.4% |
| receiver of a call of what was read from it or another | 164,406 | 1.3% |
| (not analyzed: object) | 160,962 | 1.3% |
| passed in a call that takes a list, or constructs | 131,614 | 1.0% |
| (not analyzed: regexp) | 128,572 | 1.0% |
| passed to what was read from a variable, not proven | 90,885 | 0.7% |
| passed to a function that was itself passed in | 89,567 | 0.7% |
| passed to one of the language's own functions | 46,476 | 0.4% |
| (not analyzed: closure) | 32,268 | 0.3% |
| STAYS: nothing but this code sees it | 23,950 | 0.2% |
| used by something not reckoned with | 22,309 | 0.2% |
| STAYS: lent to what gives it back | 3,447 | 0.0% |
| iterated or spread | 1,881 | 0.0% |
| (not analyzed: arguments) | 1,699 | 0.0% |

| site | count | bytes | kind | class | reasons | in | code | text |
|---:|---:|---:|---|---|---|---|---|---|
| 56926 | 895,202 | 42,969,696 | environment | other | one of several things a variable may hold (phi);in a variable that a handler reads;passed to what was read from a property;passed in a tail call;scope of a closure or environment that escapes;used by something not reckoned with | - | @49:20230 | `source.content == null ? { ...source, content: [] } : source;     if (` |
| 75295 | 895,158 | 42,967,584 | environment | other | STAYS: lent to what gives it back;one of several things a variable may hold (phi);scope of a closure or environment that escapes;scope of a closure whose code may let its scope out;used by something not reckoned with | loop | convertResolvedMessages@67:36867 | `i < transformedMessages.length; i++) {     const msg = transformedMess` |
| 56932 | 446,407 | 14,285,024 | closure | calls-only | passed to what was read from a property | - | @49:20230 | `source, "", () => transformAssistant(msg, model, normalizeToolCallId))` |
| 75397 | 446,407 | 7,142,512 | array | calls-only | one of several things a variable may hold (phi);passed to a known function that lets it out | generic | convertResolvedMessages@67:36867 | `sources[i]] : [], undefined, (out) => {         const assistantMsg = {` |
| 75399 | 446,407 | 14,285,024 | closure | calls-only | passed to a known function that lets it out | generic | convertResolvedMessages@67:36867 | `undefined, (out) => {         const assistantMsg = {           role: "` |
| 56958 | 444,454 | 14,222,528 | object | returned | returned;one of several things a variable may hold (phi) | generic | getLastAssistantUsageInfo@49:11470 | `i };       }     }     if (Number.isFinite(message.timestamp)) {      ` |
| 56928 | 242,775 | 11,653,200 | environment | other | passed in a tail call;scope of a closure or environment that escapes;used by something not reckoned with | - | @49:20230 | `msg.role === "user") {       if (vision \|\| !Array.isArray(msg.content)` |
| 75394 | 242,775 | 3,884,400 | array | calls-only | one of several things a variable may hold (phi);passed to a known function that lets it out | generic | convertResolvedMessages@67:36867 | `sources[i]] : [], undefined, (out) => {         if (typeof msg.content` |
| 75396 | 242,775 | 7,768,800 | closure | calls-only | passed to a known function that lets it out | generic | convertResolvedMessages@67:36867 | `undefined, (out) => {         if (typeof msg.content === "string") {  ` |
| 56930 | 204,848 | 9,832,704 | environment | other | passed in a tail call;scope of a closure or environment that escapes;used by something not reckoned with | - | @49:20230 | `msg.role === "toolResult") {       const normalizedId = toolCallIdMap.` |
| 56931 | 204,848 | 6,555,136 | closure | calls-only | passed in a tail call | - | @49:20230 | `msg;       const make = () => {         const imageAware = vision ? ms` |
| 75400 | 204,804 | 9,830,592 | environment | stored | STAYS: lent to what gives it back;one of several things a variable may hold (phi);scope of a closure whose code may let its scope out | generic | convertResolvedMessages@67:36867 | `msg.role === "toolResult") {       let j = i;       while (j < transfo` |
| 75412 | 204,804 | 6,553,728 | closure | calls-only | passed to a known function that lets it out | generic | convertResolvedMessages@67:36867 | `unitExtra, (out) => {         const imageBlocks = [];         for (con` |
| 146007 | 204,698 | 6,550,336 | object | returned | returned | - | generatorResume@345:10 | `` |
| 14228 | 202,246 | 9,707,808 | environment | stored | one of several things a variable may hold (phi);passed to what was read from a variable, not proven;scope of a closure or environment that escapes | - | push@7:2828 | `event.type === "text_delta" \|\| event.type === "thinking_delta") {     ` |
| 44375 | 146,190 | 7,017,120 | object | returned | returned | - | flushSseEvent@25:583 | `state.raw   };   state.event = null;   state.data = [];   state.raw = ` |
| 44376 | 146,190 | 2,339,040 | array | stored | stored in a property or an element | - | flushSseEvent@25:583 | `state.data = [];   state.raw = [];   return event; } function decodeSs` |
| 44377 | 146,190 | 2,339,040 | array | stored | stored in a property or an element | - | flushSseEvent@25:583 | `state.raw = [];   return event; } function decodeSseLine(line, state, ` |
| 75769 | 136,238 | 6,539,424 | object | calls-only | passed to what was read from a property | loop | @67:8085 | `output             });           }           if (choice?.delta?.tool_c` |
| 43260 | 109,319 | 3,498,208 | string | not-analyzed | - | - | fg@21:76841 | `text}\x1B[39m`;   }   bg(color, text) {     const ansi = this.tokenAns` |
| 36775 | 76,718 | 3,682,464 | environment | other | passed to what was read from a property;scope of a closure or environment that escapes;used by something not reckoned with | - | getMatcher@20:13803 | `this.multiRegexes[index])           return this.multiRegexes[index];  ` |
| 21068 | 59,304 | 2,846,592 | environment | other | STAYS: lent to what gives it back;one of several things a variable may hold (phi);in a variable that a handler reads;passed to what was read from a property;scope of a closure or environment that escapes;used by something not reckoned with | loop | renderLiveChildren@10:294739 | `this.changeReported = false;     const children = this.ownChildren(); ` |
| 21108 | 59,304 | 948,864 | array | stored | stored in a variable of an environment | loop | renderLiveChildren@10:294739 | `again = [];       for (let i = 0;i < changed.length; i++) {         co` |
| 19084 | 58,900 | 2,827,200 | environment | other | passed to what was read from a property;scope of a closure or environment that escapes;used by something not reckoned with | - | setRenderOwner@10:287027 | `liveRenderOwners(child);   if (owners === undefined)     renderOwners.` |
| 56929 | 53,775 | 1,720,800 | closure | calls-only | passed in a tail call | - | @49:20230 | `content = msg.content;       const make = () => ({         ...msg,    ` |
| 39169 | 42,917 | 2,060,016 | environment | other | passed to what was read from a property;passed to what was read from a variable, not proven;scope of a closure or environment that escapes;used by something not reckoned with | - | @21:29990 | `textBuffer)       return;     const formatter = getActiveFormatter(sco` |
| 38978 | 41,288 | 1,321,216 | string | not-analyzed | - | - | spanClass@21:27832 | `node.kind}`; } function visitTokenTree(root, classPrefix, text, open, ` |
| 19232 | 39,567 | 1,899,216 | object | returned | returned | - | intersect@10:634839 | `Math.max(0, bottom - y) }; } function renderCached(context, component,` |
| 36923 | 37,624 | 1,203,968 | object | not-analyzed | - | - | Response@20:875 | `mode.data === undefined)         mode.data = {};       this.data = mod` |
| 37086 | 37,624 | 601,984 | array | other | one of several things a variable may hold (phi);in a variable that a handler reads;iterated or spread | - | doBeginMatch@20:29489 | `newMode["on:begin"]];         for (const cb of beforeCallbacks) {     ` |
| 37123 | 37,624 | 1,203,968 | object | stored | part of an object or an array that is made | - | startNewMode@20:28361 | `top } });         return top;       }       function endOfMode(mode, m` |
| 37124 | 37,624 | 1,203,968 | object | calls-only | passed to one of the language's own functions | - | startNewMode@20:28361 | `top } });         return top;       }       function endOfMode(mode, m` |
| 19014 | 35,970 | 1,726,560 | environment | other | passed to what was read from a property;scope of a closure or environment that escapes;used by something not reckoned with | loop | layoutComponent@10:636663 | `Math.max(1, Math.floor(width));   const node = getLayoutNode(component` |
| 19015 | 35,970 | 1,726,560 | environment | other | STAYS: lent to what gives it back;passed to what was read from a property;scope of a closure or environment that escapes;used by something not reckoned with | loop | layoutComponent@10:636663 | `Math.max(1, Math.floor(width));   const node = getLayoutNode(component` |
| 56806 | 35,225 | 1,690,800 | environment | other | one of several things a variable may hold (phi);passed to what was read from a property;scope of a closure or environment that escapes;used by something not reckoned with | loop | inlineTokens@31:37709 | `e; ) {       if (e.length < i)         i = e.length;       else {     ` |
| 56811 | 35,211 | 1,126,752 | object | calls-only | passed to something else | loop | @31:38937 | `a.call({ lexer: this }, e, t)) ? (e = e.substring(o.raw.length), t.pus` |
| 56276 | 34,909 | 558,544 | array | calls-only | passed to what was read from a property;passed in a call that takes a list, or constructs | - | @31:52536 | `u.apply(r, p);             return c === false && (c = a.apply(r, p)), ` |
| 17781 | 33,080 | 529,280 | array | returned | returned | - | wrapSingleLine@10:157600 | `line];   if (width > 0 && Number.isInteger(width) && isPrintableAscii(` |
| 21397 | 31,554 | 1,514,592 | environment | other | STAYS: lent to what gives it back;one of several things a variable may hold (phi);passed to a known function that lets it out;scope of a closure whose code may let its scope out;used by something not reckoned with | loop | renderInlineTokens@10:559616 | `styleContext ?? this.getDefaultInlineStyleContext();     const { apply` |
| 21401 | 31,554 | 1,009,728 | closure | stays | - | loop | renderInlineTokens@10:559616 | `applyText, stylePrefix } = resolvedStyleContext;     const applyTextWi` |

