import type { PluginClientContext } from "@getpaseo/plugin/client";
import { AdocPanel } from "./client/adoc-panel";

export default function contribute(client: PluginClientContext) {
  client.addFilePanel({
    id: "asciidoc",
    title: "AsciiDoc",
    icon: "FileType",
    files: { extensions: ["adoc", "asciidoc", "asc"] },
    Component: AdocPanel,
  });
  return () => {};
}
