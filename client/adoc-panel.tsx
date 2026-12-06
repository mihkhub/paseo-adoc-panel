import { type PluginFilePanelProps, useFileText } from "@getpaseo/plugin/client";
import { Markdown, Loading } from "@getpaseo/plugin/client/ui";
import downdoc from "downdoc";
import { useMemo } from "react";
import { ScrollView, Text, View } from "react-native";

/**
 * AsciiDoc file panel: converts the AsciiDoc to Markdown with downdoc, then renders
 * the Markdown through Paseo's own Markdown renderer (the same engine and theme the
 * built-in Markdown panel uses), so the document shows up as Paseo renders prose.
 */
export function AdocPanel({ file, theme }: PluginFilePanelProps) {
  const text = useFileText(file);

  const converted = useMemo((): { markdown: string } | { error: string } | null => {
    if (text.status !== "ready") return null;
    try {
      // downdoc expects LF endings; normalize CRLF first.
      const normalized = text.text.replace(/\r\n/g, "\n");
      return { markdown: downdoc(normalized) };
    } catch (cause) {
      return { error: cause instanceof Error ? cause.message : String(cause) };
    }
  }, [text]);

  if (text.status === "error") {
    return (
      <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 24 }}>
        <Text style={{ color: theme.colors.statusDanger, textAlign: "center" }}>
          {text.error.message}
        </Text>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11, marginTop: 8 }}>
          {file.path}
        </Text>
      </View>
    );
  }

  if (text.status !== "ready" || converted === null) return <Loading />;

  if ("error" in converted) {
    return (
      <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 24 }}>
        <Text style={{ color: theme.colors.statusDanger, textAlign: "center" }}>
          AsciiDoc → Markdown conversion failed
        </Text>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, marginTop: 8, textAlign: "center" }}>
          {converted.error}
        </Text>
      </View>
    );
  }

  return (
    <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 16 }} showsVerticalScrollIndicator>
      <Markdown>{converted.markdown}</Markdown>
    </ScrollView>
  );
}
