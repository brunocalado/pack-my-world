# Changelog

## [Unreleased]

### [Breaking]
- Foundry V14 is now the minimum version.

### [Added]
- Images of the items inside actors are scanned, copied and updated, in the world and in its compendiums.
- Images changed only on an unlinked token, including those of its own items, are handled too.

### [Fixed]
- Scene backgrounds, foregrounds and fog overlays are found and updated in every scene level.
- Apply Path Updates now covers scenes, journals, playlists and roll table results stored in world compendiums. A locked compendium is reported as an error.
- Random token wildcards keep working after the files are copied, including patterns such as `Acid*.webp`.
- A file rejected by the server is reported as failed instead of copied.
- Two files whose names become identical after cleanup no longer overwrite each other.
- Inline journal audio and video are included, and only the `src` of media tags is rewritten.
- Works on servers with a route prefix, and the report is readable in the light theme.

### [Changed]
- Each file is copied only once, even when many documents use it.

### [Added]
- Editable "Current Path" column: hover to reveal a pen icon, click to manually type a replacement path. Confirmed overrides feed into Apply Path Updates like auto-matched candidates.
- Phase 3: "Apply Path Updates" button writes confirmed new paths back into world documents using `Document#update()`.
- `AssetUpdater` engine handles all document types (scenes, actors, items, journals, playlists, macros, tables, compendiums) including embedded documents and wildcard token paths.
- Mandatory backup warning dialog before applying irreversible path changes.

- Phase 1: `AssetScanner` scans all world Scenes, Actors, Items, Journals, and Playlists for assets stored outside the world folder.
- Phase 1: `AssetReportApp` (ApplicationV2) displays scanned assets in a filterable table with current path, expected new path, and copy status.
- `PackMyWorld.Start()` global entry point to trigger scan and open the report UI.
