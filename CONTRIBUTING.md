# Contributing to Yoofloe for Obsidian

Use Node.js 20 and run `npm ci`. Run `npm run check`, `npm run lint`, `npm test`, `npm run build`, and `npm run security:audit` before submitting changes.

The production build packages `calendar-companion/src/main.ts`. Keep `styles.css` and `calendar-companion/styles.css` in sync. Test interface changes in a disposable vault on desktop and mobile. Use synthetic notes and mock the provider in automated tests.

Use the Release workflow from the same commit as the release tag. The workflow verifies the build attestations for `main.js` and `styles.css` before uploading the release assets.

## Compatibility checks

The build checks both manifests, package versions, lockfile, compatibility feed and styles. Review any newly excluded module. The Calendar transfer interface is type-only. Gemini source and settings must stay dormant and outside the public bundle. The root entry re-exports the standalone plugin. The historical MCP build and compatibility scripts have separate consumers and are outside the current public payload.

The current workspace tests cover proposal approval, revision, cancellation, stale versions, application switching and recovery. The host tests exercise unsaved buffers and failed backup verification. Calendar and OpenAI tests cover explicit provider approval, local previews and create-only imports. Set `CALENDAR_INTEROP_VECTOR` to a synthetic Kotlin test vector to run the optional browser interoperability test. Do not commit generated exchanges.
