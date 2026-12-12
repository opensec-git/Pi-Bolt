## codemode

processes 4; heap bytes allocated (first VM of each process, cells and extra memory) 24,637,013; allocations made by compiled code 207,547 (8,402,100 bytes, 34.1% of the heap's bytes)

| class | allocations | share | bytes | share |
|---|---:|---:|---:|---:|
| stays | 1,105 | 0.5% | 35,472 | 0.4% |
| stays-past-phi | 936 | 0.5% | 34,496 | 0.4% |
| calls-only | 29,283 | 14.1% | 1,193,412 | 14.2% |
| returned | 12,127 | 5.8% | 521,248 | 6.2% |
| homed | 1,356 | 0.7% | 47,552 | 0.6% |
| stored | 112,099 | 54.0% | 4,349,692 | 51.8% |
| other | 20,400 | 9.8% | 1,149,760 | 13.7% |
| not-analyzed | 28,112 | 13.5% | 1,070,468 | 12.7% |
| elided | 2,093 | 1.0% | 0 | 0.0% |
| promoted | 36 | 0.0% | 0 | 0.0% |

frame-allocatable (stays or stays past a phi, size known when compiled): 1,932 (0.9%), 68,224 bytes

| kind | allocations | share | bytes | share |
|---|---:|---:|---:|---:|
| closure | 88,786 | 42.8% | 2,830,528 | 33.7% |
| object | 44,824 | 21.6% | 2,375,504 | 28.3% |
| environment | 33,311 | 16.0% | 2,167,632 | 25.8% |
| array | 26,346 | 12.7% | 423,728 | 5.0% |
| promise-or-generator | 9,876 | 4.8% | 470,656 | 5.6% |
| regexp | 2,340 | 1.1% | 74,880 | 0.9% |
| string | 1,548 | 0.7% | 49,536 | 0.6% |
| arguments | 516 | 0.2% | 9,636 | 0.1% |

| first reason | allocations | share |
|---|---:|---:|
| stored in a property or an element | 40,760 | 19.6% |
| part of an object or an array that is made | 20,688 | 10.0% |
| stored in a variable of an environment | 20,116 | 9.7% |
| scope of a closure or environment that escapes | 17,971 | 8.7% |
| passed to what was read from a property | 15,247 | 7.3% |
| returned | 11,691 | 5.6% |
| (not analyzed: promise-or-generator) | 9,876 | 4.8% |
| yielded, awaited or kept by a generator | 8,416 | 4.1% |
| (not analyzed: array) | 8,113 | 3.9% |
| scope of a closure whose code may let its scope out | 7,664 | 3.7% |
| one of several things a variable may hold (phi) | 6,397 | 3.1% |
| in a variable that a handler reads | 6,344 | 3.1% |
| passed to something else | 6,184 | 3.0% |
| (not analyzed: closure) | 4,260 | 2.1% |
| used by something not reckoned with | 3,312 | 1.6% |
| (not analyzed: object) | 2,788 | 1.3% |
| passed to a known function that lets it out | 2,500 | 1.2% |
| passed to what was read from a variable, not proven | 2,472 | 1.2% |
| (not analyzed: regexp) | 2,340 | 1.1% |
| passed in a call that takes a list, or constructs | 2,189 | 1.1% |
| passed in a tail call | 2,148 | 1.0% |
| (not analyzed: string) | 1,548 | 0.7% |
| STAYS: nothing but this code sees it | 1,487 | 0.7% |
| receiver of a call of what was read from it or another | 1,072 | 0.5% |
| passed to a function that was itself passed in | 620 | 0.3% |
| passed to one of the language's own functions | 544 | 0.3% |
| (not analyzed: arguments) | 516 | 0.2% |
| STAYS: lent to what gives it back | 144 | 0.1% |
| iterated or spread | 140 | 0.1% |

| site | count | bytes | kind | class | reasons | in | code | text |
|---:|---:|---:|---|---|---|---|---|---|
| 22035 | 6,800 | 326,400 | object | calls-only | one of several things a variable may hold (phi);passed to what was read from a property;passed to something else | loop | @19:1244430 | `list[i + 1] });       }       return entries;     },     models   }; }` |
| 132052 | 1,040 | 49,920 | environment | stored | part of an object or an array that is made;scope of a closure or environment that escapes | - | makeBitMapDescriptor@203:2178 | `` |
| 132053 | 1,040 | 33,280 | closure | stored | part of an object or an array that is made | - | makeBitMapDescriptor@203:2178 | `` |
| 132054 | 1,040 | 33,280 | closure | stored | part of an object or an array that is made | - | makeBitMapDescriptor@203:2178 | `` |
| 132055 | 1,040 | 49,920 | object | returned | returned | - | makeBitMapDescriptor@203:2178 | `` |
| 131829 | 988 | 47,424 | environment | stored | part of an object or an array that is made;scope of a closure or environment that escapes | - | makeBitMapDescriptor@202:2645 | `` |
| 131830 | 988 | 31,616 | closure | stored | part of an object or an array that is made | - | makeBitMapDescriptor@202:2645 | `` |
| 131831 | 988 | 31,616 | closure | stored | part of an object or an array that is made | - | makeBitMapDescriptor@202:2645 | `` |
| 131832 | 988 | 47,424 | object | returned | returned | - | makeBitMapDescriptor@202:2645 | `` |
| 34454 | 880 | 28,160 | object | returned | returned | - | @19:1536864 | `};       try {         return { provider: provider.id, models: provide` |
| 129044 | 836 | 13,376 | array | calls-only | passed in a call that takes a list, or constructs;passed in a tail call | loop | emit@177:4121 | `` |
| 5079 | 828 | 39,744 | object | calls-only | passed to what was read from a variable, not proven | loop | @0:1409 | `__exportSetter.bind(all, name)     }); }; var __esm = (fn, res, err) =` |
| 13050 | 824 | 52,736 | object | not-analyzed | - | - | JSValueHandle@4:60061 | `   get _isBorrowed() {     return this.borrowed;   }   get disposed() ` |
| 5134 | 720 | 23,040 | object | calls-only | passed to what was read from a variable, not proven | loop | @0:343 | `__accessProp.bind(mod, key),           enumerable: true         });   ` |
| 5037 | 696 | 33,408 | environment | stored | returned;scope of a closure or environment that escapes | - | @0:1186 | `` |
| 5038 | 696 | 22,272 | closure | returned | returned | - | @0:1186 | `` |
| 13891 | 676 | 32,448 | environment | stored | one of several things a variable may hold (phi);passed to what was read from a variable, not proven;scope of a closure or environment that escapes | - | push@7:2828 | `event.type === "text_delta" \|\| event.type === "thinking_delta") {     ` |
| 132199 | 624 | 29,952 | environment | stored | stored in a property or an element;passed to what was read from a variable, not proven;scope of a closure or environment that escapes | - | defineColorAlias@204:14438 | `` |
| 132200 | 624 | 29,952 | object | calls-only | passed to what was read from a variable, not proven;passed to something else | - | defineColorAlias@204:14438 | `` |
| 132201 | 624 | 19,968 | closure | stored | stored in a property or an element | - | defineColorAlias@204:14438 | `` |
| 132202 | 624 | 19,968 | closure | stored | stored in a property or an element | - | defineColorAlias@204:14438 | `` |
| 130411 | 572 | 27,456 | object | calls-only | passed to what was read from a property | loop | injectFakeEmitter@191:2150 | `` |
| 67585 | 536 | 17,152 | object | not-analyzed | - | - | APIResource@63:145801 | `this._client = client;   } }  // ../../node_modules/openai/internal/ut` |
| 12376 | 528 | 16,896 | object | returned | returned | - | writeString@4:30594 | `encoded.length };   }   readCString(ptr) {     const mem = new Uint8Ar` |
| 134204 | 520 | 24,960 | environment | stored | stored in a property or an element;passed to what was read from a variable, not proven;scope of a closure or environment that escapes;scope of a closure whose code may let its scope out | - | @227:187 | `` |
| 134206 | 520 | 16,640 | closure | other | returned;stored in a property or an element;passed to what was read from a variable, not proven;used by something not reckoned with | - | @227:187 | `` |
| 134207 | 520 | 33,280 | object | stored | stored in a property or an element | - | @227:187 | `` |
| 134208 | 520 | 16,640 | closure | stored | stored in a property or an element | - | @227:187 | `` |
| 134209 | 520 | 16,640 | closure | stored | stored in a property or an element | - | @227:187 | `` |
| 19015 | 480 | 30,720 | environment | other | passed in a tail call;scope of a closure or environment that escapes;used by something not reckoned with | - | @10:202547 | `[x, y, z]) => m.map((row) => row[0] * x + row[1] * y + row[2] * z); va` |
| 19016 | 480 | 15,360 | environment | other | passed in a tail call;scope of a closure or environment that escapes;used by something not reckoned with | - | @10:202547 | `[x, y, z]) => m.map((row) => row[0] * x + row[1] * y + row[2] * z); va` |
| 19018 | 480 | 7,680 | array | not-analyzed | - | - | map@360:10 | `` |
| 52719 | 448 | 21,504 | environment | stored | passed in a tail call;scope of a closure or environment that escapes | - | @26:1170040 | `event.type === "message_update") {       const runner = this._extensio` |
| 109426 | 432 | 13,824 | closure | calls-only | passed to what was read from a property | generic | checkGlobals@116:2650 | `parts.every((part) => IDENTIFIER.test(part)) \|\| RESERVED_GLOBALS.has(p` |
| 109459 | 432 | 13,824 | object | stored | stored in a property or an element | loop | @116:4474 | `global.spread === true })),       memoryLimitBytes: options.memoryLimi` |
| 130517 | 432 | 20,736 | environment | stored | part of an object or an array that is made;one of several things a variable may hold (phi);in a variable that a handler reads;scope of a closure or environment that escapes | loop | applyWorkerProcessOverrides@191:15878 | `` |
| 136932 | 428 | 13,696 | object | returned | returned | - | generatorResume@345:10 | `` |
| 136973 | 420 | 6,720 | array | returned | returned | - | performIteration@368:10 | `` |
| 31368 | 384 | 18,432 | environment | stored | scope of a closure whose code may let its scope out | - | readLatestData@19:1344907 | `   async read(provider, options) {     const credential = (await this.` |
| 31369 | 384 | 12,288 | promise-or-generator | not-analyzed | - | - | readLatestData@19:1344907 | `   async read(provider, options) {     const credential = (await this.` |

## headless

processes 3; heap bytes allocated (first VM of each process, cells and extra memory) 29,407,495; allocations made by compiled code 112,611 (4,363,647 bytes, 14.8% of the heap's bytes)

| class | allocations | share | bytes | share |
|---|---:|---:|---:|---:|
| stays | 342 | 0.3% | 12,144 | 0.3% |
| stays-past-phi | 666 | 0.6% | 23,184 | 0.5% |
| calls-only | 19,902 | 17.7% | 819,051 | 18.8% |
| returned | 11,160 | 9.9% | 418,896 | 9.6% |
| homed | 639 | 0.6% | 23,040 | 0.5% |
| stored | 46,899 | 41.6% | 1,762,641 | 40.4% |
| other | 13,149 | 11.7% | 625,104 | 14.3% |
| not-analyzed | 18,690 | 16.6% | 679,587 | 15.6% |
| elided | 1,101 | 1.0% | 0 | 0.0% |
| promoted | 63 | 0.1% | 0 | 0.0% |

frame-allocatable (stays or stays past a phi, size known when compiled): 1,005 (0.9%), 35,280 bytes

| kind | allocations | share | bytes | share |
|---|---:|---:|---:|---:|
| closure | 32,040 | 28.5% | 1,018,560 | 23.3% |
| object | 29,616 | 26.3% | 1,426,476 | 32.7% |
| array | 20,373 | 18.1% | 335,424 | 7.7% |
| environment | 20,346 | 18.1% | 1,147,536 | 26.3% |
| promise-or-generator | 7,194 | 6.4% | 343,536 | 7.9% |
| string | 1,437 | 1.3% | 45,984 | 1.1% |
| regexp | 1,290 | 1.1% | 41,280 | 0.9% |
| arguments | 315 | 0.3% | 4,851 | 0.1% |

| first reason | allocations | share |
|---|---:|---:|
| stored in a property or an element | 17,247 | 15.3% |
| scope of a closure or environment that escapes | 10,857 | 9.6% |
| returned | 10,701 | 9.5% |
| passed to what was read from a property | 9,921 | 8.8% |
| part of an object or an array that is made | 7,962 | 7.1% |
| (not analyzed: promise-or-generator) | 7,194 | 6.4% |
| yielded, awaited or kept by a generator | 6,171 | 5.5% |
| stored in a variable of an environment | 5,652 | 5.0% |
| (not analyzed: array) | 5,598 | 5.0% |
| scope of a closure whose code may let its scope out | 4,800 | 4.3% |
| one of several things a variable may hold (phi) | 4,452 | 4.0% |
| in a variable that a handler reads | 3,417 | 3.0% |
| (not analyzed: closure) | 2,640 | 2.3% |
| passed to something else | 2,370 | 2.1% |
| passed to a known function that lets it out | 2,064 | 1.8% |
| passed to what was read from a variable, not proven | 1,653 | 1.5% |
| (not analyzed: string) | 1,437 | 1.3% |
| used by something not reckoned with | 1,365 | 1.2% |
| (not analyzed: regexp) | 1,290 | 1.1% |
| passed in a call that takes a list, or constructs | 1,257 | 1.1% |
| (not analyzed: object) | 1,017 | 0.9% |
| passed in a tail call | 945 | 0.8% |
| receiver of a call of what was read from it or another | 666 | 0.6% |
| passed to a function that was itself passed in | 513 | 0.5% |
| STAYS: nothing but this code sees it | 438 | 0.4% |
| passed to one of the language's own functions | 426 | 0.4% |
| (not analyzed: arguments) | 315 | 0.3% |
| STAYS: lent to what gives it back | 165 | 0.1% |
| iterated or spread | 78 | 0.1% |

| site | count | bytes | kind | class | reasons | in | code | text |
|---:|---:|---:|---|---|---|---|---|---|
| 22035 | 5,100 | 244,800 | object | calls-only | one of several things a variable may hold (phi);passed to what was read from a property;passed to something else | loop | @19:1244430 | `list[i + 1] });       }       return entries;     },     models   }; }` |
| 136932 | 2,580 | 82,560 | object | returned | returned | - | generatorResume@345:10 | `` |
| 13891 | 2,427 | 116,496 | environment | stored | one of several things a variable may hold (phi);passed to what was read from a variable, not proven;scope of a closure or environment that escapes | - | push@7:2828 | `event.type === "text_delta" \|\| event.type === "thinking_delta") {     ` |
| 42311 | 1,935 | 92,880 | object | returned | returned | - | flushSseEvent@25:583 | `state.raw   };   state.event = null;   state.data = [];   state.raw = ` |
| 42312 | 1,935 | 30,960 | array | stored | stored in a property or an element | - | flushSseEvent@25:583 | `state.data = [];   state.raw = [];   return event; } function decodeSs` |
| 42313 | 1,935 | 30,960 | array | stored | stored in a property or an element | - | flushSseEvent@25:583 | `state.raw = [];   return event; } function decodeSseLine(line, state, ` |
| 71815 | 1,803 | 86,544 | object | calls-only | passed to what was read from a property | loop | @67:8085 | `output             });           }           if (choice?.delta?.tool_c` |
| 34454 | 660 | 21,120 | object | returned | returned | - | @19:1536864 | `};       try {         return { provider: provider.id, models: provide` |
| 5079 | 621 | 29,808 | object | calls-only | passed to what was read from a variable, not proven | loop | @0:1409 | `__exportSetter.bind(all, name)     }); }; var __esm = (fn, res, err) =` |
| 5134 | 540 | 17,280 | object | calls-only | passed to what was read from a variable, not proven | loop | @0:343 | `__accessProp.bind(mod, key),           enumerable: true         });   ` |
| 5037 | 522 | 25,056 | environment | stored | returned;scope of a closure or environment that escapes | - | @0:1186 | `` |
| 5038 | 522 | 16,704 | closure | returned | returned | - | @0:1186 | `` |
| 67585 | 402 | 12,864 | object | not-analyzed | - | - | APIResource@63:145801 | `this._client = client;   } }  // ../../node_modules/openai/internal/ut` |
| 19015 | 360 | 23,040 | environment | other | passed in a tail call;scope of a closure or environment that escapes;used by something not reckoned with | - | @10:202547 | `[x, y, z]) => m.map((row) => row[0] * x + row[1] * y + row[2] * z); va` |
| 19016 | 360 | 11,520 | environment | other | passed in a tail call;scope of a closure or environment that escapes;used by something not reckoned with | - | @10:202547 | `[x, y, z]) => m.map((row) => row[0] * x + row[1] * y + row[2] * z); va` |
| 19018 | 360 | 5,760 | array | not-analyzed | - | - | map@360:10 | `` |
| 70907 | 300 | 9,600 | string | not-analyzed | - | - | hostMatches@65:185 | `domain}`); }  export { hostOf, hostMatches }; ` |
| 31368 | 297 | 14,256 | environment | stored | scope of a closure whose code may let its scope out | - | readLatestData@19:1344907 | `   async read(provider, options) {     const credential = (await this.` |
| 31369 | 297 | 9,504 | promise-or-generator | not-analyzed | - | - | readLatestData@19:1344907 | `   async read(provider, options) {     const credential = (await this.` |
| 31370 | 297 | 19,008 | promise-or-generator | not-analyzed | - | - | readLatestData@19:1344907 | `   async read(provider, options) {     const credential = (await this.` |
| 31371 | 297 | 9,504 | closure | other | yielded, awaited or kept by a generator | - | readLatestData@19:1344907 | `   async read(provider, options) {     const credential = (await this.` |
| 31384 | 297 | 19,008 | environment | other | STAYS: lent to what gives it back;stored in a variable of an environment;one of several things a variable may hold (phi);in a variable that a handler reads;passed to what was read from a property;scope of a closure or environment that escapes;yielded, awaited or kept by a generator | - | @19:1344917 | `options?.signal?.throwIfAborted();     if (!this.authPath) {       con` |
| 31372 | 294 | 14,112 | environment | stored | scope of a closure whose code may let its scope out | - | read@19:1346272 | `   async modify(provider, fn, options) {     let latestData = this.rea` |
| 31373 | 294 | 9,408 | promise-or-generator | not-analyzed | - | - | read@19:1346272 | `   async modify(provider, fn, options) {     let latestData = this.rea` |
| 31374 | 294 | 18,816 | promise-or-generator | not-analyzed | - | - | read@19:1346272 | `   async modify(provider, fn, options) {     let latestData = this.rea` |
| 31375 | 294 | 9,408 | closure | other | yielded, awaited or kept by a generator | - | read@19:1346272 | `   async modify(provider, fn, options) {     let latestData = this.rea` |
| 31376 | 294 | 14,112 | environment | other | yielded, awaited or kept by a generator | - | @19:1346292 | `this.readLatestData(options))[provider];     options?.signal?.throwIfA` |
| 34475 | 288 | 4,608 | array | stays-past-phi | one of several things a variable may hold (phi) | - | recomposeProvider@19:1542626 | `this.virtualModels.get(providerId)?.values() ?? []].map((entry) => ent` |
| 34476 | 288 | 4,608 | array | not-analyzed | - | - | recomposeProvider@19:1542626 | `...this.virtualModels.get(providerId)?.values() ?? []].map((entry) => ` |
| 34477 | 288 | 4,608 | array | other | receiver of a call of what was read from it or another;used by something not reckoned with | - | recomposeProvider@19:1542626 | `...this.virtualModels.get(providerId)?.values() ?? []].map((entry) => ` |
| 34479 | 288 | 4,608 | array | not-analyzed | - | - | map@360:10 | `` |
| 15456 | 279 | 13,392 | environment | stored | scope of a closure whose code may let its scope out | - | readCredential@8:38654 | `   async checkProviderAuth(provider, credential, signal) {     if (cre` |
| 15462 | 279 | 8,928 | promise-or-generator | not-analyzed | - | - | readCredential@8:38654 | `   async checkProviderAuth(provider, credential, signal) {     if (cre` |
| 15464 | 279 | 17,856 | promise-or-generator | not-analyzed | - | - | readCredential@8:38654 | `   async checkProviderAuth(provider, credential, signal) {     if (cre` |
| 15465 | 279 | 8,928 | closure | other | yielded, awaited or kept by a generator | - | readCredential@8:38654 | `   async checkProviderAuth(provider, credential, signal) {     if (cre` |
| 15482 | 279 | 13,392 | environment | other | yielded, awaited or kept by a generator | - | @8:38675 | `this.credentials.read(providerId, { signal });     } catch (error) {  ` |
| 15484 | 279 | 8,928 | object | calls-only | passed to what was read from a property | - | @8:38675 | `});     } catch (error) {       throw new ModelsError("auth", `Credent` |
| 125993 | 273 | 13,104 | object | calls-only | passed to what was read from a property | - | setName@160:27818 | `` |
| 22286 | 252 | 12,096 | environment | stored | returned;scope of a closure or environment that escapes | - | memoizedMerge@19:1528105 | `` |
| 22288 | 252 | 8,064 | closure | returned | returned | - | memoizedMerge@19:1528105 | `` |

## interactive

processes 3; heap bytes allocated (first VM of each process, cells and extra memory) 130,727,232; allocations made by compiled code 347,336 (13,324,831 bytes, 10.2% of the heap's bytes)

| class | allocations | share | bytes | share |
|---|---:|---:|---:|---:|
| stays | 960 | 0.3% | 32,592 | 0.2% |
| stays-past-phi | 1,154 | 0.3% | 50,944 | 0.4% |
| calls-only | 61,868 | 17.8% | 2,377,915 | 17.8% |
| returned | 46,686 | 13.4% | 1,845,824 | 13.9% |
| homed | 3,114 | 0.9% | 96,192 | 0.7% |
| stored | 133,989 | 38.6% | 4,785,217 | 35.9% |
| other | 42,565 | 12.3% | 2,080,240 | 15.6% |
| not-analyzed | 53,581 | 15.4% | 2,055,907 | 15.4% |
| elided | 3,041 | 0.9% | 0 | 0.0% |
| promoted | 378 | 0.1% | 0 | 0.0% |

frame-allocatable (stays or stays past a phi, size known when compiled): 2,111 (0.6%), 83,488 bytes

| kind | allocations | share | bytes | share |
|---|---:|---:|---:|---:|
| object | 94,028 | 27.1% | 4,542,172 | 34.1% |
| array | 79,019 | 22.8% | 1,289,904 | 9.7% |
| environment | 77,817 | 22.4% | 4,168,784 | 31.3% |
| closure | 62,586 | 18.0% | 1,984,992 | 14.9% |
| promise-or-generator | 16,778 | 4.8% | 797,712 | 6.0% |
| string | 11,714 | 3.4% | 374,752 | 2.8% |
| regexp | 5,052 | 1.5% | 161,664 | 1.2% |
| arguments | 342 | 0.1% | 4,851 | 0.0% |

| first reason | allocations | share |
|---|---:|---:|
| stored in a property or an element | 48,208 | 13.9% |
| scope of a closure or environment that escapes | 44,696 | 12.9% |
| returned | 43,528 | 12.5% |
| passed to what was read from a property | 25,187 | 7.3% |
| one of several things a variable may hold (phi) | 20,604 | 5.9% |
| in a variable that a handler reads | 18,474 | 5.3% |
| part of an object or an array that is made | 17,285 | 5.0% |
| (not analyzed: promise-or-generator) | 16,778 | 4.8% |
| yielded, awaited or kept by a generator | 14,173 | 4.1% |
| (not analyzed: array) | 13,339 | 3.8% |
| scope of a closure whose code may let its scope out | 12,473 | 3.6% |
| (not analyzed: string) | 11,714 | 3.4% |
| stored in a variable of an environment | 10,448 | 3.0% |
| passed to something else | 7,146 | 2.1% |
| passed to a known function that lets it out | 5,607 | 1.6% |
| (not analyzed: regexp) | 5,052 | 1.5% |
| passed in a tail call | 4,734 | 1.4% |
| (not analyzed: object) | 4,704 | 1.4% |
| receiver of a call of what was read from it or another | 4,166 | 1.2% |
| passed in a call that takes a list, or constructs | 4,157 | 1.2% |
| (not analyzed: closure) | 3,780 | 1.1% |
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
| 136932 | 13,082 | 418,624 | object | returned | returned | - | generatorResume@345:10 | `` |
| 13891 | 12,585 | 604,080 | environment | stored | one of several things a variable may hold (phi);passed to what was read from a variable, not proven;scope of a closure or environment that escapes | - | push@7:2828 | `event.type === "text_delta" \|\| event.type === "thinking_delta") {     ` |
| 42311 | 9,675 | 464,400 | object | returned | returned | - | flushSseEvent@25:583 | `state.raw   };   state.event = null;   state.data = [];   state.raw = ` |
| 42312 | 9,675 | 154,800 | array | stored | stored in a property or an element | - | flushSseEvent@25:583 | `state.data = [];   state.raw = [];   return event; } function decodeSs` |
| 42313 | 9,675 | 154,800 | array | stored | stored in a property or an element | - | flushSseEvent@25:583 | `state.raw = [];   return event; } function decodeSseLine(line, state, ` |
| 71815 | 9,015 | 432,720 | object | calls-only | passed to what was read from a property | loop | @67:8085 | `output             });           }           if (choice?.delta?.tool_c` |
| 22035 | 5,100 | 244,800 | object | calls-only | one of several things a variable may hold (phi);passed to what was read from a property;passed to something else | loop | @19:1244430 | `list[i + 1] });       }       return entries;     },     models   }; }` |
| 54069 | 1,950 | 93,600 | environment | other | one of several things a variable may hold (phi);in a variable that a handler reads;passed to what was read from a property;passed in a tail call;scope of a closure or environment that escapes;used by something not reckoned with | - | @49:20230 | `source.content == null ? { ...source, content: [] } : source;     if (` |
| 71491 | 1,950 | 93,600 | environment | other | STAYS: lent to what gives it back;one of several things a variable may hold (phi);scope of a closure or environment that escapes;scope of a closure whose code may let its scope out;used by something not reckoned with | loop | convertResolvedMessages@67:36867 | `i < transformedMessages.length; i++) {     const msg = transformedMess` |
| 17773 | 1,778 | 85,344 | environment | other | passed to what was read from a property;scope of a closure or environment that escapes;used by something not reckoned with | - | setRenderOwner@10:287027 | `liveRenderOwners(child);   if (owners === undefined)     renderOwners.` |
| 70907 | 1,500 | 48,000 | string | not-analyzed | - | - | hostMatches@65:185 | `domain}`); }  export { hostOf, hostMatches }; ` |
| 85041 | 1,401 | 67,248 | environment | stored | in a variable that a handler reads;passed to what was read from a property;scope of a closure or environment that escapes | - | @97:391487 | `this.isInitialized)           this.handleEvent(event);         else   ` |
| 85553 | 1,401 | 67,248 | environment | other | STAYS: lent to what gives it back;stored in a property or an element;one of several things a variable may hold (phi);in a variable that a handler reads;passed to what was read from a property;passed in a call that takes a list, or constructs;scope of a closure or environment that escapes;used by something not reckoned with | loop | handleEvent@97:391739 | `this.footer.invalidate();     this.programStatus.handleEvent(event);  ` |
| 19125 | 1,395 | 66,960 | environment | stored | passed to what was read from a property;scope of a closure or environment that escapes | - | requestViewRender@10:322223 | `this.handlingInput && !this.nextFrameForInput) {       this.nextFrameF` |
| 52719 | 1,386 | 66,528 | environment | stored | passed in a tail call;scope of a closure or environment that escapes | - | @26:1170040 | `event.type === "message_update") {       const runner = this._extensio` |
| 19465 | 1,264 | 60,672 | environment | other | STAYS: lent to what gives it back;one of several things a variable may hold (phi);in a variable that a handler reads;passed to what was read from a property;scope of a closure or environment that escapes;used by something not reckoned with | loop | renderLiveChildren@10:294739 | `this.changeReported = false;     const children = this.ownChildren(); ` |
| 19471 | 1,264 | 20,224 | array | stored | stored in a variable of an environment | loop | renderLiveChildren@10:294739 | `again = [];       for (let i = 0;i < changed.length; i++) {         co` |
| 41255 | 1,220 | 39,040 | string | not-analyzed | - | - | fg@21:76841 | `text}\x1B[39m`;   }   bg(color, text) {     const ansi = this.tokenAns` |
| 83135 | 1,210 | 58,080 | environment | stored | returned;scope of a closure or environment that escapes | - | @97:277533 | `getTui();       const value = Reflect.get(tui, property, tui);       i` |
| 83136 | 1,210 | 58,080 | environment | stored | returned;scope of a closure or environment that escapes | - | @97:277533 | `getTui();       const value = Reflect.get(tui, property, tui);       i` |
| 16474 | 1,155 | 36,960 | string | not-analyzed | - | loop | @10:234920 | `candidate}+`));     if (!name)       break;     if (seen.has(name))   ` |
| 136544 | 1,152 | 55,296 | environment | stored | passed to a function that was itself passed in;scope of a closure or environment that escapes | - | Promise@289:10 | `` |
| 136545 | 1,152 | 36,864 | promise-or-generator | not-analyzed | - | - | Promise@289:10 | `` |
| 136546 | 1,152 | 36,864 | closure | calls-only | passed to a function that was itself passed in | - | Promise@289:10 | `` |
| 136547 | 1,152 | 36,864 | closure | calls-only | passed to a function that was itself passed in | - | Promise@289:10 | `` |
| 66558 | 1,125 | 18,000 | array | other | stored in a variable of an environment;one of several things a variable may hold (phi);in a variable that a handler reads;iterated or spread | loop | @63:80847 | `row[1]];     let didClear = false;     for (const value of values) {  ` |
| 66560 | 1,125 | 18,000 | array | returned | returned | - | @63:80847 | `name, null];       }       yield [name, value];     }   } } var buildH` |
| 66561 | 1,125 | 18,000 | array | returned | returned | - | @63:80847 | `value];     }   } } var buildHeaders = (newHeaders) => {   const targe` |
| 83137 | 1,080 | 34,560 | closure | returned | returned | - | @97:277533 | `method = value;       return (...args) => {         const currentTui =` |
| 47076 | 1,062 | 50,976 | object | calls-only | passed to something else;passed in a tail call | - | declarationKey@26:729287 | `JSON.stringify({     name: tool.name,     description: tool.descriptio` |
| 83138 | 1,050 | 16,800 | array | calls-only | passed in a tail call | - | @97:277766 | `getTui();         if (currentTui !== methodTui) {           const curr` |
| 54068 | 900 | 28,800 | object | returned | returned;one of several things a variable may hold (phi) | generic | getLastAssistantUsageInfo@49:11470 | `i };       }     }     if (Number.isFinite(message.timestamp)) {      ` |
| 54075 | 900 | 28,800 | closure | calls-only | passed to what was read from a property | - | @49:20230 | `source, "", () => transformAssistant(msg, model, normalizeToolCallId))` |
| 71578 | 900 | 14,400 | array | calls-only | one of several things a variable may hold (phi);passed to a known function that lets it out | generic | convertResolvedMessages@67:36867 | `sources[i]] : [], undefined, (out) => {         const assistantMsg = {` |
| 71581 | 900 | 28,800 | closure | calls-only | passed to a known function that lets it out | generic | convertResolvedMessages@67:36867 | `undefined, (out) => {         const assistantMsg = {           role: "` |
| 136973 | 804 | 12,864 | array | returned | returned | - | performIteration@368:10 | `` |
| 46367 | 780 | 37,440 | object | calls-only | passed to what was read from a variable, not proven | - | @26:731102 | `{ ...partialMessage }           });           if (pending)            ` |
| 52071 | 750 | 48,000 | object | stored | stored in a property or an element;passed to something else | loop | @26:1182664 | `definition.name,       description: definition.description,       para` |
| 52075 | 750 | 48,000 | object | calls-only | one of several things a variable may hold (phi);passed to something else | loop | @26:1182664 | `definition.namespace } : {},       ...definition.annotations ? { annot` |
| 52078 | 750 | 48,000 | object | calls-only | one of several things a variable may hold (phi);passed to something else | loop | @26:1182664 | `{ ...definition.annotations } } : {},       ...definition.reachesTools` |

## long60k

processes 1; heap bytes allocated (first VM of each process, cells and extra memory) 170,449,138; allocations made by compiled code 1,374,238 (52,122,794 bytes, 30.6% of the heap's bytes)

| class | allocations | share | bytes | share |
|---|---:|---:|---:|---:|
| stays | 17,582 | 1.3% | 546,976 | 1.0% |
| stays-past-phi | 3,616 | 0.3% | 103,168 | 0.2% |
| calls-only | 264,769 | 19.3% | 8,937,545 | 17.1% |
| returned | 148,447 | 10.8% | 7,266,032 | 13.9% |
| homed | 27,176 | 2.0% | 692,128 | 1.3% |
| stored | 374,880 | 27.3% | 13,165,835 | 25.3% |
| other | 325,952 | 23.7% | 15,152,528 | 29.1% |
| not-analyzed | 208,305 | 15.2% | 6,258,582 | 12.0% |
| elided | 3,497 | 0.3% | 0 | 0.0% |
| promoted | 14 | 0.0% | 0 | 0.0% |

frame-allocatable (stays or stays past a phi, size known when compiled): 19,302 (1.4%), 619,808 bytes

| kind | allocations | share | bytes | share |
|---|---:|---:|---:|---:|
| object | 425,550 | 31.0% | 19,300,132 | 37.0% |
| environment | 383,702 | 27.9% | 19,269,216 | 37.0% |
| array | 286,381 | 20.8% | 4,576,032 | 8.8% |
| closure | 135,587 | 9.9% | 4,336,192 | 8.3% |
| string | 111,828 | 8.1% | 3,576,181 | 6.9% |
| regexp | 24,255 | 1.8% | 776,160 | 1.5% |
| promise-or-generator | 6,821 | 0.5% | 287,264 | 0.6% |
| arguments | 114 | 0.0% | 1,617 | 0.0% |

| first reason | allocations | share |
|---|---:|---:|
| scope of a closure or environment that escapes | 273,138 | 19.9% |
| returned | 124,410 | 9.1% |
| (not analyzed: string) | 111,828 | 8.1% |
| one of several things a variable may hold (phi) | 110,819 | 8.1% |
| part of an object or an array that is made | 107,217 | 7.8% |
| in a variable that a handler reads | 105,257 | 7.7% |
| passed to what was read from a property | 98,342 | 7.2% |
| stored in a variable of an environment | 72,290 | 5.3% |
| stored in a property or an element | 72,190 | 5.3% |
| (not analyzed: array) | 44,852 | 3.3% |
| passed to something else | 43,305 | 3.2% |
| passed to what was read from a variable, not proven | 27,473 | 2.0% |
| receiver of a call of what was read from it or another | 24,565 | 1.8% |
| (not analyzed: regexp) | 24,255 | 1.8% |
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
| 34964 | 39,106 | 1,877,088 | environment | other | passed to what was read from a property;scope of a closure or environment that escapes;used by something not reckoned with | - | getMatcher@20:13803 | `this.multiRegexes[index])           return this.multiRegexes[index];  ` |
| 41255 | 38,039 | 1,217,248 | string | not-analyzed | - | - | fg@21:76841 | `text}\x1B[39m`;   }   bg(color, text) {     const ansi = this.tokenAns` |
| 17884 | 27,588 | 1,324,224 | object | returned | returned | - | intersect@10:634839 | `Math.max(0, bottom - y) }; } function renderCached(context, component,` |
| 19465 | 25,093 | 1,204,464 | environment | other | STAYS: lent to what gives it back;one of several things a variable may hold (phi);in a variable that a handler reads;passed to what was read from a property;scope of a closure or environment that escapes;used by something not reckoned with | loop | renderLiveChildren@10:294739 | `this.changeReported = false;     const children = this.ownChildren(); ` |
| 19471 | 25,093 | 401,488 | array | stored | stored in a variable of an environment | loop | renderLiveChildren@10:294739 | `again = [];       for (let i = 0;i < changed.length; i++) {         co` |
| 17705 | 25,080 | 1,203,840 | environment | other | passed to what was read from a property;scope of a closure or environment that escapes;used by something not reckoned with | loop | layoutComponent@10:636663 | `Math.max(1, Math.floor(width));   const node = getLayoutNode(component` |
| 17706 | 25,080 | 1,203,840 | environment | other | STAYS: lent to what gives it back;passed to what was read from a property;scope of a closure or environment that escapes;used by something not reckoned with | loop | layoutComponent@10:636663 | `Math.max(1, Math.floor(width));   const node = getLayoutNode(component` |
| 41100 | 21,385 | 1,026,480 | environment | other | passed to what was read from a property;passed to what was read from a variable, not proven;scope of a closure or environment that escapes;used by something not reckoned with | - | @21:29990 | `textBuffer)       return;     const formatter = getActiveFormatter(sco` |
| 38662 | 20,516 | 656,512 | string | not-analyzed | - | - | spanClass@21:27832 | `node.kind}`; } function visitTokenTree(root, classPrefix, text, open, ` |
| 35014 | 19,198 | 614,336 | object | not-analyzed | - | - | Response@20:875 | `mode.data === undefined)         mode.data = {};       this.data = mod` |
| 35067 | 19,198 | 614,336 | object | stored | part of an object or an array that is made | - | startNewMode@20:28361 | `top } });         return top;       }       function endOfMode(mode, m` |
| 35068 | 19,198 | 614,336 | object | calls-only | passed to one of the language's own functions | - | startNewMode@20:28361 | `top } });         return top;       }       function endOfMode(mode, m` |
| 35076 | 19,198 | 307,168 | array | other | one of several things a variable may hold (phi);in a variable that a handler reads;iterated or spread | - | doBeginMatch@20:29489 | `newMode["on:begin"]];         for (const cb of beforeCallbacks) {     ` |
| 16783 | 17,556 | 561,792 | object | calls-only | passed to what was read from a property | - | renderCached@10:635133 | `});   else {     known.others ??= new Map;     known.others.set(safeWi` |
| 17708 | 17,556 | 842,688 | object | stored | STAYS: lent to what gives it back;part of an object or an array that is made | - | layoutComponent@10:636663 | `allocatedHeight };     return {       component,       rect,       cli` |
| 17709 | 17,556 | 280,896 | array | stored | part of an object or an array that is made | - | layoutComponent@10:636663 | `intersect(clip, rect),       children: [],       lines,       lineOffs` |
| 17711 | 17,556 | 1,404,480 | object | returned | returned | - | layoutComponent@10:636663 | `,       layer: 0     };   }   if (node.type === "scroll") {     const ` |
| 17773 | 15,083 | 723,984 | environment | other | passed to what was read from a property;scope of a closure or environment that escapes;used by something not reckoned with | - | setRenderOwner@10:287027 | `liveRenderOwners(child);   if (owners === undefined)     renderOwners.` |
| 19671 | 11,616 | 185,856 | array | not-analyzed | - | - | map@360:10 | `` |
| 19850 | 11,096 | 532,608 | environment | other | STAYS: lent to what gives it back;one of several things a variable may hold (phi);passed to a known function that lets it out;scope of a closure whose code may let its scope out;used by something not reckoned with | loop | renderInlineTokens@10:559616 | `styleContext ?? this.getDefaultInlineStyleContext();     const { apply` |
| 19854 | 11,096 | 355,072 | closure | stays | - | loop | renderInlineTokens@10:559616 | `applyText, stylePrefix } = resolvedStyleContext;     const applyTextWi` |
| 35036 | 10,258 | 164,128 | array | stored | part of an object or an array that is made | - | openNode@20:2660 | `, children: [] };       this.add(node);       this.stack.push(node);  ` |
| 35037 | 10,258 | 328,256 | object | calls-only | passed to what was read from a property | - | openNode@20:2660 | `, children: [] };       this.add(node);       this.stack.push(node);  ` |
| 37066 | 10,258 | 328,256 | string | not-analyzed | - | - | @21:29014 | `className}">`;     return true;   }, () => {     html += SPAN_CLOSE;  ` |
| 17176 | 10,037 | 481,776 | object | returned | returned | - | renderChildForContainer@10:290132 | `live.revision }; } function childChangedFrom(before, index, child, ren` |
| 13891 | 10,024 | 481,152 | environment | stored | one of several things a variable may hold (phi);passed to what was read from a variable, not proven;scope of a closure or environment that escapes | - | push@7:2828 | `event.type === "text_delta" \|\| event.type === "thinking_delta") {     ` |
| 19468 | 10,012 | 160,192 | array | stored | stored in a property or an element | loop | renderLiveChildren@10:294739 | `changed.length > 0)       this.changedChildren = [];     const renderA` |
| 53949 | 9,563 | 459,024 | environment | other | one of several things a variable may hold (phi);passed to what was read from a property;scope of a closure or environment that escapes;used by something not reckoned with | loop | inlineTokens@31:37709 | `e; ) {       if (e.length < i)         i = e.length;       else {     ` |
| 53951 | 9,561 | 305,952 | object | calls-only | passed to something else | loop | @31:38937 | `a.call({ lexer: this }, e, t)) ? (e = e.substring(o.raw.length), t.pus` |
| 53455 | 9,247 | 147,952 | array | calls-only | passed to what was read from a property;passed in a call that takes a list, or constructs | - | @31:52536 | `u.apply(r, p);             return c === false && (c = a.apply(r, p)), ` |
| 54115 | 8,639 | 414,672 | environment | other | one of several things a variable may hold (phi);passed to what was read from a property;scope of a closure or environment that escapes;used by something not reckoned with | loop | blockTokens@31:33531 | `e; ) {       if (e.length < s)         s = e.length;       else {     ` |
| 54117 | 8,637 | 276,384 | object | calls-only | passed to something else | loop | @31:33908 | `o.call({ lexer: this }, e, t)) ? (e = e.substring(r.raw.length), t.pus` |
| 16605 | 7,796 | 124,736 | array | returned | returned | - | wrapSingleLine@10:157600 | `line];   if (width > 0 && Number.isInteger(width) && isPrintableAscii(` |
| 16264 | 7,524 | 120,384 | array | returned | returned;receiver of a call of what was read from it or another;passed to something else | loop | visibleStackEntries@10:441495 | `entries.length; index++) {     const entry = entries[index];     if (e` |
| 53333 | 7,189 | 345,072 | object | returned | returned | - | inlineText@31:32152 | `n };     }   } }; var x = class l {   tokens;   options;   state;   in` |
| 53374 | 7,189 | 230,048 | object | calls-only | passed to a function that was itself passed in | - | @31:40560 | `h.call({ lexer: this }, p), typeof c == "number" && c >= 0 && (a = Mat` |
| 53960 | 7,189 | 230,048 | closure | calls-only | passed to what was read from a property | generic | inlineTokens@31:37709 | `this.options.extensions.startInline.forEach((h) => {           c = h.c` |
| 53953 | 7,187 | 459,968 | environment | other | one of several things a variable may hold (phi);passed to what was read from a property;scope of a closure or environment that escapes;used by something not reckoned with | loop | inlineTokens@31:37709 | `this.options.extensions?.startInline) {         let a = 1 / 0, p = e.s` |
| 53346 | 7,113 | 113,808 | array | stored | returned;part of an object or an array that is made;one of several things a variable may hold (phi) | - | inline@31:37051 | `this.inlineQueue.push({ src: e, tokens: t }), t;   }   linkInText(e) {` |
| 53348 | 7,113 | 227,616 | object | calls-only | passed to what was read from a property | - | inline@31:37051 | `t }), t;   }   linkInText(e) {     if (!e.includes("["))       return ` |

## replay101

processes 2; heap bytes allocated (first VM of each process, cells and extra memory) 12,752,667,147; allocations made by compiled code 6,386,010 (244,632,810 bytes, 1.9% of the heap's bytes)

| class | allocations | share | bytes | share |
|---|---:|---:|---:|---:|
| stays | 7,524 | 0.1% | 226,656 | 0.1% |
| stays-past-phi | 7,157 | 0.1% | 385,920 | 0.2% |
| calls-only | 1,880,473 | 29.4% | 58,251,874 | 23.8% |
| returned | 803,108 | 12.6% | 30,355,264 | 12.4% |
| homed | 33,123 | 0.5% | 1,058,512 | 0.4% |
| stored | 1,449,658 | 22.7% | 53,380,998 | 21.8% |
| other | 1,678,373 | 26.3% | 81,602,000 | 33.4% |
| not-analyzed | 491,860 | 7.7% | 19,371,586 | 7.9% |
| elided | 29,682 | 0.5% | 0 | 0.0% |
| promoted | 5,052 | 0.1% | 0 | 0.0% |

frame-allocatable (stays or stays past a phi, size known when compiled): 14,679 (0.2%), 612,544 bytes

| kind | allocations | share | bytes | share |
|---|---:|---:|---:|---:|
| environment | 2,304,245 | 36.1% | 115,126,928 | 47.1% |
| closure | 1,410,874 | 22.1% | 44,976,384 | 18.4% |
| object | 1,201,752 | 18.8% | 53,348,680 | 21.8% |
| array | 1,142,547 | 17.9% | 18,220,048 | 7.4% |
| promise-or-generator | 163,392 | 2.6% | 7,742,496 | 3.2% |
| string | 124,351 | 1.9% | 3,979,168 | 1.6% |
| regexp | 38,621 | 0.6% | 1,235,872 | 0.5% |
| arguments | 228 | 0.0% | 3,234 | 0.0% |

| first reason | allocations | share |
|---|---:|---:|
| one of several things a variable may hold (phi) | 921,621 | 14.4% |
| scope of a closure or environment that escapes | 768,314 | 12.0% |
| in a variable that a handler reads | 711,556 | 11.1% |
| scope of a closure whose code may let its scope out | 607,114 | 9.5% |
| passed to a known function that lets it out | 538,531 | 8.4% |
| returned | 518,579 | 8.1% |
| passed to what was read from a property | 495,809 | 7.8% |
| stored in a property or an element | 441,322 | 6.9% |
| passed in a tail call | 294,507 | 4.6% |
| (not analyzed: promise-or-generator) | 163,392 | 2.6% |
| yielded, awaited or kept by a generator | 137,030 | 2.1% |
| (not analyzed: string) | 124,351 | 1.9% |
| part of an object or an array that is made | 119,610 | 1.9% |
| (not analyzed: array) | 114,328 | 1.8% |
| stored in a variable of an environment | 83,227 | 1.3% |
| (not analyzed: object) | 51,720 | 0.8% |
| receiver of a call of what was read from it or another | 49,123 | 0.8% |
| passed to something else | 48,138 | 0.8% |
| passed in a call that takes a list, or constructs | 46,429 | 0.7% |
| (not analyzed: regexp) | 38,621 | 0.6% |
| passed to a function that was itself passed in | 34,358 | 0.5% |
| passed to what was read from a variable, not proven | 30,818 | 0.5% |
| (not analyzed: closure) | 18,072 | 0.3% |
| STAYS: nothing but this code sees it | 10,344 | 0.2% |
| used by something not reckoned with | 10,166 | 0.2% |
| passed to one of the language's own functions | 6,308 | 0.1% |
| iterated or spread | 1,260 | 0.0% |
| STAYS: lent to what gives it back | 1,134 | 0.0% |
| (not analyzed: arguments) | 228 | 0.0% |

| site | count | bytes | kind | class | reasons | in | code | text |
|---:|---:|---:|---|---|---|---|---|---|
| 54069 | 511,060 | 24,530,880 | environment | other | one of several things a variable may hold (phi);in a variable that a handler reads;passed to what was read from a property;passed in a tail call;scope of a closure or environment that escapes;used by something not reckoned with | - | @49:20230 | `source.content == null ? { ...source, content: [] } : source;     if (` |
| 71491 | 511,060 | 24,530,880 | environment | other | STAYS: lent to what gives it back;one of several things a variable may hold (phi);scope of a closure or environment that escapes;scope of a closure whose code may let its scope out;used by something not reckoned with | loop | convertResolvedMessages@67:36867 | `i < transformedMessages.length; i++) {     const msg = transformedMess` |
| 54068 | 254,520 | 8,144,640 | object | returned | returned;one of several things a variable may hold (phi) | generic | getLastAssistantUsageInfo@49:11470 | `i };       }     }     if (Number.isFinite(message.timestamp)) {      ` |
| 54075 | 254,520 | 8,144,640 | closure | calls-only | passed to what was read from a property | - | @49:20230 | `source, "", () => transformAssistant(msg, model, normalizeToolCallId))` |
| 71578 | 254,520 | 4,072,320 | array | calls-only | one of several things a variable may hold (phi);passed to a known function that lets it out | generic | convertResolvedMessages@67:36867 | `sources[i]] : [], undefined, (out) => {         const assistantMsg = {` |
| 71581 | 254,520 | 8,144,640 | closure | calls-only | passed to a known function that lets it out | generic | convertResolvedMessages@67:36867 | `undefined, (out) => {         const assistantMsg = {           role: "` |
| 54073 | 204,020 | 9,792,960 | environment | other | passed in a tail call;scope of a closure or environment that escapes;used by something not reckoned with | - | @49:20230 | `msg.role === "toolResult") {       const normalizedId = toolCallIdMap.` |
| 54074 | 204,020 | 6,528,640 | closure | calls-only | passed in a tail call | - | @49:20230 | `msg;       const make = () => {         const imageAware = vision ? ms` |
| 71582 | 204,020 | 9,792,960 | environment | stored | STAYS: lent to what gives it back;one of several things a variable may hold (phi);scope of a closure whose code may let its scope out | generic | convertResolvedMessages@67:36867 | `msg.role === "toolResult") {       let j = i;       while (j < transfo` |
| 71588 | 204,020 | 6,528,640 | closure | calls-only | passed to a known function that lets it out | generic | convertResolvedMessages@67:36867 | `unitExtra, (out) => {         const imageBlocks = [];         for (con` |
| 136932 | 176,864 | 5,659,648 | object | returned | returned | - | generatorResume@345:10 | `` |
| 13891 | 169,478 | 8,134,944 | environment | stored | one of several things a variable may hold (phi);passed to what was read from a variable, not proven;scope of a closure or environment that escapes | - | push@7:2828 | `event.type === "text_delta" \|\| event.type === "thinking_delta") {     ` |
| 42311 | 130,290 | 6,253,920 | object | returned | returned | - | flushSseEvent@25:583 | `state.raw   };   state.event = null;   state.data = [];   state.raw = ` |
| 42312 | 130,290 | 2,084,640 | array | stored | stored in a property or an element | - | flushSseEvent@25:583 | `state.data = [];   state.raw = [];   return event; } function decodeSs` |
| 42313 | 130,290 | 2,084,640 | array | stored | stored in a property or an element | - | flushSseEvent@25:583 | `state.raw = [];   return event; } function decodeSseLine(line, state, ` |
| 71815 | 121,402 | 5,827,296 | object | calls-only | passed to what was read from a property | loop | @67:8085 | `output             });           }           if (choice?.delta?.tool_c` |
| 54071 | 51,510 | 2,472,480 | environment | other | passed in a tail call;scope of a closure or environment that escapes;used by something not reckoned with | - | @49:20230 | `msg.role === "user") {       if (vision \|\| !Array.isArray(msg.content)` |
| 54072 | 51,510 | 1,648,320 | closure | calls-only | passed in a tail call | - | @49:20230 | `content = msg.content;       const make = () => ({         ...msg,    ` |
| 71574 | 51,510 | 824,160 | array | calls-only | one of several things a variable may hold (phi);passed to a known function that lets it out | generic | convertResolvedMessages@67:36867 | `sources[i]] : [], undefined, (out) => {         if (typeof msg.content` |
| 71577 | 51,510 | 1,648,320 | closure | calls-only | passed to a known function that lets it out | generic | convertResolvedMessages@67:36867 | `undefined, (out) => {         if (typeof msg.content === "string") {  ` |
| 19465 | 28,241 | 1,355,568 | environment | other | STAYS: lent to what gives it back;one of several things a variable may hold (phi);in a variable that a handler reads;passed to what was read from a property;scope of a closure or environment that escapes;used by something not reckoned with | loop | renderLiveChildren@10:294739 | `this.changeReported = false;     const children = this.ownChildren(); ` |
| 19471 | 28,241 | 451,856 | array | stored | stored in a variable of an environment | loop | renderLiveChildren@10:294739 | `again = [];       for (let i = 0;i < changed.length; i++) {         co` |
| 17773 | 23,843 | 1,144,464 | environment | other | passed to what was read from a property;scope of a closure or environment that escapes;used by something not reckoned with | - | setRenderOwner@10:287027 | `liveRenderOwners(child);   if (owners === undefined)     renderOwners.` |
| 70907 | 20,200 | 646,400 | string | not-analyzed | - | - | hostMatches@65:185 | `domain}`); }  export { hostOf, hostMatches }; ` |
| 85041 | 18,790 | 901,920 | environment | stored | in a variable that a handler reads;passed to what was read from a property;scope of a closure or environment that escapes | - | @97:391487 | `this.isInitialized)           this.handleEvent(event);         else   ` |
| 85553 | 18,790 | 901,920 | environment | other | STAYS: lent to what gives it back;stored in a property or an element;one of several things a variable may hold (phi);in a variable that a handler reads;passed to what was read from a property;passed in a call that takes a list, or constructs;scope of a closure or environment that escapes;used by something not reckoned with | loop | handleEvent@97:391739 | `this.footer.invalidate();     this.programStatus.handleEvent(event);  ` |
| 52719 | 18,588 | 892,224 | environment | stored | passed in a tail call;scope of a closure or environment that escapes | - | @26:1170040 | `event.type === "message_update") {       const runner = this._extensio` |
| 41255 | 18,324 | 586,368 | string | not-analyzed | - | - | fg@21:76841 | `text}\x1B[39m`;   }   bg(color, text) {     const ansi = this.tokenAns` |
| 19125 | 18,048 | 866,304 | environment | stored | passed to what was read from a property;scope of a closure or environment that escapes | - | requestViewRender@10:322223 | `this.handlingInput && !this.nextFrameForInput) {       this.nextFrameF` |
| 83135 | 16,223 | 778,704 | environment | stored | returned;scope of a closure or environment that escapes | - | @97:277533 | `getTui();       const value = Reflect.get(tui, property, tui);       i` |
| 83136 | 16,223 | 778,704 | environment | stored | returned;scope of a closure or environment that escapes | - | @97:277533 | `getTui();       const value = Reflect.get(tui, property, tui);       i` |
| 136544 | 15,360 | 737,280 | environment | stored | passed to a function that was itself passed in;scope of a closure or environment that escapes | - | Promise@289:10 | `` |
| 136545 | 15,360 | 491,520 | promise-or-generator | not-analyzed | - | - | Promise@289:10 | `` |
| 136546 | 15,360 | 491,520 | closure | calls-only | passed to a function that was itself passed in | - | Promise@289:10 | `` |
| 136547 | 15,360 | 491,520 | closure | calls-only | passed to a function that was itself passed in | - | Promise@289:10 | `` |
| 66558 | 15,150 | 242,400 | array | other | stored in a variable of an environment;one of several things a variable may hold (phi);in a variable that a handler reads;iterated or spread | loop | @63:80847 | `row[1]];     let didClear = false;     for (const value of values) {  ` |
| 66560 | 15,150 | 242,400 | array | returned | returned | - | @63:80847 | `name, null];       }       yield [name, value];     }   } } var buildH` |
| 66561 | 15,150 | 242,400 | array | returned | returned | - | @63:80847 | `value];     }   } } var buildHeaders = (newHeaders) => {   const targe` |
| 83137 | 13,758 | 440,256 | closure | returned | returned | - | @97:277533 | `method = value;       return (...args) => {         const currentTui =` |
| 83138 | 13,171 | 210,736 | array | calls-only | passed in a tail call | - | @97:277766 | `getTui();         if (currentTui !== methodTui) {           const curr` |

## restored6000

processes 1; heap bytes allocated (first VM of each process, cells and extra memory) 261,328,139; allocations made by compiled code 2,442,212 (88,150,917 bytes, 33.7% of the heap's bytes)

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
| 54069 | 382,032 | 18,337,536 | environment | other | one of several things a variable may hold (phi);in a variable that a handler reads;passed to what was read from a property;passed in a tail call;scope of a closure or environment that escapes;used by something not reckoned with | - | @49:20230 | `source.content == null ? { ...source, content: [] } : source;     if (` |
| 71491 | 382,032 | 18,337,536 | environment | other | STAYS: lent to what gives it back;one of several things a variable may hold (phi);scope of a closure or environment that escapes;scope of a closure whose code may let its scope out;used by something not reckoned with | loop | convertResolvedMessages@67:36867 | `i < transformedMessages.length; i++) {     const msg = transformedMess` |
| 54071 | 191,016 | 9,168,768 | environment | other | passed in a tail call;scope of a closure or environment that escapes;used by something not reckoned with | - | @49:20230 | `msg.role === "user") {       if (vision \|\| !Array.isArray(msg.content)` |
| 71574 | 191,016 | 3,056,256 | array | calls-only | one of several things a variable may hold (phi);passed to a known function that lets it out | generic | convertResolvedMessages@67:36867 | `sources[i]] : [], undefined, (out) => {         if (typeof msg.content` |
| 71577 | 191,016 | 6,112,512 | closure | calls-only | passed to a known function that lets it out | generic | convertResolvedMessages@67:36867 | `undefined, (out) => {         if (typeof msg.content === "string") {  ` |
| 54075 | 190,953 | 6,110,496 | closure | calls-only | passed to what was read from a property | - | @49:20230 | `source, "", () => transformAssistant(msg, model, normalizeToolCallId))` |
| 71578 | 190,953 | 3,055,248 | array | calls-only | one of several things a variable may hold (phi);passed to a known function that lets it out | generic | convertResolvedMessages@67:36867 | `sources[i]] : [], undefined, (out) => {         const assistantMsg = {` |
| 71581 | 190,953 | 6,110,496 | closure | calls-only | passed to a known function that lets it out | generic | convertResolvedMessages@67:36867 | `undefined, (out) => {         const assistantMsg = {           role: "` |
| 54068 | 189,000 | 6,048,000 | object | returned | returned;one of several things a variable may hold (phi) | generic | getLastAssistantUsageInfo@49:11470 | `i };       }     }     if (Number.isFinite(message.timestamp)) {      ` |
| 64139 | 18,496 | 887,808 | object | calls-only | passed to what was read from a property | - | set@51:445 | `});   }   finish(exclusive) {     const order = exclusive ? this.base ` |
| 13891 | 7,056 | 338,688 | environment | stored | one of several things a variable may hold (phi);passed to what was read from a variable, not proven;scope of a closure or environment that escapes | - | push@7:2828 | `event.type === "text_delta" \|\| event.type === "thinking_delta") {     ` |
| 20313 | 6,189 | 198,048 | object | not-analyzed | - | - | ObjectSnapshot@14:310 | `this.keys = keys;     this.values = values;   } }  class ArraySnapshot` |
| 20336 | 6,189 | 99,024 | array | calls-only | one of several things a variable may hold (phi);passed in a call that takes a list, or constructs | loop | snapshot@14:757 | `new Array(keys.length);       for (let i = 0;i < keys.length; i++) {  ` |
| 20317 | 6,127 | 98,032 | array | calls-only | passed in a call that takes a list, or constructs | - | @14:2959 | `text]); var EMPTY = new Blob([]); function conversationFor(key) {   re` |
| 42820 | 6,127 | 98,032 | array | returned | returned | - | sessionEntryToContextMessages@26:550020 | `message];   }   if (entry.type === "custom_message") {     return [   ` |
| 20329 | 6,126 | 196,032 | string | not-analyzed | - | - | encodeItem@14:6407 | `JSON.stringify(item) ?? "null"}`); } function jsonBodyParts(body, key,` |
| 53990 | 6,123 | 391,872 | environment | other | passed to what was read from a property;scope of a closure or environment that escapes;used by something not reckoned with | - | transformAssistant@49:18246 | `assistantMsg.provider === model.provider && assistantMsg.api === model` |
| 53993 | 6,123 | 391,872 | environment | other | passed to what was read from a property;scope of a closure or environment that escapes;used by something not reckoned with | - | transformAssistant@49:18246 | `assistantMsg.provider === model.provider && assistantMsg.api === model` |
| 53994 | 6,123 | 97,968 | array | stored | stored in a variable of an environment | - | transformAssistant@49:18246 | `transformedContent = [];   assistantMsg.content.forEach((block) => {  ` |
| 54001 | 6,123 | 293,904 | object | returned | returned | - | transformAssistant@49:18246 | `}; } function containsOnlyText(blocks) {   for (const block of blocks)` |
| 64263 | 6,123 | 97,968 | array | stored | part of an object or an array that is made;passed to a function that was itself passed in | loop | unit@51:3771 | `order.set(position, sources[0], undefined);     const items = [];     ` |
| 64264 | 6,123 | 489,840 | object | calls-only | passed to what was read from a property | loop | unit@51:3771 | `undefined       };       order.set(position, sources[0], kept);       ` |
| 70997 | 6,123 | 97,968 | array | not-analyzed | - | - | map@360:10 | `` |
| 71000 | 6,123 | 97,968 | array | not-analyzed | - | - | map@360:10 | `` |
| 71002 | 6,123 | 97,968 | array | not-analyzed | - | - | filter@325:10 | `` |
| 71135 | 6,123 | 195,936 | object | calls-only | passed to what was read from a property | - | @67:40190 | `compat.requiresNonNullAssistantContent ? "" : null         };         ` |
| 71136 | 6,123 | 97,968 | array | not-analyzed | - | - | filter@325:10 | `` |
| 71138 | 6,123 | 97,968 | array | not-analyzed | - | - | filter@325:10 | `` |
| 71140 | 6,123 | 97,968 | array | not-analyzed | - | - | map@360:10 | `` |
| 71143 | 6,123 | 195,936 | object | stored | stored in a property or an element | loop | @67:40511 | `sanitizeSurrogates(block.text)         }));         const assistantTex` |
| 71146 | 6,123 | 97,968 | array | not-analyzed | - | - | map@360:10 | `` |
| 71147 | 6,123 | 97,968 | array | not-analyzed | - | - | filter@325:10 | `` |
| 71148 | 6,123 | 97,968 | array | not-analyzed | - | - | filter@325:10 | `` |
| 71150 | 6,123 | 97,968 | array | not-analyzed | - | - | filter@325:10 | `` |
| 52101 | 6,001 | 96,016 | array | returned | returned | - | @26:1192124 | `entry.message] : []);     if (systemMessages.length === 0)       retur` |
| 45759 | 6,000 | 192,000 | object | stored | stored in a property or an element | loop | @26:553064 | `projectContextEntry(sourceEntry, edits.get(sourceEntry.id))   }));   r` |
| 48550 | 6,000 | 288,000 | environment | other | passed in a tail call;scope of a closure or environment that escapes;used by something not reckoned with | - | projectContextEntry@26:551925 | `sessionEntryToContextMessages(entry);   if (!edit)     return messages` |
| 71039 | 6,000 | 192,000 | object | calls-only | passed to what was read from a property | - | @67:39186 | `sanitizeSurrogates(msg.content)           });           return true;  ` |
| 136932 | 4,410 | 141,120 | object | returned | returned | - | generatorResume@345:10 | `` |
| 64158 | 3,123 | 99,936 | object | calls-only | passed to what was read from a property | - | derive@51:5293 | `});     return value;   }   sentValues() {     return new SentValues(t` |

## resume2292

processes 1; heap bytes allocated (first VM of each process, cells and extra memory) 288,439,434; allocations made by compiled code 1,856,669 (69,250,615 bytes, 24.0% of the heap's bytes)

| class | allocations | share | bytes | share |
|---|---:|---:|---:|---:|
| stays | 30,647 | 1.7% | 908,640 | 1.3% |
| stays-past-phi | 4,808 | 0.3% | 81,824 | 0.1% |
| calls-only | 453,592 | 24.4% | 15,621,273 | 22.6% |
| returned | 135,738 | 7.3% | 6,294,768 | 9.1% |
| homed | 52,044 | 2.8% | 1,202,528 | 1.7% |
| stored | 481,926 | 26.0% | 15,977,019 | 23.1% |
| other | 358,776 | 19.3% | 16,683,984 | 24.1% |
| not-analyzed | 329,652 | 17.8% | 12,480,579 | 18.0% |
| elided | 9,481 | 0.5% | 0 | 0.0% |
| promoted | 5 | 0.0% | 0 | 0.0% |

frame-allocatable (stays or stays past a phi, size known when compiled): 26,318 (1.4%), 844,272 bytes

| kind | allocations | share | bytes | share |
|---|---:|---:|---:|---:|
| object | 484,207 | 26.1% | 23,733,556 | 34.3% |
| environment | 459,984 | 24.8% | 23,493,920 | 33.9% |
| array | 455,633 | 24.5% | 7,383,664 | 10.7% |
| closure | 239,690 | 12.9% | 7,666,432 | 11.1% |
| string | 159,508 | 8.6% | 5,104,224 | 7.4% |
| regexp | 55,920 | 3.0% | 1,789,440 | 2.6% |
| promise-or-generator | 1,653 | 0.1% | 79,280 | 0.1% |
| arguments | 74 | 0.0% | 99 | 0.0% |

| first reason | allocations | share |
|---|---:|---:|
| scope of a closure or environment that escapes | 323,341 | 17.4% |
| one of several things a variable may hold (phi) | 169,150 | 9.1% |
| (not analyzed: string) | 159,508 | 8.6% |
| passed to what was read from a property | 140,639 | 7.6% |
| in a variable that a handler reads | 137,298 | 7.4% |
| returned | 122,435 | 6.6% |
| stored in a property or an element | 104,954 | 5.7% |
| part of an object or an array that is made | 102,513 | 5.5% |
| receiver of a call of what was read from it or another | 79,571 | 4.3% |
| passed to something else | 77,113 | 4.2% |
| stored in a variable of an environment | 75,682 | 4.1% |
| (not analyzed: object) | 70,183 | 3.8% |
| (not analyzed: regexp) | 55,920 | 3.0% |
| (not analyzed: array) | 50,895 | 2.7% |
| passed in a call that takes a list, or constructs | 50,660 | 2.7% |
| scope of a closure whose code may let its scope out | 31,330 | 1.7% |
| passed to a function that was itself passed in | 25,745 | 1.4% |
| passed to what was read from a variable, not proven | 21,989 | 1.2% |
| passed to a known function that lets it out | 20,252 | 1.1% |
| passed to one of the language's own functions | 18,549 | 1.0% |
| STAYS: nothing but this code sees it | 6,307 | 0.3% |
| passed in a tail call | 5,966 | 0.3% |
| used by something not reckoned with | 1,863 | 0.1% |
| (not analyzed: promise-or-generator) | 1,653 | 0.1% |
| yielded, awaited or kept by a generator | 1,448 | 0.1% |
| STAYS: lent to what gives it back | 837 | 0.0% |
| (not analyzed: closure) | 770 | 0.0% |
| (not analyzed: arguments) | 74 | 0.0% |
| iterated or spread | 24 | 0.0% |

| site | count | bytes | kind | class | reasons | in | code | text |
|---:|---:|---:|---|---|---|---|---|---|
| 41255 | 51,692 | 1,654,144 | string | not-analyzed | - | - | fg@21:76841 | `text}\x1B[39m`;   }   bg(color, text) {     const ansi = this.tokenAns` |
| 34964 | 37,612 | 1,805,376 | environment | other | passed to what was read from a property;scope of a closure or environment that escapes;used by something not reckoned with | - | getMatcher@20:13803 | `this.multiRegexes[index])           return this.multiRegexes[index];  ` |
| 53455 | 24,818 | 397,088 | array | calls-only | passed to what was read from a property;passed in a call that takes a list, or constructs | - | @31:52536 | `u.apply(r, p);             return c === false && (c = a.apply(r, p)), ` |
| 53949 | 24,818 | 1,191,264 | environment | other | one of several things a variable may hold (phi);passed to what was read from a property;scope of a closure or environment that escapes;used by something not reckoned with | loop | inlineTokens@31:37709 | `e; ) {       if (e.length < i)         i = e.length;       else {     ` |
| 53951 | 24,816 | 794,112 | object | calls-only | passed to something else | loop | @31:38937 | `a.call({ lexer: this }, e, t)) ? (e = e.substring(o.raw.length), t.pus` |
| 16605 | 22,620 | 361,920 | array | returned | returned | - | wrapSingleLine@10:157600 | `line];   if (width > 0 && Number.isInteger(width) && isPrintableAscii(` |
| 41100 | 21,532 | 1,033,536 | environment | other | passed to what was read from a property;passed to what was read from a variable, not proven;scope of a closure or environment that escapes;used by something not reckoned with | - | @21:29990 | `textBuffer)       return;     const formatter = getActiveFormatter(sco` |
| 38662 | 20,772 | 664,704 | string | not-analyzed | - | - | spanClass@21:27832 | `node.kind}`; } function visitTokenTree(root, classPrefix, text, open, ` |
| 19850 | 19,146 | 919,008 | environment | other | STAYS: lent to what gives it back;one of several things a variable may hold (phi);passed to a known function that lets it out;scope of a closure whose code may let its scope out;used by something not reckoned with | loop | renderInlineTokens@10:559616 | `styleContext ?? this.getDefaultInlineStyleContext();     const { apply` |
| 19854 | 19,146 | 612,672 | closure | stays | - | loop | renderInlineTokens@10:559616 | `applyText, stylePrefix } = resolvedStyleContext;     const applyTextWi` |
| 54115 | 19,019 | 912,912 | environment | other | one of several things a variable may hold (phi);passed to what was read from a property;scope of a closure or environment that escapes;used by something not reckoned with | loop | blockTokens@31:33531 | `e; ) {       if (e.length < s)         s = e.length;       else {     ` |
| 54117 | 19,017 | 608,544 | object | calls-only | passed to something else | loop | @31:33908 | `o.call({ lexer: this }, e, t)) ? (e = e.substring(r.raw.length), t.pus` |
| 35014 | 18,426 | 589,632 | object | not-analyzed | - | - | Response@20:875 | `mode.data === undefined)         mode.data = {};       this.data = mod` |
| 35067 | 18,426 | 589,632 | object | stored | part of an object or an array that is made | - | startNewMode@20:28361 | `top } });         return top;       }       function endOfMode(mode, m` |
| 35068 | 18,426 | 589,632 | object | calls-only | passed to one of the language's own functions | - | startNewMode@20:28361 | `top } });         return top;       }       function endOfMode(mode, m` |
| 35076 | 18,426 | 294,816 | array | other | one of several things a variable may hold (phi);in a variable that a handler reads;iterated or spread | - | doBeginMatch@20:29489 | `newMode["on:begin"]];         for (const cb of beforeCallbacks) {     ` |
| 17773 | 18,180 | 872,640 | environment | other | passed to what was read from a property;scope of a closure or environment that escapes;used by something not reckoned with | - | setRenderOwner@10:287027 | `liveRenderOwners(child);   if (owners === undefined)     renderOwners.` |
| 18899 | 17,922 | 286,752 | array | calls-only | receiver of a call of what was read from it or another | - | getActiveCodes@10:145602 | `this.bold)       codes.push("1");     if (this.dim)       codes.push("` |
| 19882 | 17,146 | 823,008 | environment | other | stored in a property or an element;stored in a variable of an environment;one of several things a variable may hold (phi);in a variable that a handler reads;passed to what was read from a property;scope of a closure or environment that escapes;used by something not reckoned with | loop | renderToken@10:554273 | `token.type) {       case "heading": {         const headingLevel = tok` |
| 19883 | 17,146 | 274,336 | array | homed | returned;one of several things a variable may hold (phi);in a variable that a handler reads;receiver of a call of what was read from it or another;passed to something else;passed in a call that takes a list, or constructs | loop | renderToken@10:554273 | `token.type) {       case "heading": {         const headingLevel = tok` |
| 19671 | 15,710 | 251,360 | array | not-analyzed | - | - | map@360:10 | `` |
| 17243 | 15,682 | 501,824 | object | calls-only | passed to what was read from a property | - | lexInlineTokens@10:511842 | `, next: 0 });       try {         return super.inlineTokens(src, token` |
| 17262 | 15,682 | 250,912 | array | stored | stored in a property or an element;receiver of a call of what was read from it or another;passed to something else | loop | latexStart@10:510937 | `undefined) {         const delimiters = [];         const delimiter = ` |
| 17264 | 15,682 | 501,824 | regexp | not-analyzed | - | loop | latexStart@10:510937 | `undefined) {         const delimiters = [];         const delimiter = ` |
| 53333 | 15,682 | 752,736 | object | returned | returned | - | inlineText@31:32152 | `n };     }   } }; var x = class l {   tokens;   options;   state;   in` |
| 53374 | 15,682 | 501,824 | object | calls-only | passed to a function that was itself passed in | - | @31:40560 | `h.call({ lexer: this }, p), typeof c == "number" && c >= 0 && (a = Mat` |
| 53923 | 15,682 | 752,736 | environment | other | stored in a variable of an environment;one of several things a variable may hold (phi);passed to what was read from a property;scope of a closure or environment that escapes;used by something not reckoned with | loop | inlineTokens@31:37709 | `e, t = []) {     this.tokenizer.lexer = this;     let n = e;     if (t` |
| 53927 | 15,682 | 752,736 | environment | other | stored in a variable of an environment;one of several things a variable may hold (phi);passed to what was read from a property;scope of a closure or environment that escapes;used by something not reckoned with | loop | inlineTokens@31:37709 | `e, t = []) {     this.tokenizer.lexer = this;     let n = e;     if (t` |
| 53933 | 15,682 | 501,824 | environment | other | stored in a variable of an environment;one of several things a variable may hold (phi);passed to what was read from a property;scope of a closure or environment that escapes;used by something not reckoned with | loop | inlineTokens@31:37709 | `t = []) {     this.tokenizer.lexer = this;     let n = e;     if (this` |
| 53942 | 15,682 | 501,824 | closure | calls-only | passed to what was read from a property | loop | inlineTokens@31:37709 | `this.tokenizer.rules.inline.anyPunctuation, (o) => "+".repeat(o.length` |
| 53944 | 15,682 | 501,824 | closure | calls-only | passed to what was read from a property | loop | inlineTokens@31:37709 | `this.tokenizer.rules.inline.blockSkip, (o, u, a) => {       let p = a ` |
| 53960 | 15,682 | 501,824 | closure | calls-only | passed to what was read from a property | generic | inlineTokens@31:37709 | `this.options.extensions.startInline.forEach((h) => {           c = h.c` |
| 53953 | 15,680 | 1,003,520 | environment | other | one of several things a variable may hold (phi);passed to what was read from a property;scope of a closure or environment that escapes;used by something not reckoned with | loop | inlineTokens@31:37709 | `this.options.extensions?.startInline) {         let a = 1 / 0, p = e.s` |
| 53289 | 14,541 | 232,656 | array | calls-only | receiver of a call of what was read from it or another | - | @30:15340 | `arguments_.length === 1) {       return applyStyle(builder, "" + argum` |
| 19620 | 14,324 | 687,552 | environment | stored | part of an object or an array that is made;one of several things a variable may hold (phi);scope of a closure or environment that escapes | - | blockParts@10:538510 | `resumedBlocks.get(token);     if (token.type === "list") {       const` |
| 19687 | 14,324 | 687,552 | environment | stored | stored in a variable of an environment;one of several things a variable may hold (phi);in a variable that a handler reads;passed to what was read from a property;scope of a closure or environment that escapes | loop | renderBlock@10:533940 | `markdownCaching ? renderedBlocks.get(token) : undefined;     if (known` |
| 19688 | 14,324 | 1,604,288 | environment | stored | STAYS: lent to what gives it back;stored in a variable of an environment;one of several things a variable may hold (phi);in a variable that a handler reads;passed to what was read from a property;scope of a closure or environment that escapes | loop | renderBlock@10:533940 | `markdownCaching ? renderedBlocks.get(token) : undefined;     if (known` |
| 19689 | 14,324 | 229,184 | array | stored | stored in a variable of an environment | loop | renderBlock@10:533940 | `lines = [];     const add = (line) => {       if (isImageLine(line)) {` |
| 19690 | 14,324 | 458,368 | closure | stored | stored in a variable of an environment | loop | renderBlock@10:533940 | `add = (line) => {       if (isImageLine(line)) {         lines.push(li` |
| 19691 | 14,324 | 458,368 | closure | stored | stored in a variable of an environment | loop | renderBlock@10:533940 | `addWrapped = (line) => {       for (const wrappedLine of this.wrapLine` |

## all workloads

processes 15; heap bytes allocated (first VM of each process, cells and extra memory) 13,657,655,598; allocations made by compiled code 12,726,623 (480,247,714 bytes, 3.5% of the heap's bytes)

| class | allocations | share | bytes | share |
|---|---:|---:|---:|---:|
| stays | 58,448 | 0.5% | 1,771,168 | 0.4% |
| stays-past-phi | 18,551 | 0.1% | 686,880 | 0.1% |
| calls-only | 3,749,546 | 29.5% | 114,977,751 | 23.9% |
| returned | 1,382,745 | 10.9% | 53,937,664 | 11.2% |
| homed | 118,862 | 0.9% | 3,174,576 | 0.7% |
| stored | 2,679,209 | 21.1% | 96,192,421 | 20.0% |
| other | 3,429,717 | 26.9% | 165,093,552 | 34.4% |
| not-analyzed | 1,232,916 | 9.7% | 44,413,702 | 9.2% |
| elided | 50,514 | 0.4% | 0 | 0.0% |
| promoted | 6,115 | 0.0% | 0 | 0.0% |

frame-allocatable (stays or stays past a phi, size known when compiled): 65,848 (0.5%), 2,279,632 bytes

| kind | allocations | share | bytes | share |
|---|---:|---:|---:|---:|
| environment | 4,287,615 | 33.7% | 214,230,928 | 44.6% |
| object | 2,576,289 | 20.2% | 115,518,988 | 24.1% |
| closure | 2,575,005 | 20.2% | 82,167,488 | 17.1% |
| array | 2,516,264 | 19.8% | 40,348,640 | 8.4% |
| string | 422,124 | 3.3% | 13,505,461 | 2.8% |
| promise-or-generator | 219,050 | 1.7% | 10,335,840 | 2.2% |
| regexp | 128,577 | 1.0% | 4,114,464 | 0.9% |
| arguments | 1,699 | 0.0% | 25,905 | 0.0% |

| first reason | allocations | share |
|---|---:|---:|
| one of several things a variable may hold (phi) | 1,819,054 | 14.3% |
| scope of a closure or environment that escapes | 1,667,221 | 13.1% |
| in a variable that a handler reads | 1,370,401 | 10.8% |
| scope of a closure whose code may let its scope out | 1,070,526 | 8.4% |
| passed to what was read from a property | 1,023,406 | 8.0% |
| passed to a known function that lets it out | 968,507 | 7.6% |
| returned | 865,469 | 6.8% |
| stored in a property or an element | 755,026 | 5.9% |
| (not analyzed: string) | 422,124 | 3.3% |
| part of an object or an array that is made | 379,620 | 3.0% |
| passed in a tail call | 315,003 | 2.5% |
| (not analyzed: array) | 304,883 | 2.4% |
| stored in a variable of an environment | 277,210 | 2.2% |
| (not analyzed: promise-or-generator) | 219,050 | 1.7% |
| passed to something else | 191,737 | 1.5% |
| yielded, awaited or kept by a generator | 184,064 | 1.4% |
| (not analyzed: object) | 160,961 | 1.3% |
| receiver of a call of what was read from it or another | 159,796 | 1.3% |
| passed in a call that takes a list, or constructs | 131,587 | 1.0% |
| (not analyzed: regexp) | 128,577 | 1.0% |
| passed to what was read from a variable, not proven | 90,869 | 0.7% |
| passed to a function that was itself passed in | 89,567 | 0.7% |
| passed to one of the language's own functions | 46,476 | 0.4% |
| (not analyzed: closure) | 32,268 | 0.3% |
| STAYS: nothing but this code sees it | 23,602 | 0.2% |
| used by something not reckoned with | 22,279 | 0.2% |
| STAYS: lent to what gives it back | 3,760 | 0.0% |
| iterated or spread | 1,881 | 0.0% |
| (not analyzed: arguments) | 1,699 | 0.0% |

| site | count | bytes | kind | class | reasons | in | code | text |
|---:|---:|---:|---|---|---|---|---|---|
| 54069 | 895,202 | 42,969,696 | environment | other | one of several things a variable may hold (phi);in a variable that a handler reads;passed to what was read from a property;passed in a tail call;scope of a closure or environment that escapes;used by something not reckoned with | - | @49:20230 | `source.content == null ? { ...source, content: [] } : source;     if (` |
| 71491 | 895,158 | 42,967,584 | environment | other | STAYS: lent to what gives it back;one of several things a variable may hold (phi);scope of a closure or environment that escapes;scope of a closure whose code may let its scope out;used by something not reckoned with | loop | convertResolvedMessages@67:36867 | `i < transformedMessages.length; i++) {     const msg = transformedMess` |
| 54075 | 446,407 | 14,285,024 | closure | calls-only | passed to what was read from a property | - | @49:20230 | `source, "", () => transformAssistant(msg, model, normalizeToolCallId))` |
| 71578 | 446,407 | 7,142,512 | array | calls-only | one of several things a variable may hold (phi);passed to a known function that lets it out | generic | convertResolvedMessages@67:36867 | `sources[i]] : [], undefined, (out) => {         const assistantMsg = {` |
| 71581 | 446,407 | 14,285,024 | closure | calls-only | passed to a known function that lets it out | generic | convertResolvedMessages@67:36867 | `undefined, (out) => {         const assistantMsg = {           role: "` |
| 54068 | 444,454 | 14,222,528 | object | returned | returned;one of several things a variable may hold (phi) | generic | getLastAssistantUsageInfo@49:11470 | `i };       }     }     if (Number.isFinite(message.timestamp)) {      ` |
| 54071 | 242,775 | 11,653,200 | environment | other | passed in a tail call;scope of a closure or environment that escapes;used by something not reckoned with | - | @49:20230 | `msg.role === "user") {       if (vision \|\| !Array.isArray(msg.content)` |
| 71574 | 242,775 | 3,884,400 | array | calls-only | one of several things a variable may hold (phi);passed to a known function that lets it out | generic | convertResolvedMessages@67:36867 | `sources[i]] : [], undefined, (out) => {         if (typeof msg.content` |
| 71577 | 242,775 | 7,768,800 | closure | calls-only | passed to a known function that lets it out | generic | convertResolvedMessages@67:36867 | `undefined, (out) => {         if (typeof msg.content === "string") {  ` |
| 54073 | 204,848 | 9,832,704 | environment | other | passed in a tail call;scope of a closure or environment that escapes;used by something not reckoned with | - | @49:20230 | `msg.role === "toolResult") {       const normalizedId = toolCallIdMap.` |
| 54074 | 204,848 | 6,555,136 | closure | calls-only | passed in a tail call | - | @49:20230 | `msg;       const make = () => {         const imageAware = vision ? ms` |
| 71582 | 204,804 | 9,830,592 | environment | stored | STAYS: lent to what gives it back;one of several things a variable may hold (phi);scope of a closure whose code may let its scope out | generic | convertResolvedMessages@67:36867 | `msg.role === "toolResult") {       let j = i;       while (j < transfo` |
| 71588 | 204,804 | 6,553,728 | closure | calls-only | passed to a known function that lets it out | generic | convertResolvedMessages@67:36867 | `unitExtra, (out) => {         const imageBlocks = [];         for (con` |
| 136932 | 204,775 | 6,552,800 | object | returned | returned | - | generatorResume@345:10 | `` |
| 13891 | 202,246 | 9,707,808 | environment | stored | one of several things a variable may hold (phi);passed to what was read from a variable, not proven;scope of a closure or environment that escapes | - | push@7:2828 | `event.type === "text_delta" \|\| event.type === "thinking_delta") {     ` |
| 42311 | 146,190 | 7,017,120 | object | returned | returned | - | flushSseEvent@25:583 | `state.raw   };   state.event = null;   state.data = [];   state.raw = ` |
| 42312 | 146,190 | 2,339,040 | array | stored | stored in a property or an element | - | flushSseEvent@25:583 | `state.data = [];   state.raw = [];   return event; } function decodeSs` |
| 42313 | 146,190 | 2,339,040 | array | stored | stored in a property or an element | - | flushSseEvent@25:583 | `state.raw = [];   return event; } function decodeSseLine(line, state, ` |
| 71815 | 136,238 | 6,539,424 | object | calls-only | passed to what was read from a property | loop | @67:8085 | `output             });           }           if (choice?.delta?.tool_c` |
| 41255 | 109,275 | 3,496,800 | string | not-analyzed | - | - | fg@21:76841 | `text}\x1B[39m`;   }   bg(color, text) {     const ansi = this.tokenAns` |
| 34964 | 76,718 | 3,682,464 | environment | other | passed to what was read from a property;scope of a closure or environment that escapes;used by something not reckoned with | - | getMatcher@20:13803 | `this.multiRegexes[index])           return this.multiRegexes[index];  ` |
| 19465 | 59,190 | 2,841,120 | environment | other | STAYS: lent to what gives it back;one of several things a variable may hold (phi);in a variable that a handler reads;passed to what was read from a property;scope of a closure or environment that escapes;used by something not reckoned with | loop | renderLiveChildren@10:294739 | `this.changeReported = false;     const children = this.ownChildren(); ` |
| 19471 | 59,190 | 947,040 | array | stored | stored in a variable of an environment | loop | renderLiveChildren@10:294739 | `again = [];       for (let i = 0;i < changed.length; i++) {         co` |
| 17773 | 58,884 | 2,826,432 | environment | other | passed to what was read from a property;scope of a closure or environment that escapes;used by something not reckoned with | - | setRenderOwner@10:287027 | `liveRenderOwners(child);   if (owners === undefined)     renderOwners.` |
| 54072 | 53,775 | 1,720,800 | closure | calls-only | passed in a tail call | - | @49:20230 | `content = msg.content;       const make = () => ({         ...msg,    ` |
| 41100 | 42,917 | 2,060,016 | environment | other | passed to what was read from a property;passed to what was read from a variable, not proven;scope of a closure or environment that escapes;used by something not reckoned with | - | @21:29990 | `textBuffer)       return;     const formatter = getActiveFormatter(sco` |
| 38662 | 41,288 | 1,321,216 | string | not-analyzed | - | - | spanClass@21:27832 | `node.kind}`; } function visitTokenTree(root, classPrefix, text, open, ` |
| 17884 | 39,523 | 1,897,104 | object | returned | returned | - | intersect@10:634839 | `Math.max(0, bottom - y) }; } function renderCached(context, component,` |
| 35014 | 37,624 | 1,203,968 | object | not-analyzed | - | - | Response@20:875 | `mode.data === undefined)         mode.data = {};       this.data = mod` |
| 35067 | 37,624 | 1,203,968 | object | stored | part of an object or an array that is made | - | startNewMode@20:28361 | `top } });         return top;       }       function endOfMode(mode, m` |
| 35068 | 37,624 | 1,203,968 | object | calls-only | passed to one of the language's own functions | - | startNewMode@20:28361 | `top } });         return top;       }       function endOfMode(mode, m` |
| 35076 | 37,624 | 601,984 | array | other | one of several things a variable may hold (phi);in a variable that a handler reads;iterated or spread | - | doBeginMatch@20:29489 | `newMode["on:begin"]];         for (const cb of beforeCallbacks) {     ` |
| 17705 | 35,930 | 1,724,640 | environment | other | passed to what was read from a property;scope of a closure or environment that escapes;used by something not reckoned with | loop | layoutComponent@10:636663 | `Math.max(1, Math.floor(width));   const node = getLayoutNode(component` |
| 17706 | 35,930 | 1,724,640 | environment | other | STAYS: lent to what gives it back;passed to what was read from a property;scope of a closure or environment that escapes;used by something not reckoned with | loop | layoutComponent@10:636663 | `Math.max(1, Math.floor(width));   const node = getLayoutNode(component` |
| 53949 | 35,225 | 1,690,800 | environment | other | one of several things a variable may hold (phi);passed to what was read from a property;scope of a closure or environment that escapes;used by something not reckoned with | loop | inlineTokens@31:37709 | `e; ) {       if (e.length < i)         i = e.length;       else {     ` |
| 53951 | 35,211 | 1,126,752 | object | calls-only | passed to something else | loop | @31:38937 | `a.call({ lexer: this }, e, t)) ? (e = e.substring(o.raw.length), t.pus` |
| 53455 | 34,909 | 558,544 | array | calls-only | passed to what was read from a property;passed in a call that takes a list, or constructs | - | @31:52536 | `u.apply(r, p);             return c === false && (c = a.apply(r, p)), ` |
| 16605 | 33,080 | 529,280 | array | returned | returned | - | wrapSingleLine@10:157600 | `line];   if (width > 0 && Number.isInteger(width) && isPrintableAscii(` |
| 19850 | 31,554 | 1,514,592 | environment | other | STAYS: lent to what gives it back;one of several things a variable may hold (phi);passed to a known function that lets it out;scope of a closure whose code may let its scope out;used by something not reckoned with | loop | renderInlineTokens@10:559616 | `styleContext ?? this.getDefaultInlineStyleContext();     const { apply` |
| 19854 | 31,554 | 1,009,728 | closure | stays | - | loop | renderInlineTokens@10:559616 | `applyText, stylePrefix } = resolvedStyleContext;     const applyTextWi` |

