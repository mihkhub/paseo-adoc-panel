# Changelog

All notable changes to `adoc-panel` (Paseo AsciiDoc) are documented in this file.

The plugin uses `0.x.y` semantic versioning: major version zero marks a plugin whose public surface may still change between minor releases. The version is synchronized across [package.json](package.json), [package-lock.json](package-lock.json), [shared/contracts.ts](shared/contracts.ts) and this changelog.

## [0.2.0] - 2026-12-30

### Added

- Runtime plugin version display in Paseo UI: **Settings → Plugins → AsciiDoc**, **AsciiDoc Explorer**, and the **AsciiDoc** file panel status bar.
- `PLUGIN_ID` and `PLUGIN_VERSION` constants exported from [shared/contracts.ts](shared/contracts.ts).
- Version-sync tests in `tests/plugin-version.test.ts`.
- `CHANGELOG.md` and release workflow documentation in [README.md](README.md).

### Changed

- Hardened the plugin across correctness, simplicity and speed (`e8baa72`).
- Shared: replay attributes in source order, preserving external attributes and skipping inactive conditional lines; unified macro attribute, opaque range, outline breadcrumb and collision-free delimiter helpers; fixed inspection masking leaks and frontmatter-safe file suppressions; added table edit validation, sentence-split structural guards and interactive preview output/TOC/xref budgets while keeping standalone exports untruncated.
- Server: unified Antora context and output-parent helpers; fail closed on missing required includes, partial inline deletions and filesystem read errors; added conditional-aware inline refactoring, per-position reference resolution and Antora image embedding with pre-read raw-byte budgets; single-pass bounded-concurrency workspace indexing with mtime-invalidated caching.
- Client: decomposed the panel into `adoc-panel.tsx`, `adoc-modals.tsx` and `use-adoc-document.ts`; fixed empty remote preview fallback, added monotonic navigation/conversion request guards, symmetric LF normalization, file-aware preview/editor line sync, fail-closed **Copy HTML** errors, deferred keystroke analysis, cached gutters and shared workspace index caching.
- Tests: added 58 new regression tests, including `tests/client-helpers.test.ts`.

## [0.1.0] - 2026-12-30

### Added

- Initial pure TypeScript AsciiDoc IDE plugin for Paseo: live split HTML/Markdown preview, 19 inspections with quick fixes and suppressions, formatter, table editor, Antora and `.asciidoctorconfig` support, workspace symbol explorer, Markdown conversion, HTML/PDF/DOCX export, opt-in snippet runner, and three read-only agent tools.
