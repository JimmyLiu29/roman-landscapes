# Local build and verification

From the repository root, create a Python environment and install the pinned dependencies as shown in the README. Use `bin/acquire` (default `--scope all`) to verify the full inventory. Direct sources can be restored from their pinned URLs. Supply locked snapshots at the paths and SHA-256 digests in the source manifest. Two companion assets are tracked in the repository. Use `bin/acquire --scope foundation` for the direct foundation subset.

The v0.3.6 catalog contains 75,223 records from 16 active sources, including 23,385 economic evidence records and 324 historical events. Of 1,208 people, 414 have activity or event locations and 944 have biographical locations. The groups overlap by 150 people, leaving 794 with biographical locations only. The historical links reach 383 town nodes. The complete offline package occupies 57,191,868 bytes (54.5 MiB / 57.19 MB).

## Reproduce the site

The reference build for v0.3.6 runs in a clean Linux x86_64 cloud environment with Python 3.12 or later. The recorded build used Python 3.12.14. Use the pinned packages, all 23 locked raw files and both tracked companion files. Platform-specific geospatial libraries can affect the exact bytes.

1. Run `bin/build` and `bin/verify`. The schema 2 data package for this build is `atlas-0ada2d2a3a57bcc6`. The manifest binds each path to a size and SHA-256 digest. A change to the packaged bytes requires a new ID.
2. Edit the Markdown sources in `docs/`. Each chapter in `stories.md` must end with a unique map link to one of the 324 events. Changing the selected events or `data/historical-event-overviews.json` changes the data package. Run `python3 scripts/render_docs.py` against the current build, then rebuild and use `python3 scripts/render_docs.py --check`. After a data change, generate the new pack first with `bin/preprocess --out .cache/candidate` in a fresh directory and use `python3 scripts/render_docs.py --dist .cache/candidate` before building the site.
3. Run `.venv/bin/python -B -m unittest discover -s tests` and `python3 tests/rebuild.py`. The latter runs two complete builds and verifications. Compare all 469 paths and SHA-256 digests, including the release manifest, 35 application files and 433 package files. The report and both inventories go to `ATLAS_EVIDENCE` or `.cache/browser-evidence`. The optional `--reference DIRECTORY` check requires an identical data package.
4. Run `bin/serve` to open the atlas on loopback. Use `bin/serve 4174 --host 127.0.0.1` to change the local port or address.

For a shell-only build, start with a copy of the previous site in `dist/`. Set `ATLAS_SHELL_FROM` to the absolute path of the separate, unchanged original and run `python3 tests/rebuild.py --reference "$ATLAS_SHELL_FROM"`. This verifies the existing package before refreshing the application files and compares all 434 frozen files with the original.

## Illustrations and styles

Each date line in `docs/stories.md` is followed by one Markdown image. Its description becomes the alternative text and its title becomes the caption. Keep the numbered WebP files in `web/images/stories/` at 810 × 540 pixels, list them in `data/shell-manifest.json` and keep the set under 1,100,000 bytes.

Run `python3 scripts/render_docs.py` after editing `web/style.css`. All four HTML pages use a query derived from the stylesheet digest. The worker saves that exact URL. Older workers may discard the query, so the renderer also includes the shared and reading rules in the story page. Keep the `Atlas layout` and `Reading styles` comment markers in the stylesheet.

## Browser and upgrade tests

Use Playwright with Chromium 130 or later on Linux, or Chromium 151 on macOS. Set `PLAYWRIGHT_MODULE` and `CHROMIUM_PATH` for a local installation. Run `node tests/browser.mjs --fixture` for the miniature site and `node tests/browser.mjs` for the complete build. The full test reuses the two verified build inventories in the evidence directory or builds them if absent. On Linux without a display, add `--headless-pwa` to the full run to test standalone installation and cold offline launch with a compatible Chromium build (tested with Chromium 156).

Set `ATLAS_PREVIOUS_SITE` to the previous site with `release.json` and `packs/atlas-0ada2d2a3a57bcc6/`. The test saves the atlas, updates the worker on the same origin and checks that the saved directory stays active with zero package requests. It checks all 75,223 records again with the server stopped. Earlier sites with `atlas-1a297d9d50aeb852` also exercise **Update saved maps**.

Set `ATLAS_PRE_STORIES_SITE` to the v0.3.4 site to check the first visit to the illustrated page. The test installs that worker, switches the origin to the current files and checks the first frame at desktop and phone widths while the old worker still supplies the stylesheet.

The retained v0.2.2 site can also exercise a data and shell update. A separate test exercises a package without the road hierarchy field. For older retained sites, `ATLAS_LEGACY`, `ATLAS_PREVIOUS` and `ATLAS_PREVIOUS_PATCH` select v0.1, v0.2 and v0.2.1 respectively.

## Use and recover a saved atlas

Select **Enable offline use** while connected. Wait for confirmation that the complete package and application are available. **Verify saved maps** rechecks every saved data file and the application cache, including the guide, methods and stories. Missing application files can be restored online. The browser also checks each saved file before its first use in a session. If a file is damaged, reconnect and select **Repair offline maps**. **Remove saved maps** frees the package space. Browser storage pressure can also evict data.

**Reload updated atlas** activates a waiting application update. **Update saved maps** downloads a compatible data package into a separate directory. The atlas checks digests, source metadata, map files and catalog references before switching directories. Cancelling a transfer or failing a check leaves the previous package in place.

For a saved schema 1 package from v0.1, reload the updated atlas or close all its tabs and installed windows to activate the new service worker. Reconnect and select **Enable offline use**. The prompt shows the current offline atlas package ID and size. The earlier package remains in storage until replacement succeeds or you remove it.
