import { type PluginFilePanelProps, useFileText } from "@getpaseo/plugin/client";
import { Markdown, Loading } from "@getpaseo/plugin/client/ui";
import downdoc from "downdoc";
import { useMemo, useState } from "react";
import { ScrollView, Text, TouchableOpacity, View } from "react-native";

type PanelView = "preview" | "source";

/** Reads the persisted view (`{ view: "preview" | "source" }`) from the tab, defaulting to Preview. */
function readView(state: unknown): PanelView {
  if (state !== null && typeof state === "object" && !Array.isArray(state)) {
    const v = (state as Record<string, unknown>).view;
    if (v === "preview" || v === "source") return v;
  }
  return "preview";
}

/**
 * AsciiDoc file panel: converts the AsciiDoc to Markdown with downdoc, then renders
 * the Markdown through Paseo's own Markdown renderer (the same engine and theme the
 * built-in Markdown panel uses), so the document shows up as Paseo renders prose.
 *
 * Toggles between a Preview of the converted Markdown and the raw Source, like the
 * built-in Markdown panel. The choice persists on the tab.
 */
export function AdocPanel({ file, theme, tab }: PluginFilePanelProps) {
  const text = useFileText(file);
  const [view, setView] = useState<PanelView>(() => readView(tab.state));

  const switchView = (next: PanelView) => {
    setView(next);
    tab.setState({ view: next });
  };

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

  const conversionError = "error" in converted ? converted.error : null;
  const markdown = conversionError !== null ? null : (converted as { markdown: string }).markdown;

  return (
    <View style={{ flex: 1 }}>
      <View
        style={{
          flexDirection: "row",
          justifyContent: "flex-end",
          alignItems: "center",
          paddingHorizontal: 16,
          paddingTop: 12,
          paddingBottom: 8,
        }}
      >
        <View
          style={{
            flexDirection: "row",
            borderWidth: 1,
            borderColor: theme.colors.border,
            borderRadius: 8,
            overflow: "hidden",
            backgroundColor: theme.colors.surface1,
          }}
        >
          {(["preview", "source"] as const).map((v) => {
            const active = view === v;
            return (
              <TouchableOpacity
                key={v}
                accessibilityRole="button"
                accessibilityLabel={v === "preview" ? "Preview" : "Source"}
                accessibilityState={{ selected: active }}
                onPress={() => switchView(v)}
                style={{
                  paddingHorizontal: 14,
                  paddingVertical: 5,
                  backgroundColor: active ? theme.colors.surface2 : "transparent",
                  borderLeftWidth: v === "preview" ? 0 : 1,
                  borderLeftColor: theme.colors.border,
                }}
              >
                <Text
                  style={{
                    fontSize: 12,
                    fontWeight: active ? "600" : "400",
                    color: active ? theme.colors.foreground : theme.colors.foregroundMuted,
                  }}
                >
                  {v === "preview" ? "Preview" : "Source"}
                </Text>
              </TouchableOpacity>
            );
          })}
        </View>
      </View>

      {view === "source" ? (
        <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 16 }} showsVerticalScrollIndicator>
          <Text
            selectable
            style={{
              fontFamily: "monospace",
              fontSize: 12,
              lineHeight: 20,
              color: theme.colors.foreground,
            }}
          >
            {text.text}
          </Text>
        </ScrollView>
      ) : markdown !== null ? (
        <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 16 }} showsVerticalScrollIndicator>
          <Markdown>{markdown}</Markdown>
        </ScrollView>
      ) : (
        <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 24 }}>
          <Text style={{ color: theme.colors.statusDanger, textAlign: "center" }}>
            AsciiDoc → Markdown conversion failed
          </Text>
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, marginTop: 8, textAlign: "center" }}>
            {conversionError}
          </Text>
        </View>
      )}
    </View>
  );
}
