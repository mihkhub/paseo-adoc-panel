# Changelog

All notable changes to `adoc-panel` (Paseo AsciiDoc) are documented in this file.

The plugin uses `0.x.y` semantic versioning: major version zero marks a plugin whose public surface may still change between minor releases. The version is synchronized across [package.json](package.json), [package-lock.json](package-lock.json), [shared/contracts.ts](shared/contracts.ts) and this changelog.

## [0.3.2] - 2027-01-02

### Fixed

- Added a web-only computed-style `<textarea>` measurer in `client/web.ts` (gated behind `Platform.OS === "web"` with automatic pure React Native mirror fallback on iOS and Android) so editor gutter line numbers always match the `<textarea>`'s actual rendered font, fractional content-box width via `ResizeObserver`, line height, and vertical padding even when host styles override `fontFamily`.
- Fixed web editor height shrinking after deleting content, late `<textarea>` ref attachment via callback refs, zero-width resize cache invalidation, and delayed jump-to-line scroll settlement.

## [0.3.1] - 2027-01-02

### Fixed

- Replaced the hardcoded character-width soft-wrap row estimator in the AsciiDoc source editor with a pure React Native measured per-line mirror gutter so line numbers stay aligned with wrapped and unwrapped lines across web, iOS, and Android.
- Added platform-aware monospace font selection (`Menlo` on iOS, `monospace` on Android, system monospace stack on web/desktop) with tabular gutter digits and a 1-row baseline height probe for OS font scaling and zoom.
- Batched layout measurements in O(N) single-copy updates and corrected async jump-to-line scrolling once wrapped line heights settle, cancelling cleanly on user edits, selection changes, or manual scrolling.

## [0.3.0] - 2026-12-31

### Added

- Top-of-Settings plugin header card displaying `Paseo AsciiDoc v0.3.0`, plugin ID, host/platform info, a one-tap **Copy info** action, and a **Changelog** link, visible immediately without scrolling or right-edge clipping.
- Collapsible, category-grouped **Inspections** controls in Settings (`Structure & Formatting`, `Attributes & Descriptions`, `Anchors, Links & Antora`, `Macros & Passthroughs`) with active rule counts, rule search, and quick presets (`All`, `Errors only`, `None`).
- Interactive pinned version pill (tap to copy runtime info) and quick **Settings** action in both the **AsciiDoc** file panel status bar and the **AsciiDoc Explorer** footer.
- Native Paseo `<Shortcut />` keybinding badges inside the Editor's Format & Tools / Refactor menus, and live item counts on Explorer tabs (`Files`, `Symbols`, `Diagnostics`, `Antora`, `TODOs`).

### Changed

- Decluttered the Editor toolbar with consistent icons, context-aware visibility (hiding edit-only controls in Preview mode, hiding zoom in Editor-only mode, hiding Discard when clean), and grouped formatting/authoring actions.
- Improved modal fluency (`autoFocus` and Enter-to-submit in Insert Link, accessible top Close action in `AuthorMenu`, and inline error + default output path preview in Markdown conversion).
- Improved Explorer responsiveness (`minWidth: 300`, compact header actions, search clear button + match counter, and `tab.state` persistence for active tab and filter query).
- Streamlined Custom Attributes editing in Settings (inline Edit action and ref-based input clearing) and hid noisy `.asciidoctorconfig · —` status text when no config files apply.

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
