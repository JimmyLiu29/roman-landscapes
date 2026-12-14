# Local build and verification

From the repository root, create a Python environment and install the pinned dependencies as shown in the README. Use `bin/acquire` (default `--scope all`) to verify the full inventory. Direct sources can be restored from their pinned URLs. Supply locked snapshots at the paths and SHA-256 digests in the source manifest. Two companion assets are tracked in the repository. Use `bin/acquire --scope foundation` for the direct foundation subset.

The v0.3.1 catalog contains 75,223 records from 16 active sources, including 23,385 economic evidence records and 324 historical events. Of 1,208 people, 414 have activity or event locations and 944 have biographical locations. The groups overlap by 150 people, leaving 794 with biographical locations only. The historical links reach 383 town nodes. The complete offline package occupies 57,101,293 bytes (54.5 MiB / 57.10 MB).

## Reproduce the site

The reference build for v0.3.1 runs in a clean Linux x86_64 cloud environment with Python 3.12 or later. The recorded build used Python 3.12.14. Use the pinned packages, all 22 locked raw files and both tracked companion files. Platform-specific geospatial libraries can affect the exact bytes.

1. Run `bin/build` and `bin/verify`. The schema 2 data package for this build is `atlas-ec54a6ce1149e1cc`. The manifest binds each path to a size and SHA-256 digest. A change to the packaged bytes requires a new ID.
2. Edit the Markdown sources in `docs/`. Run `python3 scripts/render_docs.py` against the current build, then rebuild and use `python3 scripts/render_docs.py --check`. After a data change, generate the new pack first with `bin/preprocess --out .cache/candidate` in a fresh directory and use `python3 scripts/render_docs.py --dist .cache/candidate` before building the site.
3. Run `.venv/bin/python -B -m unittest discover -s tests` and `python3 tests/rebuild.py`. The latter runs two complete builds and verifications. Compare all 458 paths and SHA-256 digests, including the release manifest, 24 application files and 433 package files. The report and both inventories go to `ATLAS_EVIDENCE` or `.cache/browser-evidence`. The optional `--reference DIRECTORY` check requires an identical data package.
4. Run `bin/serve` to open the atlas on loopback. Use `bin/serve 4174 --host 127.0.0.1` to change the local port or address.

## Browser and upgrade tests

Use Playwright with Chromium 130 or later on Linux, or Chromium 151 on macOS. Set `PLAYWRIGHT_MODULE` and `CHROMIUM_PATH` for a local installation. Run `node tests/browser.mjs --fixture` for the miniature site and `node tests/browser.mjs` for the complete build. The full test reuses the two verified build inventories in the evidence directory or builds them if absent. Native desktop installation requires a display.

Set `ATLAS_PREVIOUS_SITE` to the retained v0.2.2 site directory containing `release.json` and `packs/atlas-eae038187ca1c8d6/`. On a single origin, the test saves the old site, loads the new application and confirms that it can still read the old schema 2 data. It then updates the data, checks the new directory and digests, stops the server and reads the new atlas and Guide offline. A separate test exercises a package without the road hierarchy field. For older retained sites, `ATLAS_LEGACY`, `ATLAS_PREVIOUS` and `ATLAS_PREVIOUS_PATCH` select v0.1, v0.2 and v0.2.1 respectively.

## Use and recover a saved atlas

Select **Enable offline use** while connected. Wait for confirmation that the complete package and application are available. **Verify saved maps** rechecks every saved data file and the application cache, including both reading pages. Missing application files can be restored online. The browser also checks each saved file before its first use in a session. If a file is damaged, reconnect and select **Repair offline maps**. **Remove saved maps** frees the package space. Browser storage pressure can also evict data.

**Reload updated atlas** activates a waiting application update. **Update saved maps** downloads a compatible data package into a separate directory. The atlas checks digests, source metadata, map files and catalog references before switching directories. Cancelling a transfer or failing a check leaves the previous package in place.

For a saved schema 1 package from v0.1, reload the updated atlas or close all its tabs and installed windows to activate the new service worker. Reconnect and select **Enable offline use**. The prompt shows the current offline atlas package ID and size. The earlier package remains in storage until replacement succeeds or you remove it.
