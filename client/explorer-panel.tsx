import { useLayoutEffect, useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { useRpc, useWorkspace, useWorkspaceLayout, type PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { copyText, FlatList, Icon, Loading, Modal, ScrollView, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { z } from "zod";
import { PLUGIN_VERSION, PLUGIN_VERSION_LABEL, asciidocConvertMarkdownRpc, type Diagnostic } from "../shared/contracts.ts";
import { SegmentControl, SeverityBadge, ToolbarButton } from "./adoc-modals.tsx";
import { useWorkspaceIndex } from "./use-adoc-document";
import {
  conversionTarget, createRequestGate, defaultConvertOutputPath, errorMessage, formatTabCountLabel, formatVersionDiagnostic,
  indexWarning, invalidateWorkspaceIndex, openFile, pane, row, stylesFor, workspaceIndexKey, wrap,
  type ConversionOverride, type Theme, type WorkspaceIndex,
} from "./ui-helpers.ts";

export const explorerParams = z.object({ convert: z.string().optional() });
const tabs = ["Files", "Symbols", "Diagnostics", "Antora", "TODOs"] as const;
type Tab = typeof tabs[number];
type Entry = { title: string; detail: string; path?: string; line?: number; severity?: Diagnostic["severity"] };
const explorerTabSchema = z.object({
  tab: z.enum(tabs).default("Files"),
  query: z.string().default(""),
});
const defaultExplorerTab = { tab: "Files" as Tab, query: "" };

function entries(index: WorkspaceIndex, tab: Tab): Entry[] {
  switch (tab) {
    case "Files": return index.files.map(file => ({
      title: file.title || file.relativePath, path: file.filePath,
      detail: `${file.relativePath} · ${file.sectionCount} sections · ${file.diagnosticCount} issues${file.isAntora ? " · Antora" : ""}`,
    }));
    case "Diagnostics": return index.diagnostics.map(issue => ({
      title: issue.message, detail: `${issue.ruleId} · ${issue.filePath ?? ""}:${issue.line}`,
      path: issue.filePath, line: issue.line, severity: issue.severity,
    }));
    case "Symbols": case "TODOs": return (tab === "TODOs" ? index.todos : index.symbols.filter(item => item.kind !== "todo"))
      .map(item => ({ title: [item.name, item.detail].filter(Boolean).join(" · "),
        detail: `${item.kind} · ${item.filePath}:${item.line}`, path: item.filePath, line: item.line }));
    case "Antora": return [
      ...index.antoraComponents.map(component => ({
        title: `${component.title || component.name} · ${component.version}`,
        detail: `${component.name} · Modules: ${component.modules.join(", ") || "None"}\n${component.antoraYmlPath}`,
        path: component.antoraYmlPath,
      })),
      ...index.playbooks.map(path => ({ title: "Playbook", detail: path, path })),
    ];
  }
}

function hostPath(directory: string, path: string) {
  return /^(?:[a-z]:[\\/]|[\\/])/i.test(path) ? path : `${directory.replace(/[\\/]$/, "")}/${path}`;
}

function ConvertDialog({ theme, directory, indexKey, initialPath, onClose, onSaved }: {
  theme: Theme; directory: string; indexKey: string; initialPath: string; onClose(): void; onSaved(path: string): void;
}) {
  const convert = useRpc(asciidocConvertMarkdownRpc);
  const toast = useToast();
  const styles = stylesFor(theme);
  const [mode, setMode] = useState<"File" | "Paste">("File");
  const [path, setPath] = useState(initialPath);
  const [source, setSource] = useState("");
  const [output, setOutput] = useState("");
  const [result, setResult] = useState<z.output<typeof asciidocConvertMarkdownRpc.output>>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [requests] = useState(createRequestGate);
  useLayoutEffect(() => requests.invalidate, [requests]);
  const pasted = mode === "Paste";
  const outputPlaceholder = defaultConvertOutputPath(path, pasted) || (pasted ? "pasted.adoc" : "Same name with .adoc extension");
  async function run(writeFile: boolean) {
    const current = requests.begin();
    setBusy(true);
    setError(undefined);
    try {
      // For pasted input the RPC uses the source path's directory as its save root;
      // `source` supplies the bytes, so it never reads this virtual filename.
      const next = await convert({
        filePath: hostPath(directory, pasted ? "pasted.md" : path.trim()),
        ...(pasted && { source }), writeFile, ...(output.trim() && { outputPath: output.trim() }),
      });
      if (next.outputPath) invalidateWorkspaceIndex(indexKey);
      if (!current()) return;
      setResult(next);
      setError(undefined);
      if (next.outputPath) {
        toast.show(`Saved ${next.outputPath}`, { variant: "success" });
        onSaved(next.outputPath);
      }
    } catch (reason) {
      if (!current()) return;
      const message = errorMessage(reason);
      setError(message);
      toast.error(message);
    }
    finally { if (current()) setBusy(false); }
  }
  return <Modal open title="Convert Markdown → AsciiDoc" onOpenChange={open => { if (!open && !busy) onClose(); }}>
    <Modal.Content>
      <View style={wrap}>
        {(["File", "Paste"] as const).map(option => <ToolbarButton key={option} theme={theme}
          label={option} active={mode === option} disabled={busy}
          onPress={() => { setMode(option); setResult(undefined); setError(undefined); }} />)}
        {!busy && <ToolbarButton theme={theme} label="Close" icon="X" onPress={onClose} />}
      </View>
      {!!error && <View style={{ padding: 8, borderRadius: 6, borderWidth: 1, borderColor: theme.colors.statusDanger,
        backgroundColor: theme.colors.surface1 }}>
        <Text selectable style={[styles.text, { color: theme.colors.statusDanger }]}>{error}</Text>
      </View>}
      <TextInput key={mode} autoFocus accessibilityLabel={pasted ? "Markdown text" : "Markdown file path"}
        placeholder={pasted ? "Paste Markdown" : "docs/guide.md"} placeholderTextColor={theme.colors.foregroundMuted}
        autoCapitalize="none" autoCorrect={false} editable={!busy} multiline={pasted} value={pasted ? source : path}
        style={[styles.input, pasted && { minHeight: 100, maxHeight: 220, textAlignVertical: "top" }]}
        onChangeText={value => { (pasted ? setSource : setPath)(value); setResult(undefined); setError(undefined); }} />
      <ToolbarButton theme={theme} label={busy ? "Converting…" : "Preview conversion"} icon="FileOutput"
        disabled={busy || !(pasted ? source : path).trim()} onPress={() => run(false)} />
      {result && <>
        {result.warnings.map((warning, i) => <Text key={i} style={[styles.text, { color: theme.colors.statusWarning }]}>{warning}</Text>)}
        <Text style={styles.title}>AsciiDoc preview</Text>
        <Text selectable style={styles.code}>{result.asciidoc}</Text>
        <Text style={styles.muted}>Save relative to the {pasted ? "workspace" : "Markdown file"}. Existing files are not replaced.</Text>
        <TextInput accessibilityLabel="Output file" placeholder={outputPlaceholder}
          placeholderTextColor={theme.colors.foregroundMuted} style={styles.input} editable={!busy} autoCapitalize="none"
          autoCorrect={false} value={output} onChangeText={setOutput} />
        <View style={wrap}>
          <ToolbarButton theme={theme} label="Copy" icon="Copy" onPress={async () => {
            try { await copyText(result.asciidoc); toast.show("Copied AsciiDoc"); }
            catch (reason) { toast.error(errorMessage(reason)); }
          }} />
          <ToolbarButton theme={theme} active label="Save .adoc" icon="Save" disabled={busy} onPress={() => run(true)} />
        </View>
      </>}
    </Modal.Content>
  </Modal>;
}

export function AsciiDocExplorerPanel({ theme, host, layout, workspaceId, params, revision, tab, onOpenSettings }: PluginWorkspacePanelProps<z.infer<typeof explorerParams>> & { onOpenSettings?: () => void }) {
  const workspace = useWorkspace(workspaceId, w => ({ name: w.name, directory: w.directory }));
  const directory = workspace?.directory;
  const workspaceLayout = useWorkspaceLayout(workspaceId);
  const indexKey = workspaceIndexKey(host.id, directory);
  const { index, loading, error } = useWorkspaceIndex(indexKey, directory, revision);
  const toast = useToast();
  const styles = stylesFor(theme);
  const saved = explorerTabSchema.safeParse(tab.state).data ?? defaultExplorerTab;
  const activeTab = saved.tab;
  const query = saved.query;
  const updateView = (patch: Partial<{ tab: Tab; query: string }>) => tab.setState({ tab: activeTab, query, ...patch });
  const setTab = (next: Tab) => updateView({ tab: next });
  const setQuery = (next: string) => updateView({ query: next });
  const [override, setOverride] = useState<ConversionOverride>();
  const convert = conversionTarget(params.convert, revision, override);
  const setConvert = (path?: string) => setOverride({ revision, requested: params.convert, path });
  const warning = indexWarning(index);
  const counts = useMemo(() => {
    const next = {} as Record<Tab, number>;
    for (const option of tabs) next[option] = index ? entries(index, option).length : 0;
    return next;
  }, [index]);
  const all = useMemo(() => index ? entries(index, activeTab) : [], [index, activeTab]);
  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return !needle ? all : all.filter(item => `${item.title} ${item.detail} ${item.severity ?? ""}`.toLowerCase().includes(needle));
  }, [all, query]);
  const footer = { ...row, paddingTop: 6, borderTopWidth: 1, borderTopColor: theme.colors.border } as const;
  async function copyVersion() {
    try {
      await copyText(formatVersionDiagnostic(host.label, layout.platform));
      toast.show("Copied plugin version info");
    } catch (reason) { toast.error(errorMessage(reason)); }
  }
  function open(path: string, line?: number) {
    try { openFile(workspaceLayout, path, line); }
    catch (reason) { toast.error(errorMessage(reason)); }
  }
  if (!directory || !indexKey) return <View style={{ ...pane, backgroundColor: theme.colors.surface0, padding: layout.compact ? 8 : 12, gap: 8 }}>
    <Text style={styles.muted}>Workspace unavailable.</Text>
    <View style={{ flex: 1 }} />
    <View style={footer}>
      <Pressable accessibilityRole="button" accessibilityLabel={`Paseo AsciiDoc version ${PLUGIN_VERSION}`}
        onPress={() => { void copyVersion(); }} style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1 })}>
        <Text style={styles.versionBadge}>{`Paseo AsciiDoc ${PLUGIN_VERSION_LABEL}`}</Text>
      </Pressable>
      {onOpenSettings && <ToolbarButton theme={theme} label="Settings" icon="Settings" iconOnly compact onPress={onOpenSettings} />}
    </View>
  </View>;
  return <View style={{ ...pane, backgroundColor: theme.colors.surface0, padding: layout.compact ? 8 : 12, gap: 8 }}>
    <View style={row}>
      <Text numberOfLines={1} style={[styles.title, { flex: 1 }]}>{workspace.name}</Text>
      <ToolbarButton theme={theme} icon="RefreshCw" disabled={loading} label={loading ? "Indexing…" : "Refresh"}
        iconOnly={layout.compact} compact={layout.compact} onPress={() => invalidateWorkspaceIndex(indexKey)} />
      {onOpenSettings && <ToolbarButton theme={theme} icon="Settings" label="Settings" iconOnly compact onPress={onOpenSettings} />}
    </View>
    <ToolbarButton theme={theme} label="Convert Markdown → AsciiDoc" icon="FileOutput" onPress={() => setConvert("")} />
    <View style={row}>
      <TextInput accessibilityLabel="Search workspace index" style={[styles.input, { flex: 1 }]} value={query} onChangeText={setQuery}
        autoCapitalize="none" autoCorrect={false} placeholder="Filter results…" placeholderTextColor={theme.colors.foregroundMuted} />
      {!!query && <Pressable accessibilityRole="button" accessibilityLabel="Clear search" onPress={() => setQuery("")}
        style={({ pressed }) => ({ padding: 8, borderRadius: 6, backgroundColor: pressed ? theme.colors.surface1 : theme.colors.surface2 })}>
        <Icon name="X" size={theme.fontSize?.base ?? 14} color={theme.colors.foreground} />
      </Pressable>}
    </View>
    {!!index && !!query.trim() && <Text style={styles.muted}>{`Showing ${visible.length} of ${all.length}`}</Text>}
    <ScrollView horizontal style={{ flexGrow: 0, flexShrink: 0 }} contentContainerStyle={row}>
      <SegmentControl<Tab> theme={theme} options={tabs} value={activeTab} onChange={setTab}
        formatLabel={option => formatTabCountLabel(option, counts[option])} />
    </ScrollView>
    {!!warning && <Text selectable style={[styles.muted, { color: theme.colors.statusWarning }]}>{warning}</Text>}
    {!!error && <Text selectable style={[styles.text, { color: theme.colors.statusDanger }]}>{error}</Text>}
    {loading && !index ? <Loading /> : <FlatList key={activeTab} style={pane} data={visible} keyboardShouldPersistTaps="handled"
      keyExtractor={(item, i) => `${item.path}:${item.line}:${i}`}
      ListEmptyComponent={<Text style={styles.muted}>{query.trim() ? "No matches" : `No ${activeTab} entries`}</Text>}
      renderItem={({ item }) => <Pressable accessibilityRole="button" disabled={!item.path}
        onPress={() => item.path && open(item.path, item.line)}
        style={({ pressed }) => [styles.item, pressed && { backgroundColor: theme.colors.surface2 }]}>
        {item.severity && <SeverityBadge theme={theme} severity={item.severity} />}
        <Text style={styles.title}>{item.title}</Text><Text style={styles.muted}>{item.detail}</Text>
      </Pressable>} />}
    <View style={footer}>
      <Pressable accessibilityRole="button" accessibilityLabel={`Paseo AsciiDoc version ${PLUGIN_VERSION}`}
        onPress={() => { void copyVersion(); }} style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1 })}>
        <Text style={styles.versionBadge}>{`Paseo AsciiDoc ${PLUGIN_VERSION_LABEL}`}</Text>
      </Pressable>
      {onOpenSettings && <ToolbarButton theme={theme} label="Settings" icon="Settings" iconOnly compact onPress={onOpenSettings} />}
    </View>
    {convert !== undefined && <ConvertDialog key={JSON.stringify([indexKey, revision, convert])} theme={theme} indexKey={indexKey}
      initialPath={convert} directory={directory} onClose={() => setConvert()} onSaved={path => { setConvert(); open(path); }} />}
  </View>;
}
