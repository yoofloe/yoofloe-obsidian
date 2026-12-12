# Note tools 0.9.36 — design and review

The upgrade targets three repeated operations observed in the 0.9.35 workspace. It keeps existing chat defaults, provider choices and vault permissions. There is no background indexing, account migration, telemetry or extra model call.

## Find the right action

A 320 px screen currently shows only a fraction of 26 tools. A long list of saved commands makes built-in tools harder to reach. Add up to six pinned tools in the existing device settings, category filtering, and Korean search aliases alongside the existing English labels. Show a short list of saved commands with access to the full list. Avoid duplicate hits. Return to the exact tile, including a named command, after navigating back.

## Keep completed work

Saving a command currently rebuilds the panel and destroys the result. Editing a query clears a paid answer. Keep command fields separate from the result, ask before discarding unsaved command changes, and retain the last successful cited answer until replaced or cleared. Move editing actions next to the result and avoid opening the mobile keyboard automatically.

Keep up to four completed writing drafts in volatile memory for 30 minutes per draft. Reopen from the same chat and note without another request. Discard explicitly, on conversation deletion, on expiry or on plugin unload. No provider key, original note body, reusable approval or disk-backed transcript in the draft list. Restoring text must never grant new access. When the source changes, keep the draft available for copying but refuse an in-place edit. Only use existing reviewed save and recovery paths.

## Check the exact input

An in-place edit during confirmation previously kept the same file identity, and an unrelated search result could block sending. Check only the sources of the current request, including the latest editor text. Detect replacement even before a first read, reject stale approval after visibility changes, and preserve title-only operation for the index. No silent retries.

## Acceptance

- Exercise search, save and reopen, narrow labels, edited results, restoration, cancellation and repeated actions at 320, 360 and 768 px.
- Test permission changes, replaced files, selection changes, delayed key reads, unrelated search hits and failed local saves with synthetic data.
- Run the release build, type, lint, dependency and full offline test gates. Keep both stylesheet copies identical and check the package contents.
- Keep this as a local 0.9.x candidate. Publishing and installing in a personal vault are separate decisions.
