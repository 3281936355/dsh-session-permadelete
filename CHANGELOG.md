# Changelog

## Unreleased

- Cover Host failure handling with release checks: lock conflicts roll back
  archive/pin state without deleting data, and unsupported backends, invalid
  ids, and missing sessions are rejected before any workspace mutation.
- Clarify the plugin-manager descriptions for delete-capable session stores and
  document the release checks in both READMEs.
- Add the GitHub Actions CI status badge to both READMEs.

## 1.1.4 — 2026-12-31

- Split the English documentation into a sibling `README.en.md`, which the
  marketplace's README probe recognizes as the counterpart language. English
  marketplace pages can now show the full English usage and compatibility
  documentation instead of the Chinese README with a "Chinese only" notice.
- Add release checks for the bilingual README pair and the English file's
  language detection.

## 1.1.3 — 2026-12-31

- Recheck Sessions that are still open immediately before attachment cleanup,
  preserving content-addressed attachments that another live Session commits a
  new reference to while the official deletion is running.
- Cover this race with a mock-service test that adds the late reference during
  `workspaceRegistry.deleteSession()`.

## 1.1.2 — 2026-12-31

- Explain common official deletion failures (a session still owned by another
  DSH process, release timeout, unsupported store, or a hidden conversation)
  with actionable messages instead of raw English errors.
- Clarify that live-Agent release also covers idle sessions that are still
  open in memory, and refresh stale documentation comments.

## 1.1.1 — 2026-12-31

- Add dependency-free release checks and a CI workflow for manifest, helper
  logic, client registration surface, and sensitive-data hygiene.
- Cover the Host erase orchestration with a mock-service test for official
  deletion, exclusive attachment cleanup, schedules, cache, and notifications.
- Add a cleaned-up screenshot of the session menu to the README and marketplace
  gallery.
- Keep the release checks in the repository only, not in the published package;
  this also keeps the marketplace's static capability scan limited to the
  plugin's actual runtime files.

## 1.1.0 — 2026-12-30

- Require DSH `^0.4.0-rc.2` and use the official
  `workspaceRegistry.deleteSession()` API for session-history deletion, write
  locks, subagent/side-conversation cascading, and workspace, archive, and pin
  cleanup.
- Keep the plugin-owned cleanup for targeted schedules, projection-cache
  files, exclusive image/file attachments, and client removal notifications.
- Use the `remote:sessionPermadelete` associated service key in the Client.
- Document the marketplace listing, installation paths, and access scope.

## 1.0.0 — 2026-12-24

- Initial public release: permanent session deletion from the session row
  menu, with hidden subagent/side-conversation cleanup, workspace and schedule
  cleanup, projection-cache cleanup, and exclusive attachment cleanup.
