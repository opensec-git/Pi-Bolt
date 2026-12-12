"""Prepends a begin mark and appends an end mark to every JS/TS input of the bundle (from a bun metafile), in a probe tree."""
import json, os, re, sys
meta, base, root = sys.argv[1], sys.argv[2], os.path.realpath(sys.argv[3])
ins = json.load(open(meta))["inputs"]
INIT = ('(globalThis.__pmk??=(()=>{try{const m={exports:{}};process.dlopen(m,process.env.PM_ADDON);return m.exports.mark}'
        'catch{return()=>{}}})())')
# a leading hashbang, comments and a "use strict" directive stay first
LEAD = re.compile(r'\A(#![^\n]*\n)?((?:\s|//[^\n]*\n|/\*.*?\*/)*)((["\'])use strict\4;?)?', re.S)
done = skipped = 0
for rel in ins:
    p = os.path.realpath(os.path.join(base, rel))
    if not p.startswith(root + "/"):
        print("outside probe tree:", rel, p); skipped += 1; continue
    if not re.search(r'\.(m|c)?(j|t)sx?$', p) or not os.path.isfile(p):
        skipped += 1; continue
    src = open(p, encoding="utf-8").read()
    if "__pmk" in src:
        i = src.find(INIT); j = src.find(";", src.find(")", i + len(INIT)))
        src = src[:i].rstrip(";") + src[j + 1:] if i >= 0 else src
        k = src.rfind("\n;globalThis.__pmk(2,")
        if k >= 0: src = src[:k]
    ident = os.path.relpath(p, root)[-110:]
    m = LEAD.match(src)
    head = src[:m.end()]
    body = src[m.end():]
    begin = f'{INIT}(1,{json.dumps(ident)});'
    end = f'\n;globalThis.__pmk(2,{json.dumps(ident)});\n'
    begin = ";" + begin
    os.unlink(p)  # break the APFS clone link explicitly (write a new file)
    open(p, "w", encoding="utf-8").write(head + begin + body + end)
    done += 1
print("injected", done, "skipped", skipped)
