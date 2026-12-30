import { defineAgentTool, type PluginServerContext } from "@getpaseo/plugin/server";
import { z } from "zod";
import {
  asciidocConvertMarkdownRpc, asciidocExportRpc, asciidocIndexWorkspaceRpc, asciidocRefactorIncludeRpc,
  asciidocRenderPreviewRpc, asciidocResolveTargetRpc, asciidocRunSnippetRpc, asciidocSettings,
} from "./shared/contracts.ts";
import {
  analyzeAgentFile, handleConvertMarkdown, handleExport, handleIndexWorkspace, handleRefactorInclude,
  handleRenderPreview, handleResolveTarget, handleRunSnippet, readWorkspaceFile,
} from "./server/handlers.ts";

const documentInput = z.object({ filePath: z.string().min(1).describe("AsciiDoc file inside the agent's working directory") });

export default function contribute(server: PluginServerContext) {
  const settings = server.registerSettings(asciidocSettings);
  server.handle(asciidocRenderPreviewRpc, input => handleRenderPreview(input, settings));
  server.handle(asciidocIndexWorkspaceRpc, input => handleIndexWorkspace(input, settings));
  server.handle(asciidocExportRpc, input => handleExport(input, settings));
  server.handle(asciidocConvertMarkdownRpc, handleConvertMarkdown);
  server.handle(asciidocRefactorIncludeRpc, input => handleRefactorInclude(input, settings));
  server.handle(asciidocRunSnippetRpc, input => handleRunSnippet(input, settings));
  server.handle(asciidocResolveTargetRpc, input => handleResolveTarget(input, settings));

  const tools = [
    defineAgentTool({
      name: "asciidoc_inspect",
      description: "Run all 19 AsciiDoc inspections on a workspace file. Returns diagnostics with source locations and suggested quick fixes.",
      input: documentInput,
      async execute({ filePath }, { agent, signal }) {
        const result = await analyzeAgentFile({ filePath, workspacePath: agent.cwd }, true, settings, signal);
        return { structuredContent: result, text: JSON.stringify(result) };
      },
    }),
    defineAgentTool({
      name: "asciidoc_outline",
      description: "Read an AsciiDoc file's section and block outline, attributes and Antora context.",
      input: documentInput,
      async execute({ filePath }, { agent, signal }) {
        const result = await analyzeAgentFile({ filePath, workspacePath: agent.cwd }, false, settings, signal);
        return { structuredContent: result, text: JSON.stringify(result) };
      },
    }),
    defineAgentTool({
      name: "asciidoc_convert_markdown",
      description: "Convert Markdown source or a .md file in the working directory to AsciiDoc without modifying files.",
      input: z.object({ source: z.string().optional(), filePath: z.string().regex(/\.(md|markdown)$/i).optional() }),
      async execute({ source, filePath }, { agent, signal }) {
        if (source === undefined && filePath) source = await readWorkspaceFile({ filePath, workspacePath: agent.cwd }, signal);
        const result = await handleConvertMarkdown({ source });
        return { structuredContent: result, text: result.asciidoc };
      },
    }),
  ];
  // Paseo owns RPC and settings registrations; addHook returns its remover.
  return server.addHook("agent.open.before", async ({ request }) => {
    if (!request.capabilities.tools) return;
    const enabled = tools.filter(tool => !request.capabilities.disabledTools.includes(tool.name));
    return { ...request, tools: [...request.tools, ...enabled] };
  });
}
