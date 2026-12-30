import type { PluginActionContribution, PluginClientContext, PluginWorkspaceLayout } from "@getpaseo/plugin/client";
import { AdocPanel } from "./client/adoc-panel.tsx";
import { AsciiDocExplorerPanel, explorerParams } from "./client/explorer-panel.tsx";
import { AsciiDocSettingsScreen } from "./client/settings-screen.tsx";
import { toggleActions } from "./client/ui-helpers.ts";
import {
  ASCIIDOC_EXPLORER_PANEL_ID, ASCIIDOC_FILE_EXTENSIONS, ASCIIDOC_FILE_PANEL_ID, ASCIIDOC_FILENAMES, ASCIIDOC_SETTINGS_ID,
} from "./shared/contracts.ts";

const editorActions = [
  ["asciidoc.bold", "Bold", "Bold", "Mod+B"],
  ["asciidoc.italic", "Italic", "Italic", "Mod+I"],
  ["asciidoc.mono", "Monospace", "Code", "Mod+Shift+M"],
  ["asciidoc.highlight", "Highlight", "Highlighter", "Mod+Shift+H"],
  ["asciidoc.strike", "Strikethrough", "Strikethrough", "Mod+Shift+X"],
  ["asciidoc.title", "Cycle heading", "Heading", "Mod+Alt+H"],
  ["asciidoc.link", "Insert link", "Link", "Mod+Alt+K"],
  ["asciidoc.reformat", "Reformat document", "AlignLeft", "Mod+Alt+L"],
  ["asciidoc.save", "Save", "Save", "Mod+S"],
  ["asciidoc.layout.editor", "Editor only", "FilePen", "Mod+Alt+1"],
  ["asciidoc.layout.split", "Split editor and preview", "Columns2", "Mod+Alt+2"],
  ["asciidoc.layout.preview", "Preview only", "Eye", "Mod+Alt+3"],
  [toggleActions["asciidoc.toggleOutline"], "Toggle outline", "ListTree", "Mod+Alt+O"],
  [toggleActions["asciidoc.toggleDiagnostics"], "Toggle diagnostics", "TriangleAlert", "Mod+Alt+D"],
] as const;

function explorer(layout: PluginWorkspaceLayout, convert?: string) {
  layout.open({ panelId: ASCIIDOC_EXPLORER_PANEL_ID, params: convert === undefined ? {} : { convert } });
}

export default function contribute(client: PluginClientContext) {
  const removers = [
    client.addFilePanel({
      id: ASCIIDOC_FILE_PANEL_ID, title: "AsciiDoc", icon: "FileType",
      files: { extensions: [...ASCIIDOC_FILE_EXTENSIONS], filenames: [...ASCIIDOC_FILENAMES] }, Component: AdocPanel,
    }),
    client.addWorkspacePanel({
      id: ASCIIDOC_EXPLORER_PANEL_ID, title: "AsciiDoc Explorer", icon: "BookOpen", locations: ["workspace", "explorer"],
      params: explorerParams, Component: AsciiDocExplorerPanel,
    }),
    client.addSettingsScreen({ id: ASCIIDOC_SETTINGS_ID, title: "AsciiDoc", icon: "Settings", Component: AsciiDocSettingsScreen }),
  ];
  function action(contribution: PluginActionContribution, combo: string, scoped = false) {
    const { id } = contribution;
    removers.push(client.addAction(contribution),
      client.addKeybinding({ action: id, combo, ...(scoped && { when: { scope: "asciidoc-editor" } }) }),
      client.addCommandCenterItem({ id: id.replaceAll(".", "-"), action: id, keywords: ["AsciiDoc", "adoc"] }));
  }
  for (const [id, label, icon, combo] of editorActions) {
    action({ id, title: `AsciiDoc: ${label}`, icon, context: "workspace" }, combo, true);
  }
  action({ id: "asciidoc.explorer", title: "Open AsciiDoc Explorer", icon: "BookOpen", context: "workspace",
    run: ({ workspaceLayout }) => explorer(workspaceLayout) }, "Mod+Alt+Shift+E");
  action({ id: "asciidoc.settings", title: "AsciiDoc settings", icon: "Settings", context: "global",
    run: ({ openSettings }) => openSettings(ASCIIDOC_SETTINGS_ID) }, "Mod+Alt+Shift+A");
  action({ id: "asciidoc.convert", title: "Convert Markdown → AsciiDoc", icon: "FileOutput", context: "workspace",
    run: ({ workspaceLayout }) => explorer(workspaceLayout, "") }, "Mod+Alt+Shift+M");
  removers.push(client.addSlashCommand({
    name: "asciidoc", context: "workspace", description: "Index AsciiDoc, open settings or convert Markdown",
    argumentHint: "index | settings | convert [path.md]",
    onSubmit({ args, workspaceLayout, openSettings }) {
      const [task] = args.trim().split(/\s+/, 1);
      if (task === "settings") return openSettings(ASCIIDOC_SETTINGS_ID);
      if (!task || task === "index") return explorer(workspaceLayout);
      if (task === "convert") return explorer(workspaceLayout, args.trim().slice(task.length).trim().replace(/^(["'])(.*)\1$/, "$2"));
      throw new Error("Usage: /asciidoc index | settings | convert [path.md]");
    },
  }));
  return async () => {
    const results = await Promise.allSettled(removers.reverse().map(async remove => remove()));
    const failed = results.find(result => result.status === "rejected");
    if (failed) throw failed.reason;
  };
}
