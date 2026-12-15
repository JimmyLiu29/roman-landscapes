## Atlas data model

The v0.3.2 catalog contains 75,223 records from 16 active sources, including 23,385 economic evidence records and 324 historical events. Of 1,208 people, 414 have activity or event locations and 944 have biographical locations. The groups overlap by 150 people, leaving 794 with biographical locations only. The historical links reach 383 town nodes. The complete offline package occupies 57,101,293 bytes (54.5 MiB / 57.10 MB).

The release manifest declares twelve catalog datasets, three archive registries and the byte length and SHA-256 digest of every package file. The remaining four source entries describe physical geography. Across 416 detail shards, source-qualified IDs identify records. A separate occurrence ID joins a record to a map layer. Layer-specific bounds let a person have two different geographic footprints.

Each of the 23 rendering kinds defines a detail payload. Native fields preserve original values. Normalized dates distinguish uncertain bounds, source placeholders and stated precision. Relations have a direction, a role, a source and a textual basis. The 25,901 links include archive membership. Natural source order supports browsing without preferring mapped records.

The schema 2 catalog indexes nonempty shipwreck site IDs as aliases. Amphora rows join on Wreck ID and site objects join on `objloc = locid`. Wikidata town paths retain native containment (`P131`) and part-of (`P361`) statements, including their entity revisions, qualifiers and references. A historical record’s preview and summary use the same ranked date readings. The full `dates` array preserves alternative statements. Where present, `office_dates` links each position date qualifier to its parent `P39` statement by `statement_id`.

Use `bin/acquire` (default `--scope all`) to verify the full inventory. Direct sources can be restored from their pinned URLs. Supply locked snapshots at the paths and SHA-256 digests in the source manifest. Two companion assets are tracked in the repository. Use `bin/acquire --scope foundation` for the direct foundation subset.
