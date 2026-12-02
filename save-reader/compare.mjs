// Two save readers on real melted saves: the same summary? how fast? The first is an older save-worker.js (e.g.
// the last JavaScript one, from git), the second is this one with the Rust reader. See README.md.
//   node save-reader/compare.mjs <older save-worker.js> <save.v3>...
import { readFileSync, statSync, createReadStream, openSync, readSync, closeSync } from "node:fs";
import { Readable } from "node:stream";
import vm from "node:vm";
const repo = new URL("..", import.meta.url).pathname, older = new URL(process.argv[2], `file://${process.cwd()}/`).href;
globalThis.self = {};
await import(older); const oldRead = self.onmessage;
vm.runInThisContext(readFileSync(repo + "/vic3/save_reader.js", "utf8"));
wasm_bindgen.initSync({ module: readFileSync(repo + "/vic3/save_reader_bg.wasm") });
await import(repo + "/vic3/save-worker.js"); const newRead = self.onmessage;

const fileOf = path => ({
  size: statSync(path).size,
  slice: (a, b) => ({ arrayBuffer: async () => { const buf = Buffer.alloc(b - a), fd = openSync(path); readSync(fd, buf, 0, b - a, a); closeSync(fd); return buf; } }),
  stream: () => Readable.toWeb(createReadStream(path, { highWaterMark: 1 << 20 })),
});
const run = (handler, file) => new Promise((resolve, reject) => {
  self.postMessage = m => { if (m.type === "done") resolve(m.summary); if (m.type === "error") reject(new Error(m.message)); };
  handler({ data: file });
});
for (const path of process.argv.slice(3)) {
  const f = fileOf(path);
  let t = performance.now(); const a = await run(oldRead, f); const tOld = performance.now() - t;
  t = performance.now(); const b = await run(newRead, f); const tNew = performance.now() - t;
  const same = JSON.stringify(a) === JSON.stringify(b);
  console.log(`${path.split("/").pop()}  ${(f.size / 1e6).toFixed(0)} MB  same: ${same}  JS ${(tOld / 1000).toFixed(2)} s  Rust ${(tNew / 1000).toFixed(2)} s  (${(tOld / tNew).toFixed(1)}x)  countries ${b.countries.length}, treaties ${b.treaties.length}, prices ${b.prices.length}`);
  if (!same) { const ja = JSON.stringify(a), jb = JSON.stringify(b); let i = 0; while (ja[i] === jb[i]) i++; console.log(" first difference:", ja.slice(i - 80, i + 80), "\n vs", jb.slice(i - 80, i + 80)); }
}
