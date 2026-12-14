import {
  PluginFileConflictError,
  PluginFileDeletedError,
  type PluginFilePanelProps,
  useFileText,
} from "@getpaseo/plugin/client";
import { Markdown, Loading, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import downdoc from "downdoc";
import { useEffect, useMemo, useRef, useState } from "react";
import { ScrollView, Text, TouchableOpacity, View } from "react-native";

type PanelView = "preview" | "source";

interface Draft {
  /** The disk text the draft was created from. */
  base: string;
  /** The in-progress text. */
  text: string;
}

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
 * Toggles between a Preview of the converted Markdown and the editable Source, like
 * the built-in Markdown panel. Source edits are kept as a draft; Save writes the file
 * back through the plugin's file capability, Discard throws the draft away, and the
 * Preview converts the current draft live. Unsaved work is reported through the tab's
 * modified dot so Paseo asks before closing.
 */
export function AdocPanel({ file, theme, tab }: PluginFilePanelProps) {
  const text = useFileText(file);
  const [view, setView] = useState<PanelView>(() => readView(tab.state));
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [saving, setSaving] = useState(false);
  const toast = useToast();

  const draftRef = useRef<Draft | null>(null);
  draftRef.current = draft;

  // External disk changes (another process wrote the file) — ours never notify.
  useEffect(() => {
    return file.watch((event) => {
      if (event.type !== "changed") return;
      // Whatever we wrote is no longer on disk.
      setSaved(null);
      if (draftRef.current) setConflict(true);
    });
  }, [file]);

  const dirty = draft !== null;

  // Unsaved-work tracking: the tab's dot and Paseo's close prompt.
  useEffect(() => {
    tab.setModified(dirty);
    return () => tab.setModified(false);
  }, [dirty, tab]);

  const ready = text.status === "ready";
  const doc = draft?.text ?? saved ?? (ready ? text.text : "");

  const converted = useMemo((): { markdown: string } | { error: string } | null => {
    if (!ready) return null;
    try {
      // downdoc expects LF endings; normalize CRLF first.
      const normalized = doc.replace(/\r\n/g, "\n");
      return { markdown: downdoc(normalized) };
    } catch (cause) {
      return { error: cause instanceof Error ? cause.message : String(cause) };
    }
  }, [ready, doc]);

  const switchView = (next: PanelView) => {
    setView(next);
    tab.setState({ view: next });
  };

  const applyDraft = (next: string) => {
    setDraft((d) => (d ? { base: d.base, text: next } : { base: doc, text: next }));
  };

  const save = async (force = false) => {
    if (!draft || saving) return;
    setSaving(true);
    try {
      await file.writeText(draft.text, force ? { force: true } : undefined);
      setSaved(draft.text);
      setDraft(null);
      setConflict(false);
      toast.show("Saved", { variant: "success" });
    } catch (err) {
      if (err instanceof PluginFileConflictError) {
        // Disk changed; keep the draft and the banner.
        setConflict(true);
      } else if (!(err instanceof PluginFileDeletedError)) {
        toast.error(err instanceof Error ? err.message : String(err));
      }
      // PluginFileDeletedError: the file is gone; the hook flips to the error view.
    } finally {
      setSaving(false);
    }
  };

  const discard = () => {
    setDraft(null);
    setSaved(null);
    setConflict(false);
  };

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
  const showBanner = conflict && draft !== null;
  const lineCount = doc.split("\n").length;

  const primaryButton = {
    backgroundColor: theme.colors.accent,
    borderRadius: 6,
    paddingHorizontal: 12,
    paddingVertical: 6,
  } as const;
  const ghostButton = {
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: 6,
    paddingHorizontal: 12,
    paddingVertical: 6,
  } as const;

  return (
    <View style={{ flex: 1 }}>
      <View
        style={{
          flexDirection: "row",
          justifyContent: "space-between",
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

        {draft !== null && (
          <View style={{ flexDirection: "row", gap: 8 }}>
            <TouchableOpacity
              accessibilityRole="button"
              onPress={discard}
              disabled={saving}
              style={{
                ...ghostButton,
                opacity: saving ? 0.5 : 1,
              }}
            >
              <Text style={{ fontSize: 12, color: theme.colors.foreground }}>Discard</Text>
            </TouchableOpacity>
            <TouchableOpacity
              accessibilityRole="button"
              onPress={() => save(false)}
              disabled={saving}
              style={{
                ...primaryButton,
                opacity: saving ? 0.5 : 1,
              }}
            >
              <Text style={{ fontSize: 12, fontWeight: "600", color: theme.colors.accentForeground }}>
                {saving ? "Saving…" : "Save"}
              </Text>
            </TouchableOpacity>
          </View>
        )}
      </View>

      {view === "source" ? (
        <View style={{ flex: 1 }}>
          {showBanner && (
            <View
              style={{
                marginHorizontal: 16,
                marginBottom: 8,
                borderWidth: 1,
                borderColor: theme.colors.statusWarning,
                borderRadius: 8,
                backgroundColor: theme.colors.surface1,
                padding: 12,
              }}
            >
              <Text style={{ color: theme.colors.statusWarning, fontSize: 13, fontWeight: "600" }}>
                File changed on disk
              </Text>
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, marginTop: 4 }}>
                The file was changed since you started editing. Save anyway to overwrite it, or
                discard your changes and reload.
              </Text>
              <View
                style={{ flexDirection: "row", gap: 8, justifyContent: "flex-end", marginTop: 10 }}
              >
                <TouchableOpacity
                  accessibilityRole="button"
                  onPress={discard}
                  disabled={saving}
                  style={{ ...ghostButton, opacity: saving ? 0.5 : 1 }}
                >
                  <Text style={{ fontSize: 12, color: theme.colors.foreground }}>Discard & reload</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  accessibilityRole="button"
                  onPress={() => save(true)}
                  disabled={saving}
                  style={{ ...primaryButton, opacity: saving ? 0.5 : 1 }}
                >
                  <Text
                    style={{ fontSize: 12, fontWeight: "600", color: theme.colors.accentForeground }}
                  >
                    Save anyway
                  </Text>
                </TouchableOpacity>
              </View>
            </View>
          )}
          <ScrollView
            style={{ flex: 1 }}
            contentContainerStyle={{ flexGrow: 1 }}
            showsVerticalScrollIndicator
          >
            <View style={{ flex: 1, flexDirection: "row", paddingHorizontal: 16 }}>
              <View
                accessibilityElementsHidden
                importantForAccessibility="no-hide-descendants"
                style={{
                  width: 36,
                  flexShrink: 0,
                  paddingTop: 8,
                  paddingBottom: 16,
                  paddingRight: 8,
                  borderRightWidth: 1,
                  borderRightColor: theme.colors.border,
                }}
              >
                {Array.from({ length: lineCount }, (_, i) => (
                  <Text
                    key={i + 1}
                    style={{
                      fontFamily: "monospace",
                      fontSize: 12,
                      lineHeight: 20,
                      textAlign: "right",
                      color: theme.colors.foregroundMuted,
                    }}
                  >
                    {i + 1}
                  </Text>
                ))}
              </View>
              <TextInput
                accessibilityLabel="AsciiDoc source"
                accessibilityHint="Edit the AsciiDoc source. Use Save to write changes back to the file."
                multiline
                value={doc}
                onChangeText={applyDraft}
                autoCapitalize="none"
                autoCorrect={false}
                spellCheck={false}
                style={{
                  flex: 1,
                  minWidth: 0,
                  paddingHorizontal: 0,
                  paddingLeft: 12,
                  paddingTop: 8,
                  paddingBottom: 16,
                  fontFamily: "monospace",
                  fontSize: 12,
                  lineHeight: 20,
                  color: theme.colors.foreground,
                  textAlignVertical: "top",
                  backgroundColor: "transparent",
                  borderWidth: 0,
                }}
                placeholder="Empty document"
                placeholderTextColor={theme.colors.foregroundMuted}
              />
            </View>
          </ScrollView>
        </View>
      ) : markdown !== null ? (
        <ScrollView
          style={{ flex: 1 }}
          contentContainerStyle={{ padding: 16 }}
          showsVerticalScrollIndicator
        >
          <Markdown>{markdown}</Markdown>
        </ScrollView>
      ) : (
        <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 24 }}>
          <Text style={{ color: theme.colors.statusDanger, textAlign: "center" }}>
            AsciiDoc → Markdown conversion failed
          </Text>
          <Text
            style={{
              color: theme.colors.foregroundMuted,
              fontSize: 12,
              marginTop: 8,
              textAlign: "center",
            }}
          >
            {conversionError}
          </Text>
        </View>
      )}
    </View>
  );
}
