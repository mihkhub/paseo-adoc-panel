import { useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { useSettings, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import {
  copyText, ExternalLink, Icon, Loading, SettingsAction, SettingsCard, SettingsInput, SettingsRow, SettingsSection,
  SettingsSelect, SettingsSwitch, TextInput, useToast, type SettingsInputHandle,
} from "@getpaseo/plugin/client/ui";
import {
  PLUGIN_DISPLAY_NAME, PLUGIN_ID, PLUGIN_REPOSITORY_URL, PLUGIN_VERSION, PLUGIN_VERSION_LABEL,
  asciidocSettings, type AsciiDocSettings,
} from "../shared/contracts.ts";
import {
  applyInspectionPreset, errorMessage, formatVersionDiagnostic, pane, parseCustomAttributeInput, row,
  stylesFor, summarizeInspections, wrap, type InspectionPreset, type Theme,
} from "./ui-helpers.ts";

function choices<T extends string>(...values: T[]) {
  return values.map(value => ({ value, label: value === "html" ? "HTML" : value[0].toUpperCase() + value.slice(1) }));
}

function CompactButton({ theme, label, icon, onPress, disabled = false, accessibilityLabel, accessibilityState }: {
  theme: Theme;
  label: string;
  icon?: string;
  onPress(): void;
  disabled?: boolean;
  accessibilityLabel?: string;
  accessibilityState?: { expanded?: boolean };
}) {
  const styles = stylesFor(theme);
  const color = disabled ? theme.colors.foregroundMuted : theme.colors.foreground;
  return <Pressable
    accessibilityRole="button"
    accessibilityLabel={accessibilityLabel ?? label}
    accessibilityState={{ ...accessibilityState, disabled }}
    disabled={disabled}
    onPress={onPress}
    style={({ pressed }) => ({
      ...wrap,
      flexShrink: 1,
      minWidth: 0,
      maxWidth: "100%",
      borderRadius: 6,
      borderWidth: 1,
      borderColor: theme.colors.border,
      paddingHorizontal: 9,
      paddingVertical: 5,
      backgroundColor: pressed ? theme.colors.surface1 : theme.colors.surface2,
      opacity: disabled ? 0.48 : 1,
    })}
  >
    {icon && <Icon name={icon} size={theme.fontSize?.sm ?? 12} color={color} />}
    <Text style={[styles.text, { color, fontSize: theme.fontSize?.sm ?? 12, fontWeight: "600", flexShrink: 1 }]}>{label}</Text>
  </Pressable>;
}

function PluginHeader({ theme, host, layout }: Pick<PluginSurfaceProps, "theme" | "host" | "layout">) {
  const toast = useToast();
  const styles = stylesFor(theme);
  const meta = [PLUGIN_ID, host.label.trim(), layout.platform.trim()].filter(Boolean).join(" · ");
  async function copyInfo() {
    try {
      await copyText(formatVersionDiagnostic(host.label, layout.platform));
      toast.show("Copied plugin version info");
    } catch (error) {
      toast.error(errorMessage(error));
    }
  }
  return <SettingsCard>
    <View style={{ gap: 8, minWidth: 0, padding: layout.compact ? 12 : 16 }}>
      <View style={[wrap, { minWidth: 0 }]}>
        <Text style={[styles.title, { flexShrink: 1, minWidth: 0 }]}>{PLUGIN_DISPLAY_NAME}</Text>
        <Text
          accessibilityLabel={`Paseo AsciiDoc version ${PLUGIN_VERSION}`}
          style={styles.versionBadge}
        >{PLUGIN_VERSION_LABEL}</Text>
      </View>
      <Text style={[styles.muted, { flexShrink: 1, minWidth: 0 }]}>{meta}</Text>
      <View style={[wrap, { gap: 8, minWidth: 0 }]}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Copy plugin version info"
          onPress={() => { void copyInfo(); }}
          style={({ pressed }) => ({
            ...wrap,
            flexShrink: 1,
            minWidth: 0,
            maxWidth: "100%",
            borderRadius: 6,
            borderWidth: 1,
            borderColor: theme.colors.border,
            paddingHorizontal: 9,
            paddingVertical: 5,
            backgroundColor: pressed ? theme.colors.surface1 : theme.colors.surface2,
          })}
        >
          <Icon name="Copy" size={theme.fontSize?.sm ?? 12} color={theme.colors.foreground} />
          <Text style={[styles.text, { fontSize: theme.fontSize?.sm ?? 12, fontWeight: "600", flexShrink: 1 }]}>Copy info</Text>
        </Pressable>
        <ExternalLink
          href={`${PLUGIN_REPOSITORY_URL}/blob/main/CHANGELOG.md`}
          accessibilityLabel="Open Paseo AsciiDoc changelog"
        >
          <View style={[wrap, { flexShrink: 1, minWidth: 0 }]}>
            <Icon name="ExternalLink" size={theme.fontSize?.sm ?? 12} color={theme.colors.accent} />
            <Text style={[styles.text, { color: theme.colors.accent, fontSize: theme.fontSize?.sm ?? 12, fontWeight: "600", flexShrink: 1 }]}>
              Changelog
            </Text>
          </View>
        </ExternalLink>
      </View>
    </View>
  </SettingsCard>;
}

const inspectionPresets: readonly { preset: InspectionPreset; label: string }[] = [
  { preset: "all", label: "All" },
  { preset: "errors", label: "Errors only" },
  { preset: "none", label: "None" },
];

export function AsciiDocSettingsScreen({ host, theme, layout }: PluginSurfaceProps) {
  const settings = useSettings(asciidocSettings);
  const [attribute, setAttribute] = useState("");
  const [confirm, setConfirm] = useState(false);
  const [rulesExpanded, setRulesExpanded] = useState(false);
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>({});
  const [ruleFilter, setRuleFilter] = useState("");
  const inputRef = useRef<SettingsInputHandle>(null);
  const styles = stylesFor(theme);
  const busy = settings.saving;

  function clearInput() {
    setAttribute("");
    inputRef.current?.replaceText("");
  }

  const reset = <SettingsSection title="Reset to Defaults">
    <SettingsCard>
      <SettingsAction label={confirm ? "Replace all AsciiDoc preferences on this host?" : "Restore host preferences"}
        actionLabel={confirm ? "Confirm reset" : "Reset"} disabled={busy} onPress={async () => {
          if (!confirm) return setConfirm(true);
          if (await settings.reset()) { clearInput(); setConfirm(false); }
        }} />
      {confirm && <SettingsAction label="Keep current preferences" actionLabel="Cancel" onPress={() => setConfirm(false)} />}
    </SettingsCard>
  </SettingsSection>;

  const header = <PluginHeader theme={theme} host={host} layout={layout} />;

  if (settings.status === "loading") return <View style={{ ...pane, gap: 12 }}>
    {header}
    <Loading />
  </View>;
  if (settings.status !== "ready") return <View style={{ gap: 12 }}>
    {header}
    <SettingsCard><SettingsAction label="Cannot load AsciiDoc settings" error={settings.saveError ?? settings.error}
      actionLabel="Retry" onPress={settings.reload} /></SettingsCard>
    {settings.status === "invalid" && reset}
  </View>;

  const s = settings.values;
  const update = (patch: Partial<AsciiDocSettings>) => settings.save({ ...s, ...patch }, settings.revision);
  const parsedAttribute = parseCustomAttributeInput(attribute);
  const attributeError = attribute.trim() && !parsedAttribute ? "Use :key: value" : null;
  const summary = summarizeInspections(s.disabledInspections);
  const query = ruleFilter.trim().toLowerCase();
  const groups = summary.groups.map(group => {
    const visibleRules = query
      ? group.rules.filter(rule => `${rule.displayName} ${rule.description} ${rule.id} ${group.label}`.toLowerCase().includes(query))
      : group.rules;
    return { ...group, visibleRules };
  }).filter(group => !query || group.visibleRules.length > 0);

  function setRuleEnabled(ruleId: string, enabled: boolean) {
    void update({ disabledInspections: enabled
      ? s.disabledInspections.filter(id => id !== ruleId)
      : [...s.disabledInspections, ruleId] });
  }

  function setGroupEnabled(group: typeof summary.groups[number], enabled: boolean) {
    const ids = new Set<string>(group.rules.map(rule => rule.id));
    const remaining = s.disabledInspections.filter(id => !ids.has(id));
    void update({ disabledInspections: enabled ? remaining : [...remaining, ...group.rules.map(rule => rule.id)] });
  }

  return <View style={{ gap: layout.compact ? 12 : 20 }}>
    {header}
    {settings.saveError && <SettingsCard><SettingsAction label="Settings not saved" error={settings.saveError}
      actionLabel="Reload" onPress={settings.reload} /></SettingsCard>}
    <SettingsSection title="Preview & Layout">
      <SettingsCard>
        <SettingsSelect label="Default layout" value={s.defaultLayout} options={choices("editor", "split", "preview")}
          disabled={busy} onValueChange={defaultLayout => update({ defaultLayout })} />
        <SettingsSelect label="Split direction" value={s.splitDirection} options={choices("vertical", "horizontal")}
          disabled={busy} onValueChange={splitDirection => update({ splitDirection })} />
        <SettingsSelect label="Preview position" value={s.previewPosition} options={choices("left", "right")}
          hint="Left places the preview above the editor in a horizontal split."
          disabled={busy} onValueChange={previewPosition => update({ previewPosition })} />
        <SettingsSelect label="Preview renderer" value={s.previewRenderer} options={choices("html", "markdown")}
          disabled={busy} onValueChange={previewRenderer => update({ previewRenderer })} />
        <SettingsSelect label="HTML theme" value={s.previewTheme} options={choices("auto", "light", "dark", "antora")}
          disabled={busy} onValueChange={previewTheme => update({ previewTheme })} />
        <SettingsSelect label="Default HTML zoom" value={String(s.zoomPercent)} disabled={busy}
          options={Array.from({ length: 16 }, (_, i) => ({ label: `${50 + i * 10}%`, value: String(50 + i * 10) }))}
          onValueChange={value => update({ zoomPercent: Number(value) })} />
        <SettingsSwitch label="Sync preview to cursor" value={s.syncScroll} disabled={busy} onValueChange={syncScroll => update({ syncScroll })} />
        <SettingsSwitch label="Show outline by default" value={s.showStructureOutline} disabled={busy}
          onValueChange={showStructureOutline => update({ showStructureOutline })} />
      </SettingsCard>
    </SettingsSection>
    <SettingsSection title="Editor & Formatter">
      <SettingsCard>
        <SettingsSwitch label="Soft wrap" value={s.softWrap} disabled={busy} onValueChange={softWrap => update({ softWrap })} />
        <SettingsSwitch label="One sentence per line" value={s.oneSentencePerLine} disabled={busy}
          onValueChange={oneSentencePerLine => update({ oneSentencePerLine })} />
        <SettingsSelect label="Blank lines after headings" value={String(s.blankLinesAfterHeader)} disabled={busy}
          options={choices("0", "1", "2", "3")} onValueChange={value => update({ blankLinesAfterHeader: Number(value) })} />
      </SettingsCard>
    </SettingsSection>
    <SettingsSection title="Inspections" trailing={<Text style={styles.muted}>{`${summary.enabledCount}/${summary.total} active`}</Text>}>
      <SettingsCard>
        <SettingsSwitch label="Enable inspections" value={s.enableInspections} disabled={busy}
          hint="All rules are on by default. Turning inspections off keeps your individual rule choices."
          onValueChange={enableInspections => update({ enableInspections })} />
        <View style={[wrap, { gap: 8, minWidth: 0, paddingHorizontal: layout.compact ? 12 : 16, paddingVertical: 10 }]}>
          {inspectionPresets.map(({ preset, label }) => <CompactButton key={preset} theme={theme} label={label}
            disabled={busy || !s.enableInspections}
            onPress={() => { void update({ disabledInspections: applyInspectionPreset(preset) }); }} />)}
          <CompactButton theme={theme} label={rulesExpanded ? "Hide rules" : `Configure rules (${summary.enabledCount}/${summary.total})`}
            icon={rulesExpanded ? "ChevronDown" : "ChevronRight"}
            accessibilityLabel={rulesExpanded ? "Hide rules" : `Configure rules (${summary.enabledCount}/${summary.total})`}
            accessibilityState={{ expanded: rulesExpanded }}
            onPress={() => setRulesExpanded(expanded => !expanded)} />
        </View>
        {rulesExpanded && <View style={{ gap: 8, minWidth: 0, paddingHorizontal: layout.compact ? 12 : 16, paddingBottom: 12 }}>
          <View style={[wrap, { gap: 8, minWidth: 0 }]}>
            <TextInput
              accessibilityLabel="Filter inspection rules"
              value={ruleFilter}
              onChangeText={setRuleFilter}
              placeholder={`Filter ${summary.total} rules…`}
              placeholderTextColor={theme.colors.foregroundMuted}
              autoCapitalize="none"
              autoCorrect={false}
              style={[styles.input, {
                flex: 1, flexShrink: 1, minWidth: 120, paddingHorizontal: 8, paddingVertical: 6,
                fontSize: theme.fontSize?.sm ?? 12,
              }]}
            />
            {!!ruleFilter && <CompactButton theme={theme} label="Clear" accessibilityLabel="Clear rule filter"
              onPress={() => setRuleFilter("")} />}
          </View>
          {!groups.length && <Text style={styles.muted}>No matching rules</Text>}
          {groups.map(group => {
            const open = !!query || !!expandedGroups[group.id];
            const allEnabled = group.enabledCount === group.total;
            return <View key={group.id} style={{ minWidth: 0, borderWidth: 1, borderColor: theme.colors.border, borderRadius: 8 }}>
              <View style={[wrap, { flexShrink: 1, minWidth: 0, padding: 8, backgroundColor: theme.colors.surface1 }]}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`${open ? "Collapse" : "Expand"} ${group.label}`}
                  accessibilityState={{ expanded: open, disabled: !!query }}
                  disabled={!!query}
                  onPress={() => setExpandedGroups(current => ({ ...current, [group.id]: !current[group.id] }))}
                  style={({ pressed }) => ({ ...row, flex: 1, flexShrink: 1, minWidth: 0, opacity: pressed ? 0.7 : 1 })}
                >
                  <Icon name={open ? "ChevronDown" : "ChevronRight"} size={theme.fontSize?.sm ?? 12} color={theme.colors.foregroundMuted} />
                  <Text style={[styles.title, { flexShrink: 1, minWidth: 0 }]}>{group.label}</Text>
                  <Text style={styles.muted}>{`${group.enabledCount}/${group.total}`}</Text>
                </Pressable>
                <CompactButton theme={theme} label={allEnabled ? "Disable group" : "Enable group"}
                  disabled={busy || !s.enableInspections}
                  onPress={() => setGroupEnabled(group, !allEnabled)} />
              </View>
              {open && <View style={{ paddingHorizontal: 8, paddingBottom: 4, minWidth: 0 }}>
                {group.visibleRules.map(rule => <SettingsSwitch key={rule.id} label={rule.displayName}
                  hint={layout.compact ? undefined : rule.description}
                  value={!s.disabledInspections.includes(rule.id)} disabled={busy || !s.enableInspections}
                  onValueChange={enabled => setRuleEnabled(rule.id, enabled)} />)}
              </View>}
            </View>;
          })}
        </View>}
      </SettingsCard>
    </SettingsSection>
    <SettingsSection title="Code Execution & Safe Mode">
      <SettingsCard>
        <SettingsSelect label="Safe mode" value={s.safeMode} options={choices("secure", "server", "safe", "unsafe")}
          disabled={busy} onValueChange={safeMode => update({ safeMode })} />
        <SettingsSwitch label="Allow running code snippets" value={s.enableCodeExecution} disabled={busy}
          hint="Runs code on the host. Enable only for documents you trust."
          onValueChange={enableCodeExecution => update({ enableCodeExecution })} />
      </SettingsCard>
    </SettingsSection>
    <SettingsSection title="Custom Attributes">
      <SettingsCard>
        {!Object.keys(s.customAttributes).length && <SettingsRow label="No custom attributes">
          <Text style={[styles.muted, { flexShrink: 1 }]}>Example: :icons: font</Text>
        </SettingsRow>}
        {Object.entries(s.customAttributes).map(([key, value]) => <SettingsRow key={key} label={`:${key}: ${value}`}>
          <View style={[wrap, { gap: 8, flexShrink: 1 }]}>
            <CompactButton theme={theme} label="Edit" disabled={busy} onPress={() => {
              setAttribute(`:${key}: ${value}`);
              inputRef.current?.replaceText(`:${key}: ${value}`);
              inputRef.current?.focus();
            }} />
            <CompactButton theme={theme} label="Remove" disabled={busy} onPress={() => {
              const customAttributes = { ...s.customAttributes };
              delete customAttributes[key];
              void update({ customAttributes });
            }} />
          </View>
        </SettingsRow>)}
        <SettingsInput ref={inputRef} label="Attribute" placeholder=":key: value" disabled={busy}
          error={attributeError} onChangeText={setAttribute} />
        <SettingsAction label="Add or replace attribute" actionLabel="Apply" disabled={!parsedAttribute || busy} onPress={async () => {
          if (parsedAttribute && await update({ customAttributes: { ...s.customAttributes, [parsedAttribute.key]: parsedAttribute.value } })) {
            clearInput();
          }
        }} />
      </SettingsCard>
    </SettingsSection>
    {reset}
  </View>;
}
