# Update Tracking

- Fixed playlist merge cross-contamination by scoping `PlaylistItem` deduplication to matching playlist ownership (`TagId`), remapping deduplicated thumbnail `FilePath`s, validating `IndependentMedia`, and checking media/location/marker content signatures.
- Fixed WASM SQLite `Database` and `sqlite3_stmt` resource leaks in `sqlite.ts`, `merge.ts`, `useAppStore.ts`, `LandingPage.tsx`, `MergePage.tsx`, and `SharePage.tsx` using `try ... finally` cleanup blocks.
- Fixed event listener and timer leaks in `usePWAInstall.ts`, `googleDrive.ts`, and `useCloudStore.ts`.
- Fixed conflict resolution for differing GUIDs (`conflictTargetGuids`), `Location` `UNIQUE` constraint collisions, `Bookmark` negative/`NULL` slot validation, `LandingPage` SHA-256 calculation, and session-only encryption password persistence in `localStorage`.
- Fixed `CloudSyncModal` encrypted merge prompts, `LandingPage` reactive cloud-merge preloading, `ExplorerPage` playlist ordering/filtering, `SharePage` export feedback/location fields, and added missing i18n keys across all 10 locales.
- Added regression tests for playlist isolation, conflict overwriting across differing GUIDs, `Location` `UNIQUE` safety, session-only password privacy, and i18n keys.
- Updated string signature sorting in `playlistMerge.ts` to use a `String.localeCompare` comparator to resolve SonarQube reliability warnings.
- Added a discreet release-date version (`vYYYY.MM.DD`) injected at build time in `vite.config.ts` / `version.ts` and rendered at the bottom of `Footer.tsx`.
