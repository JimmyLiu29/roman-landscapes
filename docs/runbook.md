# Local build and verification

From the repository root, create a Python environment and install the pinned dependencies as shown in the README. Use `bin/acquire` (default `--scope all`) to verify the full inventory. Direct sources can be restored from their pinned URLs. Supply locked snapshots at the paths and SHA-256 digests in the source manifest. Two companion assets are tracked in the repository. Use `bin/acquire --scope foundation` for the direct foundation subset.

The v0.3.5 catalog contains 75,223 records from 16 active sources, including 23,385 economic evidence records and 324 historical events. Of 1,208 people, 414 have activity or event locations and 944 have biographical locations. The groups overlap by 150 people, leaving 794 with biographical locations only. The historical links reach 383 town nodes. The complete offline package occupies 57,191,868 bytes (54.5 MiB / 57.19 MB).

## Reproduce the site

The reference build for v0.3.5 runs in a clean Linux x86_64 cloud environment with Python 3.12 or later. The recorded build used Python 3.12.14. Use the pinned packages, all 23 locked raw files and both tracked companion files. Platform-specific geospatial libraries can affect the exact bytes.

1. Run `bin/build` and `bin/verify`. The schema 2 data package for this build is `atlas-0ada2d2a3a57bcc6`. The manifest binds each path to a size and SHA-256 digest. A change to the packaged bytes requires a new ID.
2. Edit the Markdown sources in `docs/`. Each chapter in `stories.md` must end with a unique map link to one of the 324 events. Changing the selected events or `data/historical-event-overviews.json` changes the data package. Run `python3 scripts/render_docs.py` against the current build, then rebuild and use `python3 scripts/render_docs.py --check`. After a data change, generate the new pack first with `bin/preprocess --out .cache/candidate` in a fresh directory and use `python3 scripts/render_docs.py --dist .cache/candidate` before building the site.
3. Run `.venv/bin/python -B -m unittest discover -s tests` and `python3 tests/rebuild.py`. The latter runs two complete builds and verifications. Compare all 459 paths and SHA-256 digests, including the release manifest, 25 application files and 433 package files. The report and both inventories go to `ATLAS_EVIDENCE` or `.cache/browser-evidence`. The optional `--reference DIRECTORY` check requires an identical data package.
4. Run `bin/serve` to open the atlas on loopback. Use `bin/serve 4174 --host 127.0.0.1` to change the local port or address.

For a shell-only build, start with a copy of the previous site in `dist/`. Set `ATLAS_SHELL_FROM` to the absolute path of the separate, unchanged original and run `python3 tests/rebuild.py --reference "$ATLAS_SHELL_FROM"`. This verifies the existing package before refreshing the application files and compares all 434 frozen files with the original.

## Browser and upgrade tests

Use Playwright with Chromium 130 or later on Linux, or Chromium 151 on macOS. Set `PLAYWRIGHT_MODULE` and `CHROMIUM_PATH` for a local installation. Run `node tests/browser.mjs --fixture` for the miniature site and `node tests/browser.mjs` for the complete build. The full test reuses the two verified build inventories in the evidence directory or builds them if absent. On Linux without a display, add `--headless-pwa` to the full run to test standalone installation and cold offline launch with a compatible Chromium build (tested with Chromium 156).

Set `ATLAS_PREVIOUS_SITE` to a previous site directory containing `release.json` and `packs/atlas-1a297d9d50aeb852/`. Both `atlas-shell-c99e1decafe5857a` and `atlas-shell-c7ac5ed095e16d26` are supported. On a single origin, the test saves the old site, updates the service worker and checks that the saved directory stays active until the reader chooses **Update saved maps**. It then checks the new package, including all 75,223 records, with the server stopped. Existing offline installations need that data update to read the new overviews.

The retained v0.2.2 site can also exercise a data and shell update. A separate test exercises a package without the road hierarchy field. For older retained sites, `ATLAS_LEGACY`, `ATLAS_PREVIOUS` and `ATLAS_PREVIOUS_PATCH` select v0.1, v0.2 and v0.2.1 respectively.

## Use and recover a saved atlas

Select **Enable offline use** while connected. Wait for confirmation that the complete package and application are available. **Verify saved maps** rechecks every saved data file and the application cache, including the guide, methods and stories. Missing application files can be restored online. The browser also checks each saved file before its first use in a session. If a file is damaged, reconnect and select **Repair offline maps**. **Remove saved maps** frees the package space. Browser storage pressure can also evict data.

**Reload updated atlas** activates a waiting application update. **Update saved maps** downloads a compatible data package into a separate directory. The atlas checks digests, source metadata, map files and catalog references before switching directories. Cancelling a transfer or failing a check leaves the previous package in place.

For a saved schema 1 package from v0.1, reload the updated atlas or close all its tabs and installed windows to activate the new service worker. Reconnect and select **Enable offline use**. The prompt shows the current offline atlas package ID and size. The earlier package remains in storage until replacement succeeds or you remove it.
