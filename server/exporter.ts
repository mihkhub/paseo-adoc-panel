import { execCommand } from "@getpaseo/plugin/server";
import { lstat, mkdir, mkdtemp, realpath, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, extname, join, relative, resolve, sep } from "node:path";
import type { ExportFormat } from "../shared/contracts.ts";
import { isWithin } from "./config-antora.ts";

interface ExportInput {
  filePath: string;
  workspacePath?: string;
  html: string;
  source: string;
  format: ExportFormat;
  outputPath?: string;
  previewOnly?: boolean;
  requiredIncludeErrors?: string[];
}

interface ExportResult {
  ok: boolean;
  format: ExportFormat;
  outputPath?: string;
  backendUsed: string;
  htmlPreview?: string;
  message: string;
}

function standalone(html: string) {
  if (/^\s*(?:<!doctype\s+html\b|<html\b)/i.test(html)) return html;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>AsciiDoc</title><style>
body{font:16px/1.55 system-ui,sans-serif;margin:auto;max-width:56rem;padding:2rem;overflow-wrap:anywhere}
pre{white-space:pre-wrap}img,svg{max-width:100%}table{border-collapse:collapse}td,th{border:1px solid #aaa;padding:.4rem}
@media print{body{font-size:11pt;padding:0}h1,h2,h3,h4{break-after:avoid}pre,tr,figure{break-inside:avoid}}
</style></head><body>${html}</body></html>`;
}

async function existing(path: string) {
  return lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return undefined;
  });
}

export async function ensureConfinedOutputParent(workspacePath: string, outputPath: string) {
  const workspace = resolve(workspacePath);
  const target = resolve(workspace, outputPath);
  if (!isWithin(workspace, target) || target === workspace) throw new Error("Output path is outside the workspace");
  let dir = await realpath(workspace);
  // Create one directory at a time, so recursive mkdir never follows an
  // unchecked symlink into another tree, even for a not-yet-existing path.
  for (const part of relative(workspace, dirname(target)).split(sep).filter(Boolean)) {
    dir = join(dir, part);
    try { await mkdir(dir); } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      if (!(await lstat(dir)).isDirectory()) throw new Error("Output directory cannot be a symlink or file");
    }
  }
  return join(dir, basename(target));
}

async function destination(workspace: string, target: string, filePath: string) {
  const output = await ensureConfinedOutputParent(workspace, target);
  const info = await existing(output);
  if (info && !info.isFile()) throw new Error("Output path cannot be a symlink or directory");
  if (target === filePath || output === await realpath(filePath).catch(() => filePath)) throw new Error("Cannot overwrite the source document");
  return output;
}

const outputLimit = 64 * 1024;
const commandOptions = { shell: false, maxBuffer: outputLimit, killSignal: "SIGKILL" as const };

async function installed(command: string) {
  try {
    await execCommand(command, ["--version"], { ...commandOptions, timeout: 5000 });
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

export async function exportAsciiDoc(input: ExportInput): Promise<ExportResult> {
  const { format } = input;
  const filePath = resolve(input.filePath);
  const workspace = resolve(input.workspacePath ?? dirname(filePath));
  const defaultName = basename(filePath, extname(filePath)) + `.${format}`;
  const target = input.outputPath ? resolve(workspace, input.outputPath) : join(dirname(filePath), defaultName);
  let backendUsed = "paseo-ts-html5";
  if (input.requiredIncludeErrors?.length) {
    return { ok: false, format, backendUsed: "none", message: input.requiredIncludeErrors.join("\n") };
  }
  if (input.previewOnly) {
    return { ok: true, format, backendUsed, htmlPreview: standalone(input.html), message: "Standalone HTML preview" };
  }
  try {
    let outputPath = await destination(workspace, target, filePath);
    if (format === "pdf" && await installed("asciidoctor-pdf")) backendUsed = "asciidoctor-pdf";
    else if (format !== "html") {
      if (await installed("pandoc")) backendUsed = "pandoc";
      else if (format === "docx") {
        return { ok: false, format, backendUsed: "none", message: "DOCX export requires pandoc. Install pandoc and retry." };
      } else {
        const name = basename(target, extname(target)) + ".print.html";
        outputPath = await destination(workspace, join(dirname(target), name), filePath);
      }
    }
    // Publish via same-filesystem rename: a converter failure leaves an
    // existing document intact and a destination hard link is never followed.
    const temp = await mkdtemp(join(dirname(outputPath), ".asciidoc-export-"));
    try {
      const html = standalone(input.html);
      const result = join(temp, `result.${format}`);
      const options = { ...commandOptions, timeout: 30000, cwd: temp };
      if (backendUsed === "paseo-ts-html5") {
        await writeFile(result, html, "utf8");
      } else if (backendUsed === "asciidoctor-pdf") {
        const source = join(temp, "source.adoc");
        await writeFile(source, input.source, "utf8");
        await execCommand("asciidoctor-pdf", ["-S", "secure", "-o", result, source], options);
      } else {
        const source = join(temp, "source.html");
        await writeFile(source, html, "utf8");
        await execCommand("pandoc", ["--sandbox", "--from=html", `--to=${format}`, "--output", result, source], options);
      }
      await rename(result, outputPath);
      const fallback = format === "pdf" && backendUsed === "paseo-ts-html5";
      const message = fallback
        ? "Neither asciidoctor-pdf nor pandoc is installed. Open the print-ready HTML in a browser and choose Print → Save as PDF."
        : `Exported ${format.toUpperCase()} to ${outputPath}`;
      return { ok: true, format, outputPath, backendUsed, message, htmlPreview: backendUsed === "paseo-ts-html5" ? html : undefined };
    } finally { await rm(temp, { recursive: true, force: true }); }
  } catch (error) {
    return { ok: false, format, backendUsed, message: error instanceof Error ? error.message : String(error) };
  }
}

interface SnippetInput {
  filePath: string;
  workspacePath?: string;
  language: string;
  code: string;
  enableCodeExecution: boolean;
  timeoutMs?: number;
}

interface SnippetResult {
  ok: boolean;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  durationMs: number;
  error?: string;
}

function interpreter(language: string) {
  switch (language.trim().toLowerCase()) {
    case "bash": case "sh": return { command: "bash", ext: "sh" };
    case "javascript": case "js": return { command: "node", ext: "js" };
    case "typescript": case "ts": return { command: "node", ext: "ts" };
    case "python": case "py": return { command: "python3", ext: "py" };
    case "ruby": case "rb": return { command: "ruby", ext: "rb" };
    case "go": return { command: "go", ext: "go" };
  }
}

function cappedOutput(stdout = "", stderr = "") {
  // execFile's maxBuffer is per stream. Bound the combined UTF-8 payload too.
  function cap(text: string, limit: number) {
    const bytes = Buffer.from(text);
    if (bytes.length <= limit) return text;
    while (limit && (bytes[limit] & 0xc0) === 0x80) limit--;
    return bytes.toString("utf8", 0, limit);
  }
  stdout = cap(stdout, outputLimit);
  return { stdout, stderr: cap(stderr, outputLimit - Buffer.byteLength(stdout)) };
}

export async function runCodeSnippet(input: SnippetInput): Promise<SnippetResult> {
  const start = Date.now();
  const fail = (error: string): SnippetResult => ({
    ok: false, exitCode: null, stdout: "", stderr: "", durationMs: Date.now() - start, error,
  });
  if (input.enableCodeExecution !== true) return fail("Code execution is disabled in AsciiDoc settings");
  const runner = interpreter(input.language);
  if (!runner) return fail(`Unsupported code language: ${input.language}`);
  const timeout = Number.isFinite(input.timeoutMs) ? Math.min(30000, Math.max(1000, Math.trunc(input.timeoutMs!))) : 10000;
  try {
    const temp = await mkdtemp(join(tmpdir(), "paseo-asciidoc-"));
    try {
      const path = join(temp, `snippet.${runner.ext}`);
      await writeFile(path, input.code, { mode: 0o600, flag: "wx" });
      const args = runner.command === "go" ? ["run", path] : [path];
      const cwd = resolve(input.workspacePath ?? dirname(input.filePath));
      const { stdout, stderr } = await execCommand(runner.command, args, { ...commandOptions, timeout, cwd });
      return { ok: true, exitCode: 0, ...cappedOutput(stdout, stderr), durationMs: Date.now() - start };
    } finally { await rm(temp, { recursive: true, force: true }); }
  } catch (error) {
    const failure = error as Error & { code?: number | string; stdout?: string; stderr?: string; killed?: boolean };
    const message = failure.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" ? "Snippet output exceeded 64 KB"
      : failure.killed ? `Snippet timed out after ${timeout} ms` : failure.message.split("\n", 1)[0];
    return { ...fail(message), exitCode: typeof failure.code === "number" ? failure.code : null,
      ...cappedOutput(failure.stdout, failure.stderr) };
  }
}
