import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { builtinModules } from "node:module";
import { dirname, join, relative, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { stylesFor } from "../client/ui-helpers.ts";
import { PLUGIN_ID, PLUGIN_VERSION, PLUGIN_VERSION_LABEL } from "../shared/contracts.ts";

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

function clientFiles(directory: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...clientFiles(path));
    else if (entry.isFile() && /\.(?:ts|tsx)$/.test(entry.name)) files.push(path);
  }
  return files;
}

const MODULE_SPECIFIER = /\b(?:from\s*|import\s*\(?\s*|require\s*\(\s*)["']([^"']+)["']/g;
const DOM_MEMBER = /\b(?:document|window|globalThis|localStorage|sessionStorage|navigator|DOMParser|XMLSerializer|HTMLElement|HTMLCanvasElement|XMLHttpRequest|WebSocket|requestAnimationFrame|cancelAnimationFrame)\s*(?:\.|\[|\()|\bfetch\s*\(/;

function boundaryViolations(relativePath: string, source: string) {
  const violations: string[] = [];
  for (const match of source.matchAll(MODULE_SPECIFIER)) {
    const specifier = match[1];
    if (specifier.startsWith("node:") || BUILTINS.has(specifier)) {
      violations.push(`${relativePath}: forbidden Node import ${specifier}`);
    }
    if (specifier === "server" || /(?:^|\/)server(?:\/|$)/.test(specifier)) {
      violations.push(`${relativePath}: forbidden server import ${specifier}`);
    }
  }
  const isWebOnly = relativePath === "web.ts";
  const dom = isWebOnly ? null : DOM_MEMBER.exec(source);
  if (dom) violations.push(`${relativePath}: forbidden DOM/HTML global ${dom[0].trim()}`);
  return violations;
}

test("PLUGIN_VERSION stays synchronized across package metadata and strict semver", () => {
  const pkg = readJson<{ name: string; version: string }>("package.json");
  const lock = readJson<{
    version?: string;
    packages?: Record<string, { version?: string }>;
  }>("package-lock.json");

  assert.equal(PLUGIN_VERSION, pkg.version);
  assert.equal(PLUGIN_VERSION, lock.version);
  assert.equal(PLUGIN_VERSION, lock.packages?.[""]?.version);
  assert.equal(isStrictSemver(PLUGIN_VERSION), true, `${PLUGIN_VERSION} must be strict semver`);
  assert.equal(PLUGIN_VERSION_LABEL, `v${PLUGIN_VERSION}`);

  for (const malformed of ["0.2", "v0.2.0", "0.2.0.1", "0.2.0+meta", "0.2.0-", "0.2.0 ", ""]) {
    assert.equal(isStrictSemver(malformed), false, `${JSON.stringify(malformed)} must be rejected`);
  }
});

test("PLUGIN_VERSION mismatch fixtures are detected by direct equality", () => {
  const pkg = readJson<{ version: string }>("package.json");
  const lock = readJson<{ version?: string; packages?: Record<string, { version?: string }> }>("package-lock.json");
  const actual = {
    contract: PLUGIN_VERSION,
    packageJson: pkg.version,
    packageLockRoot: lock.version,
    packageLockPackage: lock.packages?.[""]?.version,
  };
  assert.deepEqual(new Set(Object.values(actual)), new Set([PLUGIN_VERSION]));
  const drifted = { ...actual, packageJson: "0.1.0" };
  assert.notEqual(drifted.packageJson, drifted.contract);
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

test("CHANGELOG documents the current version and preserves the initial release", () => {
  const changelog = read("CHANGELOG.md");
  assert.equal(hasReleaseHeading(changelog, PLUGIN_VERSION), true, `missing heading ## [${PLUGIN_VERSION}]`);
  assert.equal(hasReleaseHeading(changelog, "0.1.0"), true, "missing 0.1.0 release heading");
  assert.equal(hasReleaseHeading("## [0.2.0] - 2026-12-30\n", "0.20.0"), false);
  assert.equal(hasReleaseHeading("### [0.2.0] - 2026-12-30\n", "0.2.0"), false);
  assert.equal(hasReleaseHeading("## [0.2.0\n", "0.2.0"), false);
});

test("version is imported and rendered in all three runtime UI surfaces", () => {
  const settings = read("client/settings-screen.tsx");
  const explorer = read("client/explorer-panel.tsx");
  const adocPanel = read("client/adoc-panel.tsx");
  const contractImport = /import\s*\{[^}]*\bPLUGIN_VERSION\b[^}]*\}\s*from\s*["']\.\.\/shared\/contracts\.ts["']/s;

  for (const [name, source] of [["settings-screen", settings], ["explorer-panel", explorer], ["adoc-panel", adocPanel]] as const) {
    assert.match(source, contractImport, `${name} must import PLUGIN_VERSION from shared/contracts.ts`);
    assert.match(source, /\$\{PLUGIN_VERSION\}/, `${name} must render PLUGIN_VERSION`);
    assert.doesNotMatch(source, /accessibilityLabel="Paseo AsciiDoc version"/, `${name} must include version value in accessibilityLabel`);
    assert.match(source, /accessibilityLabel=\{`Paseo AsciiDoc version \$\{PLUGIN_VERSION\}`\}/, `${name} must announce PLUGIN_VERSION`);
  }

  const settingsLoadingStart = settings.indexOf('settings.status === "loading"');
  const settingsNonReadyStart = settings.indexOf('settings.status !== "ready"');
  const settingsReadyStart = settings.indexOf("const s = settings.values;");
  assert.ok(settingsLoadingStart >= 0 && settingsNonReadyStart > settingsLoadingStart && settingsReadyStart > settingsNonReadyStart);
  const loadingPath = settings.slice(settingsLoadingStart, settingsNonReadyStart);
  const nonReadyPath = settings.slice(settingsNonReadyStart, settingsReadyStart);
  const readyPath = settings.slice(settingsReadyStart);
  assert.match(loadingPath, /\.\.\.pane\b|flex:\s*1/, "settings loading wrapper must preserve panel fill for <Loading />");
  for (const [pathName, slice] of [["loading", loadingPath], ["error/invalid", nonReadyPath], ["ready", readyPath]] as const) {
    assert.match(slice, /\$\{PLUGIN_VERSION\}/, `settings ${pathName} path must display the version`);
  }
  assert.match(nonReadyPath, /settings\.status === "invalid"/);
  assert.match(readyPath, /title="About"/);

  const explorerVersionCount = explorer.match(/\$\{PLUGIN_VERSION\}/g)?.length ?? 0;
  assert.ok(explorerVersionCount >= 2, "explorer must render the version in unavailable and normal states");
  assert.match(explorer.slice(explorer.indexOf("Workspace unavailable")), /\$\{PLUGIN_VERSION\}/);
  assert.match(adocPanel, /styles\.bar[\s\S]*\$\{PLUGIN_VERSION\}/s, "adoc panel must render the version in its status bar");
});

test("client sources stay inside Paseo runtime boundaries", () => {
  const files = clientFiles(join(root, "client"));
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
  assert.match(violationsFor("bad.tsx", 'const el = document.createElement("div");'), /forbidden DOM\/HTML global/);
  assert.match(violationsFor("bad.tsx", 'const w = window.location;'), /forbidden DOM\/HTML global/);
  assert.deepEqual(boundaryViolations("web.ts", 'const el = document.createElement("div");'), []);
  assert.match(violationsFor("web.ts", 'import fs from "node:fs";'), /forbidden Node import node:fs/);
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
