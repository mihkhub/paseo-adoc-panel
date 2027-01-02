import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { builtinModules } from "node:module";
import { dirname, join, relative, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { stylesFor } from "../client/ui-helpers.ts";
import {
  PLUGIN_DISPLAY_NAME, PLUGIN_ID, PLUGIN_REPOSITORY_URL, PLUGIN_VERSION, PLUGIN_VERSION_LABEL,
} from "../shared/contracts.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const STRICT_SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const BUILTINS = new Set(builtinModules);

function read(relativePath: string) {
  return readFileSync(join(root, relativePath), "utf8");
}

function readJson<T = Record<string, unknown>>(relativePath: string): T {
  return JSON.parse(read(relativePath)) as T;
}

function isStrictSemver(version: string) {
  return STRICT_SEMVER.test(version);
}

function hasReleaseHeading(markdown: string, version: string) {
  const escaped = version.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`^## \\[${escaped}\\](?:\\s|$)`, "m").test(markdown);
}

function sourceFiles(directory: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...sourceFiles(path));
    else if (entry.isFile() && /\.(?:ts|tsx)$/.test(entry.name)) files.push(path);
  }
  return files;
}

const MODULE_SPECIFIER = /\b(?:from\s*|import\s*\(?\s*|require\s*\(\s*)["']([^"']+)["']/g;
const DOM_MEMBER = /\b(?:document|window|globalThis|localStorage|sessionStorage|navigator|DOMParser|XMLSerializer|HTMLElement|HTMLCanvasElement|XMLHttpRequest|WebSocket|requestAnimationFrame|cancelAnimationFrame)\s*(?:\.|\[|\()|\bfetch\s*\(/;
const NODE_GLOBAL = /\b(?:process|Buffer|__dirname|__filename)\s*(?:\.|\[|\()/;
const HTML_JSX_TAG = /<(?:div|span|iframe|script|html|body|head|button|input|select|textarea|canvas|img|link|meta|a|p)\b/;
const REACT_IMPORT = /^(?:react|react\/.*|react-native|react-native\/.*|react-dom|react-dom\/.*)$/;

function importedSpecifiers(source: string) {
  return [...source.matchAll(MODULE_SPECIFIER)].map(match => match[1]);
}


function boundaryViolations(relativePath: string, source: string) {
  const violations: string[] = [];
  const isWebOnly = relativePath === "web.ts";
  for (const specifier of importedSpecifiers(source)) {
    if (specifier.startsWith("node:") || BUILTINS.has(specifier)) {
      violations.push(`${relativePath}: forbidden Node import ${specifier}`);
    }
    if (specifier === "server" || /(?:^|\/)server(?:\/|$)/.test(specifier)) {
      violations.push(`${relativePath}: forbidden server import ${specifier}`);
    }
    if (specifier === "react-dom" || specifier.startsWith("react-dom/")) {
      violations.push(`${relativePath}: forbidden HTML/react-dom import ${specifier}`);
    }
  }
  if (!isWebOnly) {
    const dom = DOM_MEMBER.exec(source);
    if (dom) violations.push(`${relativePath}: forbidden DOM/HTML global ${dom[0].trim()}`);
    const nodeGlobal = NODE_GLOBAL.exec(source);
    if (nodeGlobal) violations.push(`${relativePath}: forbidden Node global ${nodeGlobal[0].trim()}`);
    if (relativePath.endsWith(".tsx")) {
      const tag = HTML_JSX_TAG.exec(source);
      if (tag) violations.push(`${relativePath}: forbidden HTML tag ${tag[0]}`);
    }
  }
  return violations;
}

function sharedBoundaryViolations(relativePath: string, source: string) {
  const violations: string[] = [];
  for (const specifier of importedSpecifiers(source)) {
    if (specifier.startsWith("node:") || BUILTINS.has(specifier)) {
      violations.push(`${relativePath}: forbidden Node import ${specifier}`);
    }
    if (specifier === "server" || /(?:^|\/)server(?:\/|$)/.test(specifier)) {
      violations.push(`${relativePath}: forbidden server import ${specifier}`);
    }
    if (REACT_IMPORT.test(specifier)) {
      violations.push(`${relativePath}: forbidden React/RN import ${specifier}`);
    }
    if (specifier === "@getpaseo/plugin/client" || specifier.startsWith("@getpaseo/plugin/client/")) {
      violations.push(`${relativePath}: forbidden client runtime import ${specifier}`);
    }
  }
  return violations;
}

test("plugin metadata, manifest, contract source, and changelog stay synchronized at 0.3.2", () => {
  const pkg = readJson<{ name: string; version: string }>("package.json");
  const lock = readJson<{
    name?: string;
    version?: string;
    packages?: Record<string, { name?: string; version?: string }>;
  }>("package-lock.json");
  const manifest = readJson<{ id: string; name: string }>("paseo-plugin.json");
  const contracts = read("shared/contracts.ts");
  const changelog = read("CHANGELOG.md");

  assert.equal(PLUGIN_VERSION, "0.3.2");
  assert.equal(PLUGIN_VERSION_LABEL, "v0.3.2");
  assert.equal(PLUGIN_ID, "adoc-panel");
  assert.equal(PLUGIN_DISPLAY_NAME, "Paseo AsciiDoc");
  assert.equal(PLUGIN_REPOSITORY_URL, "https://github.com/mihkhub/paseo-adoc-panel");
  assert.match(PLUGIN_REPOSITORY_URL, /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+$/);
  assert.equal(isStrictSemver(PLUGIN_VERSION), true, `${PLUGIN_VERSION} must be strict semver`);
  assert.equal(PLUGIN_VERSION_LABEL, `v${PLUGIN_VERSION}`);

  assert.equal(pkg.version, PLUGIN_VERSION);
  assert.equal(pkg.name, PLUGIN_ID);
  assert.equal(lock.version, PLUGIN_VERSION);
  assert.equal(lock.packages?.[""]?.version, PLUGIN_VERSION);
  assert.equal(lock.name, PLUGIN_ID);
  assert.equal(lock.packages?.[""]?.name, PLUGIN_ID);
  assert.equal(manifest.id, PLUGIN_ID);
  assert.equal(manifest.name, PLUGIN_DISPLAY_NAME);

  assert.ok(contracts.includes(`export const PLUGIN_ID = ${JSON.stringify(PLUGIN_ID)};`));
  assert.ok(contracts.includes(`export const PLUGIN_VERSION = ${JSON.stringify(PLUGIN_VERSION)};`));
  assert.ok(contracts.includes(`export const PLUGIN_DISPLAY_NAME = ${JSON.stringify(PLUGIN_DISPLAY_NAME)};`));
  assert.ok(contracts.includes(`export const PLUGIN_REPOSITORY_URL = ${JSON.stringify(PLUGIN_REPOSITORY_URL)};`));
  assert.ok(contracts.includes("export const PLUGIN_VERSION_LABEL = `v${PLUGIN_VERSION}`;"));

  assert.equal(hasReleaseHeading(changelog, PLUGIN_VERSION), true, `missing heading ## [${PLUGIN_VERSION}]`);
  assert.equal(hasReleaseHeading(changelog, "0.3.2"), true, "missing 0.3.2 release heading");
  assert.equal(hasReleaseHeading(changelog, "0.3.1"), true, "missing 0.3.1 release heading");
  assert.equal(hasReleaseHeading(changelog, "0.3.0"), true, "missing 0.3.0 release heading");
  assert.equal(hasReleaseHeading(changelog, "0.2.0"), true, "missing 0.2.0 release heading");
  assert.equal(hasReleaseHeading(changelog, "0.1.0"), true, "missing 0.1.0 release heading");
  assert.match(changelog, /^## \[0\.3\.2\] - 2027-01-02$/m);
  assert.match(changelog, /^## \[0\.3\.1\] - 2027-01-02$/m);
  assert.match(changelog, /^## \[0\.3\.0\] - 2026-12-31$/m);
  assert.equal(hasReleaseHeading("## [0.2.0] - 2026-12-30\n", "0.20.0"), false);
  assert.equal(hasReleaseHeading("### [0.2.0] - 2026-12-30\n", "0.2.0"), false);
  assert.equal(hasReleaseHeading("## [0.2.0\n", "0.2.0"), false);

  for (const malformed of ["0.2", "v0.2.0", "0.2.0.1", "0.2.0+meta", "0.2.0-", "0.2.0 ", ""]) {
    assert.equal(isStrictSemver(malformed), false, `${JSON.stringify(malformed)} must be rejected`);
  }
});

test("PLUGIN_VERSION mismatch fixtures are detected by direct equality", () => {
  const pkg = readJson<{ version: string }>("package.json");
  const lock = readJson<{ version?: string; packages?: Record<string, { version?: string }> }>("package-lock.json");
  const manifest = readJson<{ name: string }>("paseo-plugin.json");
  const actual = {
    contract: PLUGIN_VERSION,
    packageJson: pkg.version,
    packageLockRoot: lock.version,
    packageLockPackage: lock.packages?.[""]?.version,
  };
  assert.deepEqual(new Set(Object.values(actual)), new Set([PLUGIN_VERSION]));
  const drifted = { ...actual, packageJson: "0.2.0" };
  assert.notEqual(drifted.packageJson, drifted.contract);
  assert.equal(manifest.name, PLUGIN_DISPLAY_NAME);
  assert.notEqual(manifest.name, PLUGIN_ID);
});

test("PLUGIN_ID matches package name and Paseo plugin manifest id", () => {
  const pkg = readJson<{ name: string }>("package.json");
  const manifest = readJson<{ id: string }>("paseo-plugin.json");
  assert.equal(PLUGIN_ID, pkg.name);
  assert.equal(PLUGIN_ID, manifest.id);
  assert.match(PLUGIN_ID, /^[a-z][a-z0-9._-]*$/);
  for (const invalid of ["", "Adoc-Panel", "1panel", "adoc panel", "_adoc"]) {
    assert.doesNotMatch(invalid, /^[a-z][a-z0-9._-]*$/);
  }
});

test("Settings header renders the interactive version pill at the top in every state", () => {
  const settings = read("client/settings-screen.tsx");
  const contractImport = /import\s*\{[^}]*\bPLUGIN_VERSION\b[^}]*\}\s*from\s*["']\.\.\/shared\/contracts\.ts["']/s;
  assert.match(settings, contractImport);
  assert.match(settings, /const header = <PluginHeader\b/);

  const headerStart = settings.indexOf("function PluginHeader");
  const headerEnd = settings.indexOf("const inspectionPresets");
  assert.ok(headerStart >= 0 && headerEnd > headerStart, "expected PluginHeader component");
  const header = settings.slice(headerStart, headerEnd);
  assert.match(header, /PLUGIN_DISPLAY_NAME/);
  assert.match(header, /PLUGIN_ID/);
  assert.match(header, /\{PLUGIN_VERSION_LABEL\}/);
  assert.match(header, /accessibilityLabel=\{`Paseo AsciiDoc version \$\{PLUGIN_VERSION\}`\}/);
  assert.match(header, /host\.label/);
  assert.match(header, /layout\.platform/);
  assert.match(header, /copyText\(formatVersionDiagnostic\(host\.label, layout\.platform\)\)/);
  assert.match(header, /accessibilityLabel="Copy plugin version info"/);
  assert.match(header, /Copy info/);
  assert.match(header, /ExternalLink/);
  assert.match(header, /PLUGIN_REPOSITORY_URL/);
  assert.match(header, /\/blob\/main\/CHANGELOG\.md/);
  assert.match(header, /Changelog/);

  const loadingStart = settings.indexOf('if (settings.status === "loading")');
  const nonReadyStart = settings.indexOf('if (settings.status !== "ready")');
  const readyStart = settings.indexOf("const s = settings.values;");
  assert.ok(loadingStart >= 0 && nonReadyStart > loadingStart && readyStart > nonReadyStart);
  const loadingPath = settings.slice(loadingStart, nonReadyStart);
  const nonReadyPath = settings.slice(nonReadyStart, readyStart);
  const readyPath = settings.slice(readyStart);

  assert.match(loadingPath, /\.\.\.pane\b|flex:\s*1/, "loading wrapper must preserve panel fill for <Loading />");
  assert.match(loadingPath, /<View[^>]*>\s*\{header\}\s*<Loading\s*\/>/s, "loading state must render header before <Loading />");
  assert.match(nonReadyPath, /<View[^>]*>\s*\{header\}\s*<SettingsCard/s, "error state must render header first");
  assert.match(nonReadyPath, /settings\.status === "invalid"/);
  assert.match(readyPath, /<View[^>]*>\s*\{header\}/s, "ready state must render header first");

  assert.doesNotMatch(settings, /title=["']About["']/, "version info must not be buried in a bottom About section");
  assert.doesNotMatch(settings, /SettingsSection[^>]*title=["']About["']/);
});

test("Editor pins the interactive version pill outside the breadcrumb scroll and conditionally shows config status", () => {
  const adocPanel = read("client/adoc-panel.tsx");
  const modals = read("client/adoc-modals.tsx");
  const contractImport = /import\s*\{[^}]*\bPLUGIN_VERSION\b[^}]*\}\s*from\s*["']\.\.\/shared\/contracts\.ts["']/s;

  assert.match(adocPanel, contractImport);
  assert.match(adocPanel, /accessibilityLabel=\{`Paseo AsciiDoc version \$\{PLUGIN_VERSION\}`\}/);
  assert.match(adocPanel, /onPress=\{\(\) => \{[\s\S]*?copyText\(formatVersionDiagnostic\(props\.host\.label, layout\.platform\)\)/);
  assert.match(adocPanel, /\{PLUGIN_VERSION_LABEL\}/);
  assert.match(adocPanel, /\{onOpenSettings && <Pressable[\s\S]*?accessibilityLabel="Open AsciiDoc settings"/);

  const bottomBarStart = adocPanel.lastIndexOf("<View style={styles.bar}>");
  assert.ok(bottomBarStart > 0, "expected bottom status bar");
  const bottomBarEnd = adocPanel.indexOf("{menu &&", bottomBarStart);
  const bottomBar = adocPanel.slice(bottomBarStart, bottomBarEnd);
  const versionIndex = bottomBar.search(/accessibilityLabel=\{`Paseo AsciiDoc version \$\{PLUGIN_VERSION\}`\}/);
  const scrollCloseIndex = bottomBar.indexOf("</ScrollView>");
  assert.ok(scrollCloseIndex >= 0 && versionIndex > scrollCloseIndex, "version pill must sit outside the breadcrumb ScrollView in the bottom bar");

  const configIndex = adocPanel.indexOf(".asciidoctorconfig");
  assert.ok(configIndex > 0, "expected .asciidoctorconfig status");
  assert.equal(adocPanel.split(".asciidoctorconfig").length - 1, 1);
  const configContext = adocPanel.slice(Math.max(0, configIndex - 180), configIndex + 60);
  assert.match(configContext, /\(remote\?\.configFiles\.length \?\? 0\)\s*>\s*0\s*&&/);
  assert.doesNotMatch(adocPanel, /\.asciidoctorconfig\s*·\s*—/);

  assert.match(adocPanel, /layoutMode !== "preview" && button\("Format", \(\) => setMenu\("format"\)/,
    "Format menu must remain reachable in both compact and non-compact layouts");
  assert.match(modals, /import\s*\{[^}]*\bShortcut\b[^}]*\}\s*from\s*["']@getpaseo\/plugin\/client\/ui["']/s);
  assert.match(modals, /<Shortcut\s+action=\{action\}\s*\/>/);
});

test("Explorer footer exposes the version pill in normal and unavailable states and wires settings", () => {
  const explorer = read("client/explorer-panel.tsx");
  const indexClient = read("index.client.tsx");
  const versionLabel = /accessibilityLabel=\{`Paseo AsciiDoc version \$\{PLUGIN_VERSION\}`\}/g;
  const contractImport = /import\s*\{[^}]*\bPLUGIN_VERSION\b[^}]*\}\s*from\s*["']\.\.\/shared\/contracts\.ts["']/s;

  assert.match(explorer, contractImport);
  assert.match(explorer, /\{PLUGIN_VERSION_LABEL\}/);
  assert.ok((explorer.match(versionLabel)?.length ?? 0) >= 2, "explorer must render version pill in unavailable and normal states");
  assert.ok((explorer.match(/style=\{footer\}/g)?.length ?? 0) >= 2, "explorer must render both states in footer");
  assert.ok((explorer.match(/<View style=\{footer\}>[\s\S]*?accessibilityLabel=\{`Paseo AsciiDoc version \$\{PLUGIN_VERSION\}`\}/g)?.length ?? 0) >= 2);
  assert.match(explorer, /copyText\(formatVersionDiagnostic\(host\.label, layout\.platform\)\)/);

  const unavailableStart = explorer.indexOf("Workspace unavailable");
  const normalStart = explorer.indexOf("return <View", unavailableStart);
  assert.ok(unavailableStart >= 0 && normalStart > unavailableStart);
  const unavailablePath = explorer.slice(unavailableStart, normalStart);
  assert.match(unavailablePath, /style=\{footer\}/);
  assert.match(unavailablePath, /accessibilityLabel=\{`Paseo AsciiDoc version \$\{PLUGIN_VERSION\}`\}/);
  const normalPath = explorer.slice(normalStart);
  assert.match(normalPath, /style=\{footer\}/);
  assert.match(normalPath, /accessibilityLabel=\{`Paseo AsciiDoc version \$\{PLUGIN_VERSION\}`\}/);

  assert.match(indexClient, /addFilePanel\(\{[\s\S]*?minWidth:\s*300/);
  assert.match(indexClient, /addWorkspacePanel\(\{[\s\S]*?minWidth:\s*300/);
  assert.match(indexClient, /const FilePanel[\s\S]*?onOpenSettings=\{\(\)\s*=>\s*client\.openSettings\(ASCIIDOC_SETTINGS_ID\)\}/);
  assert.match(indexClient, /const ExplorerPanel[\s\S]*?onOpenSettings=\{\(\)\s*=>\s*client\.openSettings\(ASCIIDOC_SETTINGS_ID\)\}/);
  assert.ok((indexClient.match(/client\.openSettings\(ASCIIDOC_SETTINGS_ID\)/g)?.length ?? 0) >= 2);
});

test("client sources stay inside Paseo runtime boundaries", () => {
  const files = sourceFiles(join(root, "client"));
  assert.ok(files.length > 0, "expected client source files");
  const violations = files.flatMap(path => boundaryViolations(relative(join(root, "client"), path), readFileSync(path, "utf8")));
  assert.deepEqual(violations, []);

  const violationsFor = (relativePath: string, source: string) => {
    const found = boundaryViolations(relativePath, source);
    assert.ok(found.length > 0, `expected boundary violations for ${relativePath}`);
    return found.join("\n");
  };
  assert.match(violationsFor("bad.tsx", 'import fs from "node:fs";'), /forbidden Node import node:fs/);
  assert.match(violationsFor("bad.tsx", 'import { x } from "../server/handlers.ts";'), /forbidden server import/);
  assert.match(violationsFor("bad.tsx", 'import { createRoot } from "react-dom/client";'), /forbidden HTML\/react-dom import/);
  assert.match(violationsFor("bad.tsx", 'const el = document.createElement("div");'), /forbidden DOM\/HTML global/);
  assert.match(violationsFor("bad.tsx", 'const w = window.location;'), /forbidden DOM\/HTML global/);
  assert.match(violationsFor("bad.tsx", "const env = process.env.HOME;"), /forbidden Node global/);
  assert.match(violationsFor("bad.tsx", "export const X = () => <div>bad</div>;"), /forbidden HTML tag <div/);
  assert.deepEqual(boundaryViolations("web.ts", 'const el = document.createElement("div");'), []);
  assert.match(violationsFor("web.ts", 'import fs from "node:fs";'), /forbidden Node import node:fs/);
});

test("shared sources have no Node, server, React, React Native, or client runtime imports", () => {
  const files = sourceFiles(join(root, "shared"));
  assert.ok(files.length > 0, "expected shared source files");
  const violations = files.flatMap(path => sharedBoundaryViolations(relative(join(root, "shared"), path), readFileSync(path, "utf8")));
  assert.deepEqual(violations, []);

  const violationsFor = (relativePath: string, source: string) => {
    const found = sharedBoundaryViolations(relativePath, source);
    assert.ok(found.length > 0, `expected shared boundary violations for ${relativePath}`);
    return found.join("\n");
  };
  assert.match(violationsFor("bad.ts", 'import fs from "node:fs";'), /forbidden Node import node:fs/);
  assert.match(violationsFor("bad.ts", 'import path from "path";'), /forbidden Node import path/);
  assert.match(violationsFor("bad.ts", 'import React from "react";'), /forbidden React\/RN import react/);
  assert.match(violationsFor("bad.ts", 'import { View } from "react-native";'), /forbidden React\/RN import react-native/);
  assert.match(violationsFor("bad.ts", 'import { createRoot } from "react-dom/client";'), /forbidden React\/RN import/);
  assert.match(violationsFor("bad.ts", 'import { x } from "../server/x.ts";'), /forbidden server import/);
  assert.match(violationsFor("bad.ts", 'import { x } from "@getpaseo/plugin/client";'), /forbidden client runtime import/);
});

test("stylesFor(theme).versionBadge uses only theme tokens and exposes compact styling", () => {
  type Theme = Parameters<typeof stylesFor>[0];
  const theme = {
    colors: {
      foreground: "#111111",
      foregroundMuted: "#555555",
      surface2: "#eeeeee",
      border: "#cccccc",
      surface1: "#f5f5f5",
    },
    fontSize: { sm: 11, base: 14, code: 13 },
  } as unknown as Theme;
  const styles = stylesFor(theme);
  assert.deepEqual(styles.versionBadge, {
    color: "#555555",
    backgroundColor: "#eeeeee",
    borderColor: "#cccccc",
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 6,
    paddingVertical: 2,
    fontSize: 11,
    alignSelf: "flex-start",
  });
  assert.equal(styles.versionBadge.color, theme.colors.foregroundMuted);
  assert.equal(styles.versionBadge.fontSize, theme.fontSize?.sm);
});
