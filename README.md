# Vic3 Tech Tree

**https://vic3tech.jane.berlin** — compare every Victoria 3 country at the 1836 start: the full tech tree with prerequisite arrows, starting armies and navies, every unit, ship and mobilization option by era, and each country's buildings and resources.

Everything is read straight from the game's own files, not transcribed by hand.

## How it works

- `index.html` — the page's layout. Plain HTML/CSS/JS, no build step or framework.
- `js/` — the page's code as JavaScript modules, the way Rails apps write theirs today: `application.js` is the entry point and imports the rest; `views/` has one file per tab, `save/` the save loading, sharing and recent saves. Browsers load the files directly.
- `css/` — the styles, one file per tab, loaded in order by `index.html`.
- `extract.rb` — reads a local Victoria 3 install and writes `vic3/data.json`, `vic3/economy.json` and the images the page uses. Plain Ruby; needs [ImageMagick](https://imagemagick.org) (`magick`) for the images.
- `deploy.sh` — uploads the page and the generated files to S3, served through CloudFront. See [Deploying](#deploying).

The generated files come from Paradox's game data, so they're **not in this repo**. Run the extractor against your own install to get them.

## Loading a save (prototype, `save-loading` branch)

Drop a *melted* save onto the page (or use "Load a melted save…") and every tab shows that campaign instead of 1836. Vic3 saves are binary by default; melt them first on [pdx.tools](https://pdx.tools) (open the save, then "Melt"). `vic3/save-worker.js` reads the file in your browser, so nothing is uploaded. The reading itself is Rust compiled to WebAssembly (`save-reader/`, about twice as fast as the JavaScript it replaced): see [save-reader/README.md](save-reader/README.md) for what it needs installed, how to rebuild it (`bin/build-save-reader`), and why binary saves still need melting.

Every save you load, from a file or a shared link, is kept in the browser's IndexedDB as its gzipped summary (60–150 KB each, newest 20). Click the date in the header to reopen one instantly, or go back to 1836.

## Running it locally

```bash
ruby extract.rb                                   # default Steam path on macOS
ruby extract.rb "/path/to/Victoria 3/game"        # or point it at your install
bundle install && bundle exec bin/serve                      # then open http://localhost:8000
```

`bin/serve` tells the browser not to keep any file, so after an edit a plain reload shows it. Re-run `extract.rb` after a game patch. The page shows which game version its data came from in the footer.

## Tests

```bash
bin/test                            # all of them
bin/test test/views/tech_test.js    # one file
```

The tests in `test/` use Node's built-in test runner (Node 18 or newer); there's nothing to install. They run the real code from `js/` and `vic3/save-worker.js` against small made-up data in `test/fixtures/` (the game's own files aren't in this repo), on a stand-in page set up by `test/test_helper.js`, much like `test_helper.rb` in a Rails app. `save_worker_test.js` reads a small save written by hand in the game's format. GitHub Actions runs them before every deploy, and a failure stops it.

## Deploying

Two kinds of deploy, because the game data can only be generated where Victoria 3 is installed:

- **Code** (`index.html`, `js/`, `css/` and our own files in `vic3/`; the code goes to a new `/assets/<version>/` folder each time): deployed automatically by GitHub Actions on every push to `main` (`./deploy.sh --code-only`). It reuses the game data already on S3.
- **Game data** (after a game patch, or anything `extract.rb` produces): run locally on a machine with Victoria 3 installed:

  ```bash
  ruby extract.rb && ./deploy.sh
  ```

> [!IMPORTANT]
> **The very first deploy must be a full local one** (`ruby extract.rb && ./deploy.sh`). CI has no game data to upload, so until S3 has a `vic3/data.json`, the GitHub Action stops with an error saying so. The same applies to a fresh bucket.

Local deploys use the `personal` AWS profile by default (`AWS_PROFILE` overrides it). CI logs into AWS through GitHub's OIDC, into a role that can only write to this site's bucket (defined in the site's separate infrastructure config), so no AWS keys are stored in this repo.

## Known approximations

- States split between countries: arable land and resource caps are divided by each owner's share of the state's provinces. The game uses a slightly different internal rule, so these can be off by a few percent (whole states match exactly).
- Most starting barracks aren't in the game's building history (they come from the army setup), so military buildings are left out of the economy view.
- Flags are the ones countries fly at the 1836 start, worked out from the game's coat-of-arms recipes and the triggers that choose between them. A few recipes use effects this doesn't reproduce, so a handful of flags may differ in small details. Countries the game gives a random flag at campaign start (about a third) show a tile in their map colour instead.

## Credits

Unofficial fan project. Victoria 3 and all its data, art and text are © Paradox Interactive; this project isn't affiliated with or endorsed by Paradox. The code in this repository is MIT-licensed.

Flags are drawn from the game's own coat-of-arms recipes by `extract_flags.rb` (the game has no flag images): each country has the flag it flies at the 1836 start, chosen by running the game's triggers (`coa_rules.rb`). About a third of the countries have no recipe because the game gives them a random flag when a campaign starts; they get a tile in their map colour.
