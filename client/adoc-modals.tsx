import { useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { Icon, Modal, ScrollView, Shortcut, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import type { Diagnostic, QuickFix } from "../shared/contracts.ts";
import { parseAsciiDoc } from "../shared/asciidoc-ast.ts";
import { createSuppressFileQuickFix, createSuppressLineQuickFix } from "../shared/asciidoc-inspections.ts";
import {
  applySmartEnter, createAsciiDocTable, createLink, getCompletions, LIVE_TEMPLATES, parseClipboardTable, type TableEditOp,
} from "../shared/asciidoc-editing.ts";
import { errorMessage, insertText, row, stylesFor, wrap, type Theme } from "./ui-helpers.ts";
import { useWorkspaceIndex, type AdocDocument, type Menu } from "./use-adoc-document";

export function ToolbarButton({ theme, label, icon, active = false, disabled = false, onPress, action, compact = false, iconOnly = false }: {
  theme: Theme; label: string; icon?: string; active?: boolean; disabled?: boolean; onPress(): void;
  action?: string; compact?: boolean; iconOnly?: boolean;
}) {
  const c = theme.colors;
  const color = active ? c.accentForeground : c.foreground;
  return <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ selected: active, disabled }}
    onPress={onPress} disabled={disabled} style={({ pressed }) => ({ ...row, borderRadius: 6, paddingHorizontal: iconOnly ? 8 : 10,
      paddingVertical: 8, minHeight: compact ? 40 : 36, backgroundColor: active ? c.accent : pressed ? c.surface1 : c.surface2,
      opacity: disabled ? 0.48 : 1 })}>
    {icon && <Icon name={icon} size={theme.fontSize?.base ?? 14} color={color} />}
    {!(iconOnly && icon) && <Text style={{ color, fontSize: theme.fontSize?.sm ?? 12, fontWeight: "600", flexShrink: 1 }}>{label}</Text>}
    {action && <Shortcut action={action} />}
  </Pressable>;
}

export function SegmentControl<T extends string>({ theme, options, value, onChange, formatLabel }: {
  theme: Theme; options: readonly T[]; value: T; onChange(value: T): void; formatLabel?: (option: T) => string;
}) {
  return <View style={row}>{options.map(option => <ToolbarButton key={option} theme={theme} active={option === value}
    label={formatLabel ? formatLabel(option) : option[0].toUpperCase() + option.slice(1)} onPress={() => onChange(option)} />)}</View>;
}

export function SeverityBadge({ theme, severity }: { theme: Theme; severity: Diagnostic["severity"] }) {
  const error = severity === "error", info = severity === "info";
  const c = theme.colors;
  const color = error ? c.statusDanger : info ? c.accent : c.statusWarning;
  const size = theme.fontSize?.sm ?? 12;
  return <View style={row}>
    <Icon name={error ? "CircleAlert" : info ? "Info" : "TriangleAlert"} size={size} color={color} />
    <Text style={{ color, fontSize: size, fontWeight: "600" }}>{severity.replace("_", " ")}</Text>
  </View>;
}

export function Diagnostics({ theme, issues, warnings, jump, fix, source }: {
  theme: Theme; issues: Diagnostic[]; warnings?: string[]; jump(line: number): void; fix(value: QuickFix): void; source: string;
}) {
  const styles = stylesFor(theme);
  return <ScrollView style={{ maxHeight: "35%", borderTopWidth: 1, borderColor: theme.colors.border }}
    keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 8 }}>
    <Text style={styles.title}>Diagnostics · {issues.length}</Text>
    {!issues.length && !warnings?.length && <Text style={styles.muted}>No issues</Text>}
    {warnings?.map((warning, i) => <Text key={i} style={[styles.text, { color: theme.colors.statusWarning }]}>{warning}</Text>)}
    {issues.map((issue, i) => <View key={`${issue.ruleId}:${issue.line}:${i}`} style={styles.item}>
      <Pressable accessibilityRole="button" onPress={() => jump(issue.line)}>
        <View style={wrap}>
          <SeverityBadge theme={theme} severity={issue.severity} />
          <Text style={styles.muted}>L{issue.line} · {issue.ruleId}</Text>
        </View>
        <Text style={styles.text}>{issue.message}</Text>
      </Pressable>
      <View style={wrap}>
        {issue.quickFixes.map((value, index) => <ToolbarButton key={index} theme={theme} active
          label={`Apply Quick Fix: ${value.title}`} onPress={() => fix(value)} />)}
        <ToolbarButton theme={theme} label="Suppress line" onPress={() => fix(createSuppressLineQuickFix(issue.ruleId, issue.line))} />
        <ToolbarButton theme={theme} label="Suppress file" onPress={() => fix(createSuppressFileQuickFix(issue.ruleId, source))} />
      </View>
    </View>)}
  </ScrollView>;
}

const tableOps: Record<TableEditOp, string> = {
  insertRowAbove: "Insert row above", insertRowBelow: "Insert row below", deleteRow: "Delete row",
  moveRowUp: "Move row up", moveRowDown: "Move row down", insertColumnLeft: "Insert column left",
  insertColumnRight: "Insert column right", deleteColumn: "Delete column", moveColumnLeft: "Move column left",
  moveColumnRight: "Move column right",
};
type ButtonOptions = { icon?: string; action?: string; compact?: boolean; iconOnly?: boolean };
type Controls = {
  editor: AdocDocument;
  theme: Theme;
  styles: ReturnType<typeof stylesFor>;
  busy: boolean;
  button(label: string, handler: () => void | Promise<void>, active?: boolean, disabled?: boolean, options?: ButtonOptions): React.JSX.Element;
  field(name: string, value: string, change: (value: string) => void, multiline?: boolean): React.JSX.Element;
};

function Format({ editor, styles, button }: Controls) {
  return <>
    <Text style={styles.title}>Format selection</Text>
    <View style={wrap}>
      {button("Bold", () => editor.inline("bold"), false, false, { icon: "Bold", action: "asciidoc.bold" })}
      {button("Italic", () => editor.inline("italic"), false, false, { icon: "Italic", action: "asciidoc.italic" })}
      {button("Monospace", () => editor.inline("mono"), false, false, { icon: "Code", action: "asciidoc.mono" })}
      {button("Highlight", () => editor.inline("highlight"), false, false, { icon: "Highlighter", action: "asciidoc.highlight" })}
      {button("Strikethrough", () => editor.inline("strikethrough"), false, false, { icon: "Strikethrough", action: "asciidoc.strike" })}
    </View>
    <View style={wrap}>
      {button("Cycle Heading", editor.title, false, false, { icon: "Heading", action: "asciidoc.title" })}
      {button("Insert Link", () => editor.setMenu("link"), false, false, { icon: "Link", action: "asciidoc.link" })}
    </View>
  </>;
}

function Link({ editor, theme, styles, busy, button, field }: Controls) {
  const { buffer: { source }, selection: { start, end }, apply } = editor;
  const [url, setUrl] = useState("");
  const [label, setLabel] = useState(source.slice(start, end));
  const submit = () => { if (url.trim()) apply(createLink(source, start, end, url, label)); };
  return <>
    <TextInput accessibilityLabel="URL or target" placeholder="URL or target" placeholderTextColor={theme.colors.foregroundMuted}
      value={url} autoCorrect={false} autoCapitalize="none" autoFocus returnKeyType="done" onSubmitEditing={submit}
      onChangeText={setUrl} editable={!busy} style={styles.input} />
    {field("Link label", label, setLabel)}
    {button("Insert link", submit, true, !url.trim())}
  </>;
}

function Table({ editor, styles, button, field }: Controls) {
  const [rows, setRows] = useState("3");
  const [cols, setCols] = useState("2");
  const [header, setHeader] = useState(true);
  const [pasted, setPasted] = useState("");
  const insert = (text: string) => editor.apply(insertText(editor.buffer.source, editor.selection, text));
  return <>
    <Text style={styles.title}>Create table</Text>
    <Text style={styles.muted}>Rows</Text>{field("Rows", rows, setRows)}
    <Text style={styles.muted}>Columns</Text>{field("Columns", cols, setCols)}
    <View style={wrap}>
      {button(header ? "Header: on" : "Header: off", () => setHeader(!header), header)}
      {button("Create table", () => insert(createAsciiDocTable(Number(rows), Number(cols), { hasHeader: header })), true)}
    </View>
    <Text style={styles.title}>Paste CSV, TSV or Markdown table</Text>
    {field("Paste table data", pasted, setPasted, true)}
    {button("Insert pasted table", () => {
      const table = parseClipboardTable(pasted);
      if (!table) throw new Error("Check column counts and delimiters in the pasted data.");
      insert(table);
    }, false, !pasted.trim())}
    <Text style={styles.title}>Edit at cursor</Text>
    <View style={wrap}>{(Object.keys(tableOps) as TableEditOp[]).map(op => button(tableOps[op], () => editor.tableEdit(op)))}</View>
  </>;
}

function SmartEnter({ editor, button }: Controls) {
  const toast = useToast();
  const { start, end } = editor.selection;
  return button("Smart Enter", () => {
    const edit = applySmartEnter(editor.buffer.source, start);
    if (edit) editor.apply(edit);
    else toast.show("No statement to complete at the cursor.");
  }, false, start !== end);
}

function Refactor(controls: Controls) {
  const { editor: { refactor, format, include }, button, field, styles } = controls;
  const [target, setTarget] = useState("");
  return <>
    <SmartEnter {...controls} />
    {button("Reformat Document", format, true, false, { icon: "AlignLeft", action: "asciidoc.reformat" })}
    {button("Admonition → Block", () => refactor("admonition"))}
    {button("Add Section ID", () => refactor("section"))}
    {button("Macro: Positional → Named", () => refactor("positionalToNamed"))}
    {button("Macro: Named → Positional", () => refactor("namedToPositional"))}
    <Text style={styles.title}>Includes</Text>
    <Text style={styles.muted}>Extract creates a new file from the selected lines. Inline keeps the original file.</Text>
    {field("Relative path, e.g. parts/intro.adoc", target, setTarget)}
    <View style={wrap}>
      {button("Extract Include", () => include("extract", target.trim()), false, !target.trim())}
      {button("Inline Include", () => include("inline", ""))}
    </View>
  </>;
}

function Insert(controls: Controls) {
  const { editor, styles, button } = controls;
  const { buffer: { source }, selection, preview: { doc, remote }, filePath, workspacePath, settings, apply } = editor;
  const { index, loading, error } = useWorkspaceIndex(editor.indexKey, workspacePath);
  const [limit, setLimit] = useState(100);
  const completions = useMemo(() => {
    // The index is workspace-relative; includes and xrefs resolve beside the edited file.
    const here = index?.files.find(file => file.filePath === filePath)?.relativePath.split(/[\\/]/).slice(0, -1) ?? [];
    const workspaceFiles = index?.files.map(file => {
      const parts = file.relativePath.split(/[\\/]/);
      let common = 0;
      while (common < here.length && here[common] === parts[common]) common++;
      return "../".repeat(here.length - common) + parts.slice(common).join("/");
    });
    const latest = source === doc.source ? doc : parseAsciiDoc(source, settings.customAttributes);
    return getCompletions(latest, source, selection.start, {
      workspaceFiles, workspaceAnchors: index?.symbols.filter(s => s.kind === "anchor").map(s => s.name),
      workspaceAttributes: [...Object.keys(remote?.attributes ?? {}),
        ...(index?.symbols.filter(s => s.kind === "attribute").map(s => s.name) ?? [])],
    });
  }, [index, filePath, source, doc, selection.start, settings, remote]);
  const matches = completions.filter(item => item.kind !== "template");
  const templates = new Map(completions.filter(item => item.kind === "template").map(item => [item.label, item]));
  return <>
    <SmartEnter {...controls} />
    <Text style={styles.title}>Completions</Text>
    {loading && <Text style={styles.muted}>Loading workspace completions…</Text>}
    {!!error && <Text style={styles.muted}>Workspace completions unavailable: {error}</Text>}
    {!loading && !matches.length && <Text style={styles.muted}>No matches at the cursor</Text>}
    <View style={wrap}>{matches.slice(0, limit).map(item => button(`${item.label} · ${item.detail}`,
      () => apply(insertText(source, selection, item.insertText, item))))}</View>
    {matches.length > limit && button("Show more completions", () => setLimit(n => n + 100))}
    <Text style={styles.title}>Live Templates</Text>
    <View style={wrap}>{LIVE_TEMPLATES.map(item => button(`${item.label} · ${item.detail}`,
      () => apply(insertText(source, selection, item.insertText, templates.get(item.label)))))}</View>
  </>;
}

function Export({ editor: { exportFile }, button, styles }: Controls) {
  return <>
    <Text style={styles.muted}>Export the current draft beside the source file.</Text>
    <View style={wrap}>{(["html", "pdf", "docx"] as const).map(format => button(format.toUpperCase(), () => exportFile(format)))}</View>
    {button("Copy HTML", () => exportFile("copy"))}
  </>;
}

function RunOutput({ editor: { menu, snippet, execute, output }, busy, button, styles }: Controls) {
  if (menu === "output") return <Text selectable style={styles.code}>{output}</Text>;
  return snippet && <>
    <Text style={styles.title}>Review this {snippet.language} snippet before running it.</Text>
    <Text selectable style={styles.code}>{snippet.code}</Text>
    {button(busy ? "Running…" : "Run on host", execute, true)}
  </>;
}

const menus = {
  format: ["Format", Format], link: ["Insert link", Link], table: ["Table", Table], refactor: ["Refactor & Format", Refactor],
  insert: ["Insert / Completions", Insert], export: ["Export", Export], run: ["Run code on host", RunOutput],
  output: ["Snippet output", RunOutput],
} as const;

export function AuthorMenu({ theme, menu, editor }: { theme: Theme; menu: Menu; editor: AdocDocument }) {
  const [title, Content] = menus[menu];
  const [busy, setBusy] = useState(false);
  const styles = stylesFor(theme);
  const toast = useToast();
  const close = () => editor.setMenu(undefined);
  const field: Controls["field"] = (name, value, change, multiline = false) =>
    <TextInput accessibilityLabel={name} placeholder={name} placeholderTextColor={theme.colors.foregroundMuted} value={value}
      autoCorrect={false} autoCapitalize="none" onChangeText={change} editable={!busy} multiline={multiline}
      style={[styles.input, multiline && { minHeight: 90, maxHeight: 200, textAlignVertical: "top" }]} />;
  const button: Controls["button"] = (label, handler, active = false, disabled = false, options = {}) =>
    <ToolbarButton theme={theme} key={label} label={label} active={active} disabled={busy || disabled}
      icon={options.icon} action={options.action} compact={options.compact} iconOnly={options.iconOnly} onPress={async () => {
        setBusy(true);
        try { await handler(); } catch (error) { toast.error(errorMessage(error)); }
        finally { setBusy(false); }
      }} />;
  return <Modal title={title} open onOpenChange={open => { if (!open && !busy) close(); }}>
    <Modal.Content>
      <View style={{ ...row, justifyContent: "flex-end" }}>
        {button("Close", close, false, false, { icon: "X", compact: true })}
      </View>
      <Content editor={editor} theme={theme} styles={styles} busy={busy} field={field} button={button} />
      {button("Close", close)}
    </Modal.Content>
  </Modal>;
}
