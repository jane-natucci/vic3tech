# Save reader (Rust → WebAssembly)

When someone loads a melted Victoria 3 save on vic3tech, this is the code that reads it. It's written in Rust and
compiled to WebAssembly, and it runs inside the visitor's browser, in the same background worker the JavaScript reader
used (`vic3/save-worker.js`). Nothing is uploaded anywhere.

## What we did (2 Dec 2026)

- **Ported the reader to Rust.** The part of `vic3/save-worker.js` that streams through the save line by line and
  picks out the sections the page uses (countries, techs, states, buildings, units, ships, prices, treaties, laws) is
  now `save-reader/src/lib.rs`. It's a rule-for-rule port, quirks included, so it gives exactly the same result.
- **Kept the rest in JavaScript.** The worker still checks for binary saves, reports progress and turns the records
  into the per-country summary (`summarize`). Rust does the reading; JavaScript does the tallying.
- **Proved it's the same.** On six real melted saves (1836 starts, 90–99 MB each), the old and new readers give
  byte-for-byte identical summaries. The 12 existing save tests (`test/save_worker_test.js`) now run against the Rust
  reader and pass, and there are 3 Rust tests of its own.
- **Measured it.** About 1.5–2× faster: 0.17–0.23 s instead of 0.32–0.41 s per save (under Node). In the
  browser, a 99 MB save loads and shows in about 0.4 s. The JavaScript reader was already quick, so this is a nice
  speed-up rather than a dramatic one.
- **Checked binary saves.** Still out of reach. A binary save stores its field names as numbers, and the table that
  turns them back into names isn't public: the open-source save libraries (the `jomini` family behind pdx.tools)
  [say they can't share it](https://docs.rs/crate/hoi4save/0.3.3/source/README.md) under the game's terms, and it
  changes between patches. So players still melt saves on pdx.tools first, and the page still says so.

## What you need to build it

Only to change the reader: the site itself, its tests and its deploys use the built files in `vic3/` and need none
of this. On a Mac with Homebrew:

```bash
brew install rustup wasm-pack
```

```bash
rustup default stable
```

```bash
rustup target add wasm32-unknown-unknown
```

Homebrew's rustup isn't put on the `PATH` by itself; add this to your shell's startup file (e.g. `~/.zshrc`):

```bash
export PATH="/opt/homebrew/opt/rustup/bin:$HOME/.cargo/bin:$PATH"
```

That's Rust (stable; built with 1.100.1), its WebAssembly target (`wasm32-unknown-unknown`), and wasm-pack (0.15.1),
which builds Rust into WebAssembly plus the JavaScript that loads it. On its first build wasm-pack downloads two
helpers of its own, wasm-bindgen and wasm-opt. To keep Rust up to date: `rustup update`.

## How to use it

**After changing anything in `save-reader/src/`**, rebuild:

```bash
bin/build-save-reader
```

This runs the Rust tests, compiles the module, and copies the two files the page uses into `vic3/`:
`save_reader.js` (8 KB, the code that loads the module) and `save_reader_bg.wasm` (158 KB, the reader itself). The
first build takes a minute; later ones take about 10 seconds. Then run the usual tests:

```bash
bin/test
```

**Both built files are committed.** That way CI (`./deploy.sh --code-only`) and a deploy from a machine without Rust
need nothing extra, and they deploy like `save-worker.js` always has. `deploy.sh` sends the `.wasm` as
`application/wasm`, which browsers want before they'll compile it while it downloads.

**Rust's own tests only** (quick, while working on `lib.rs`):

```bash
cd save-reader && cargo test
```

**To see `lib.rs` in Chrome's DevTools** (breakpoints on Rust lines, Rust variables in the Scope panel), build a debug
version:

```bash
bin/build-save-reader --debug
```

It goes to `save-reader/debug/` (about 5 MB), and the save worker uses it instead of the normal one on `localhost`
only. Chrome also needs Google's "C/C++ DevTools Support (DWARF)" extension, with "Allow access to file URLs" on in
its settings: the debug build points at the source files on your machine, and the extension opens them from there.
Then, on the local site with DevTools open, `lib.rs` (and the dependencies' sources) appear under `save-worker.js`
in Sources while a save is being read. The page closes the reader right after; to keep one open, run this in the
Console:

```js
w = new Worker("/vic3/save-worker.js"); w.postMessage(new Blob(["SAV\ndate=1836.1.1\n"]))
```

The debug build is git-ignored and never deployed: it's large, and it holds your machine's file paths. Running
`bin/build-save-reader` without `--debug` deletes it, and the local site is back on the normal reader.

**To compare against the old JavaScript reader** (after a game patch, or after changing the reader), take the last
JavaScript worker out of git and run both on real saves:

```bash
git show f07a14e:vic3/save-worker.js > /tmp/js-save-worker.js
```

```bash
node save-reader/compare.mjs /tmp/js-save-worker.js path/to/*_melted.v3
```

Each line says whether the two summaries are identical, and how long each reader took.

## How it fits together

```
the visitor picks a save
  → js/save/load.js starts vic3/save-worker.js (a Web Worker)
      → checks the start of the file: binary? then "melt it on pdx.tools first"
      → loads save_reader.js + save_reader_bg.wasm (with the page's ?v= version)
      → streams the file in pieces into Reader.feed()          ← Rust
      → Reader.finish() hands back the records as JSON         ← Rust
      → summarize() turns them into the per-country summary
  → the page shows the save
```

The Rust side is one file, `src/lib.rs`: `Reader` with `feed` and `finish` is all the worker sees. The comments in it
explain the save format it relies on (one tab per nesting level).

## Files

| File | What it is |
|---|---|
| `save-reader/src/lib.rs` | The reader, with its tests at the bottom |
| `save-reader/Cargo.toml`, `Cargo.lock` | The crate and its two dependencies (`wasm-bindgen`, `serde_json`), at fixed versions |
| `save-reader/compare.mjs` | Old reader vs new on real saves |
| `bin/build-save-reader` | Test, build, copy into `vic3/` |
| `vic3/save_reader.js`, `vic3/save_reader_bg.wasm` | The built reader (committed) |
| `vic3/save-worker.js` | The worker: binary check, progress, `summarize` |
| `save-reader/target/`, `save-reader/pkg/` | Build output, git-ignored |
