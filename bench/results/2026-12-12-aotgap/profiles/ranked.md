| Workload | JS samples AOT ms | JIT ms | main thread CPU, no sampling: AOT ms | JIT ms | scale AOT | scale JIT |
|---|---:|---:|---:|---:|---:|---:|
| answer60k | 893 | 630 | - | - | 1.00 | 1.00 |
| resumequit | 630 | 463 | - | - | 1.00 | 1.00 |
| session101 | 952 | 869 | - | - | 1.00 | 1.00 |
| grep | 235 | 188 | - | - | 1.00 | 1.00 |
| restored | 221 | 190 | - | - | 1.00 | 1.00 |
| bigtree | 44 | 61 | - | - | 1.00 | 1.00 |
| codemode | 30 | 44 | - | - | 1.00 | 1.00 |
| editor | 86 | 77 | - | - | 1.00 | 1.00 |

| # | function (name @line:column of its bundle chunk) | AOT ms | JIT ms | extra ms | workloads (extra ms) | where the AOT build was | JIT tiers |
|---:|---|---:|---:|---:|---|---|---|
| 1 | `convertResolvedMessages` @947:33 | 67.3 | 29.3 | 38.0 | session101 26, restored 12 | code 16%, stub HelperNewActivation 12%, stub GetById 10%, c++ JSC::MarkedBlock::Handle::sweep 9% | DFG 61%, FTL 31% |
| 2 | `wrapped` @246:31 | 32.2 | 0.0 | 32.2 | grep 30, bigtree 1, session101 1 | regexp/jit code 31%, c++ VNtNtBM_18NodeFSFunctionEnum4StatUEE8scheduleBQ_ 26%, c++ Bun::toStringRef 14%, c++ ode::types::PathLikeExt>::from_js_with_allocator 4% |  |
| 3 | `scanPrintableAscii` @4350:28 | 31.0 | 9.0 | 22.0 | resumequit 17, answer60k 4, session101 1 | code 81%, stub PutByVal 6%, stub WriteBarrier 3%, stub LShift 3% | FTL 100% |
| 4 | `searchLines` @29976:21 | 23.0 | 1.0 | 22.0 | grep 22 | stub GetLength 55%, stub Call 10%, stub StrictEqual 9%, stub GreaterEq 6% | Baseline 67%, DFG 33% |
| 5 | `renderBlock` @15397:14 | 41.0 | 22.0 | 19.0 | resumequit 11, answer60k 7, session101 1 | code 17%, stub GetById 15%, c++ JSC::globalFuncCopyDataProperties 10%, c++ JSC::MarkedBlock::Handle::sweep 10% | Baseline 68%, DFG 32% |
| 6 | `doRender` @20226:11 | 34.0 | 15.0 | 19.0 | answer60k 22 | code 53%, stub Call 9%, stub LessEq 3%, stub StrictEqual 3% | Baseline 73%, DFG 27% |
| 7 | `layoutComponent` @18222:25 | 27.0 | 9.0 | 18.0 | answer60k 18, editor 2 | stub GetById 26%, code 22%, stub OperationValueWithGlobalObject 7%, stub Prologue 7% | Baseline 56%, DFG 44% |
| 8 | `fg` @2304:5 | 19.0 | 2.0 | 17.0 | resumequit 10, answer60k 4, session101 3 | stub CallIntrinsic 26%, stub HelperMakeRope3 11%, stub GetById 11%, regexp/jit code 11% | DFG 50%, Baseline 50% |
| 9 | `wrapScannedLine` @4408:25 | 41.0 | 24.0 | 17.0 | resumequit 17 | code 32%, c++ SC::JSRopeString::resolveToBuffer<unsigned char> 12%, stub HelperStringSlice 12%, stub HelperAddStrings 7% | FTL 75%, DFG 21% |
| 10 | `run` @30069:19 | 34.3 | 17.7 | 16.7 | grep 17 | c++ rr::Interpreter<unsigned char>::matchDisjunction 29%, c++ C::Yarr::Interpreter<char16_t>::matchDisjunction 24%, c++ lementation::convert_utf8_to_utf16le_with_errors 11%, regexp/jit code 10% | Baseline 51%, DFG 45% |
| 11 | `renderCached` @18182:22 | 21.0 | 5.0 | 16.0 | answer60k 15, editor 2 | stub PutById 24%, code 14%, c++ JSC::mapProtoFuncSet 14%, stub GetLength 10% | DFG 80%, Baseline 20% |
| 12 | `renderChildForContainer` @8355:33 | 20.0 | 4.0 | 16.0 | resumequit 11, answer60k 7 | stub Call 25%, stub GetById 25%, stub StrictEqual 15%, stub ToBoolean 15% | FTL 50%, DFG 50% |
| 13 | `(anonymous)` @10702:47 | 16.0 | 0.0 | 16.0 | session101 13, answer60k 3 | stub GetById 50%, stub PutById 19%, stub IsStringEqualTo 12%, stub Call 12% |  |
| 14 | `render` @3236:9 | 16.0 | 1.0 | 15.0 | answer60k 12, session101 3 | stub GetByVal 44%, stub GetById 25%, stub Call 12%, stub ToBoolean 6% | DFG 100% |
| 15 | `renderFrame` @8816:14 | 14.0 | 0.0 | 14.0 | answer60k 13, session101 1 | stub GetById 43%, stub ToBoolean 14%, stub StrictEqual 7%, stub Call 7% |  |
| 16 | `(anonymous)` @253:16 | 32.0 | 19.0 | 13.0 | session101 9, restored 2, answer60k 1 | code 28%, stub GetById 10%, stub Call 9%, stub ToBoolean 9% | DFG 63%, Baseline 32% |
| 17 | `truncateHeadView` @22552:26 | 17.0 | 4.0 | 13.0 | session101 13 | code 29%, c++ operationStringIndexOfWithIndex 29%, c++ WTF::StringView::find 12%, c++ <unsigned char, unsigned char>::singleCharSearch 12% | FTL 75%, DFG 25% |
| 18 | `flattenLines` @4301:22 | 14.0 | 2.0 | 12.0 | answer60k 7, resumequit 3, session101 2 | c++ JSC::JSRopeString::resolveRope 29%, c++ JSC::jsToNumber 14%, c++ mi_page_free_list_extend 14%, code 7% | DFG 100% |
| 19 | `inlineTokens` @727:15 | 35.0 | 23.0 | 12.0 | resumequit 9, session101 2, answer60k 1 | code 26%, regexp/jit code 17%, stub GetById 17%, c++ JSC::replaceUsingRegExpSearch 9% | Baseline 52%, DFG 48% |
| 20 | `renderLive` @15699:13 | 19.0 | 7.0 | 12.0 | resumequit 6, answer60k 5, session101 1 | code 26%, stub GetById 26%, stub HelperSetArrayLength 11%, stub OperationValueWithGlobalObject 11% | DFG 57%, Baseline 43% |
| 21 | `renderLiveChildren` @8508:21 | 41.0 | 29.0 | 12.0 | answer60k 14 | code 51%, regexp/jit code 10%, stub FrontEndCompareStrictEq 5%, c++ JSC::JSArray::tryCreateUninitializedRestricted 5% | Baseline 52%, DFG 48% |
| 22 | `asciiVisibleWidth` @3868:27 | 40.0 | 28.0 | 12.0 | answer60k 6, resumequit 4, session101 2 | code 25%, c++ JSC::JSRopeString::resolveRope 12%, regexp/jit code 10%, c++ SC::JSRopeString::resolveToBuffer<unsigned char> 8% | FTL 71%, DFG 21% |
| 23 | `_highlight` @880:24 | 18.0 | 7.0 | 11.0 | resumequit 7, answer60k 4 | stub PutById 39%, stub Prologue 11%, stub GetById 11%, stub OperationVoidWithGlobalObject 11% | Baseline 86%, DFG 14% |
| 24 | `decodeSseText` @70:45 | 17.0 | 6.2 | 10.8 | session101 9, answer60k 2 | code 47%, c++ WTF::StringView::find 12%, c++ JSC::MarkedBlock::Handle::sweep 6%, c++ SC::MarkedBlock::Handle::specializedSweep<true,  6% | FTL 48%, DFG 32% |
| 25 | `iterateOpenAISseMessages` @20875:56 | 30.0 | 19.5 | 10.5 | session101 10, answer60k 2 | code 13%, c++ eadableStreamDefaultReaderPrototypeFunction_read 7%, c++ operationAOTGetById 7%, c++ lake::implementation::validate_ascii_with_errors 3% | DFG 56%, Baseline 32% |
| 26 | `estimateContextTokens` @309:31 | 10.0 | 0.0 | 10.0 | restored 8, session101 2 | stub GetById 80%, stub Call 10%, stub IsStringEqualTo 10% |  |
| 27 | `handleEvent` @10713:14 | 17.0 | 8.0 | 9.0 | session101 5, answer60k 4 | code 35%, stub Call 24%, stub GetById 12%, regexp/jit code 6% | DFG 62%, Baseline 38% |
| 28 | `exec` @539:11 | 11.0 | 2.0 | 9.0 | answer60k 5, resumequit 4 | stub GetById 27%, code 18%, stub GetByVal 18%, stub Call 9% | Baseline 50%, FTL 50% |
| 29 | `emStrong` @77:13 | 14.0 | 5.0 | 9.0 | resumequit 5, answer60k 4 | c++ operationRegExpExecString 21%, regexp/jit code 21%, code 14%, c++ JSC::JSLexicalEnvironment::visitChildren 7% | DFG 80%, FTL 20% |
| 30 | `blockTokens` @609:14 | 22.0 | 13.0 | 9.0 | resumequit 7, answer60k 2 | code 59%, stub GetById 9%, stub FrontEndNewFunction 5%, llint 5% | Baseline 62%, DFG 31% |
| 31 | `(anonymous)` @31981:22 | 13.0 | 4.0 | 9.0 | session101 9 | regexp/jit code 31%, stub StrictEqual 15%, c++ lementation::convert_utf8_to_utf16le_with_errors 15%, c++ JSC::Heap::reconcileWeakReferencesAtGCEnd 8% | Baseline 100% |
| 32 | `buildParams` @667:21 | 11.0 | 2.0 | 9.0 | session101 7, restored 2 | stub IsStringEqualTo 27%, code 18%, stub OperationValueWithGlobalObject 18%, stub GetById 9% | Baseline 50%, LLInt 50% |
| 33 | `handleProviderStreamEvent` @35887:37 | 10.0 | 1.3 | 8.7 | answer60k 4, session101 4, restored 1 | stub GetById 40%, stub ToBoolean 30%, stub IteratorNext 10%, code 10% | DFG 75%, LLInt 25% |
| 34 | `processBuffer` @936:29 | 8.0 | 0.0 | 8.0 | answer60k 6, resumequit 2 | stub GetById 62%, stub Call 12%, stub IteratorNext 12%, stub IteratorCloseCheck 12% |  |
| 35 | `wrapSingleLine` @4520:24 | 15.0 | 7.0 | 8.0 | resumequit 11 | stub Add 40%, code 13%, stub Less 13%, c++ JSC::RegExpObject::testInline 7% | Baseline 57%, DFG 43% |
| 36 | `lexInlineTokens` @14750:20 | 9.0 | 1.0 | 8.0 | answer60k 5, resumequit 2, session101 1 | stub GetById 56%, stub WriteBarrier 22%, stub GetLength 11%, stub PutById 11% | DFG 100% |
| 37 | `buildContent` @2359:15 | 12.0 | 4.0 | 8.0 | answer60k 7, resumequit 1 | stub GetById 33%, stub IsStringEqualTo 25%, c++ mi_page_free_list_extend 8%, stub OperationValueWithGlobalObject 8% | Baseline 100% |
| 38 | `startNewMode` @944:28 | 13.0 | 5.0 | 8.0 | answer60k 4, resumequit 4 | c++ JSC::objectConstructorCreate 31%, c++ JSC::defineProperties 23%, stub VirtualCall 8%, stub FrontEndNewObjectLiteral 8% | DFG 40%, FTL 40% |
| 39 | `unit` @147:7 | 42.0 | 34.0 | 8.0 | restored 12 | stub GetLength 29%, code 24%, stub GetById 17%, stub GetByVal 10% | FTL 91%, DFG 9% |
| 40 | `moveCursor` @12036:13 | 8.0 | 0.0 | 8.0 | editor 8 | stub PutById 38%, stub ToBoolean 25%, stub StrictEqual 25%, stub Less 12% |  |
| 41 | `(module)` @1:1 | 30.1 | 22.3 | 7.8 | session101 4, codemode 3, bigtree 2 | c++ JSC::Structure::Structure 9%, c++ Bun::setProcessTitle 8%, c++ operationAOTNewObjectLiteral 7%, c++ operationAOTDefineDataProperty 7% | LLInt 100% |
| 42 | `iterateHeaders` @2387:35 | 10.0 | 2.3 | 7.7 | session101 7, restored 1 | c++ JSC::JSObject::hasProperty 10%, c++ JSC::CommonSlowPaths::opInByVal 10%, c++ JSC::objectConstructorEntries 10%, stub IteratorNext 10% | DFG 86%, Baseline 14% |
| 43 | `processTicksAndRejections` @7:39 | 10.0 | 2.7 | 7.3 | answer60k 6 | llint 40%, c++ WTF::LockAlgorithm<unsigned char,  20%, stub Sub 10%, stub Call 10% | LLInt 81%, Baseline 19% |
| 44 | `writeFast` @387:19 | 82.0 | 75.0 | 7.0 | answer60k 3, resumequit 3, session101 2 | c++ bun_io::pipe_writer::PosixPipeWriter>::try_write 88%, regexp/jit code 4%, c++ oid JSC::JSRopeString::resolveToBuffer<char16_t> 4%, c++ mi_page_free_list_extend 1% | LLInt 57%, Baseline 23% |
| 45 | `ansiCodeLength` @3902:24 | 10.0 | 3.0 | 7.0 | answer60k 7, resumequit 2 | code 100% | DFG 67%, FTL 33% |
