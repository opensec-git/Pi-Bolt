// new vm.Script(source, { cachedData }) with data from createCachedData(): accepted and run, with the JIT on and with it off (as
// Pi-Bolt runs: it ended the process with a segmentation fault, the bytecode being handed to a JIT that is not there). Data that
// does not fit the source is rejected and the source compiled as usual.
import vm from "node:vm";

const source = `(() => {
  function f(a) { return a * 2 + 1; }
  let total = 0;
  for (let i = 0; i < 100; i++) total += f(i);
  return [total, typeof f, (() => "arrow")()].join(",");
})()`;
const first = new vm.Script(source, { filename: "/cached-data.js" });
const data = first.createCachedData();
const accepted = new vm.Script(source, { filename: "/cached-data.js", cachedData: data });
const other = new vm.Script(`${source}\n"other";`, { filename: "/cached-data.js", cachedData: data });
const broken = new vm.Script(source, { filename: "/cached-data.js", cachedData: Buffer.from(data).fill(7, 16) });
console.log(
  `size=${data.length > 0 ? "ok" : "empty"}`,
  `accepted=${!accepted.cachedDataRejected} ${accepted.runInThisContext()}`,
  `other=${other.cachedDataRejected} ${other.runInThisContext()}`,
  `broken=${broken.cachedDataRejected} ${broken.runInThisContext()}`,
);
