# Browser tests

These tests open the real app in headless Chrome with software rendering. They need no internet: libraries come from npm, map and data hosts get solid-colour stand-ins, and the elevation data is synthetic.

    npm install --prefix tests/browser
    npm install --prefix tests/browser --no-save playwright && npx --prefix tests/browser playwright install chromium
    node tests/browser/smoke.mjs
    node tests/browser/measure.mjs

- `--root <folder>` tests another checkout, for example `main`, with the same scripts.
- `SW_LIBS` points to an existing `node_modules` folder with the libraries.
- `SW_SECTION=1` runs the checks of one section of `REVIEW.md`, and `SW_SHARD=1/4` a quarter of all checks.
- `SW_ONLY` runs only the checks whose name contains that text.
- `SW_SHOTS` saves one screenshot per check into that folder.

`measure.mjs` prints medians of five runs. Times come from software rendering, so only compare two checkouts measured in the same session. They say nothing about frame rate on a real graphics card.

`speed.mjs` compares this checkout with older ones in turns on the same machine: `node tests/browser/speed.mjs "last push=../before"`. GitHub runs it after each push to `main` (`.github/workflows/tests.yml`) and fails when an action got more than 40% and 250 ms slower, twice in a row.
