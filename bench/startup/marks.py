import sys
M = 'globalThis.__pmk?.(3, '
edits = [
 ("ai/src/api/openai-completions.ts", "\t\t\tlet params = buildParams(", "\t\t\tglobalThis.__pmk?.(3, \"req.build\");\n\t\t\tlet params = buildParams("),
 ("ai/src/api/openai-completions.ts", "\t\t\tcacheRequestBody(client, params.messages", "\t\t\tglobalThis.__pmk?.(3, \"req.built\");\n\t\t\tcacheRequestBody(client, params.messages"),
 ("ai/src/api/openai-completions.ts", "\t\t\tconst { data: openaiStream, response } = await retryProviderRequest(", "\t\t\tglobalThis.__pmk?.(3, \"req.send\");\n\t\t\tconst { data: openaiStream, response } = await retryProviderRequest("),
 ("ai/src/api/openai-completions.ts", "\t\t\tfor await (const chunk of iterateOpenAIStream(openaiStream, response, client)) {\n", "\t\t\tglobalThis.__pmk?.(3, \"resp.headers\");\n\t\t\tlet __first = true;\n\t\t\tfor await (const chunk of iterateOpenAIStream(openaiStream, response, client)) {\n\t\t\t\tif (__first) { __first = false; globalThis.__pmk?.(3, \"resp.firstChunk\"); }\n"),
 ("coding-agent/dist/modes/print-mode.js", "        await rebindSession();\n        if (initialMessage) {", "        globalThis.__pmk?.(3, \"print.start\");\n        await rebindSession();\n        globalThis.__pmk?.(3, \"print.bound\");\n        if (initialMessage) {"),
 ("coding-agent/dist/modes/print-mode.js", "        if (mode === \"text\") {\n            const state", "        globalThis.__pmk?.(3, \"print.answered\");\n        if (mode === \"text\") {\n            const state"),
 ("coding-agent/dist/modes/print-mode.js", "        await flushRawStdout();", "        globalThis.__pmk?.(3, \"print.disposed\");\n        await flushRawStdout();"),
 ("coding-agent/dist/core/extensions/loader.js", "    const createJitiImpl = await getCreateJiti();\n", "    globalThis.__pmk?.(3, \"ext.start \" + extensionPath.slice(-40));\n    const createJitiImpl = await getCreateJiti();\n    globalThis.__pmk?.(3, \"ext.jitiLoaded\");\n"),
 ("coding-agent/dist/core/extensions/loader.js", "    const jiti = createJitiImpl(import.meta.url, {", "    globalThis.__pmk?.(3, \"ext.virtualModules\");\n    const jiti = createJitiImpl(import.meta.url, {"),
 ("coding-agent/dist/core/extensions/loader.js", "    const module = await jiti.import(canonicalizePath(extensionPath), { default: true });\n", "    globalThis.__pmk?.(3, \"ext.jitiCreated\");\n    const module = await jiti.import(canonicalizePath(extensionPath), { default: true });\n    globalThis.__pmk?.(3, \"ext.imported\");\n"),
 ("coding-agent/dist/core/extensions/loader.js", "        await factory(load.api);\n        load.commit();\n", "        globalThis.__pmk?.(3, \"ext.factory \" + extensionPath.slice(-30));\n        await factory(load.api);\n        load.commit();\n        globalThis.__pmk?.(3, \"ext.factoryDone\");\n"),
]
for f, a, b in edits:
    s = open(f).read()
    if b in s: continue
    assert s.count(a) == 1, (f, a, s.count(a))
    s = s.replace(a, b); open(f, "w").write(s)
print("ok")
