import { useState } from "react";
import { Text, View } from "react-native";
import { useSettings, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import {
  Loading, SettingsAction, SettingsCard, SettingsInput, SettingsRow, SettingsSection, SettingsSelect, SettingsSwitch,
} from "@getpaseo/plugin/client/ui";
import { PLUGIN_ID, PLUGIN_VERSION, asciidocSettings, type AsciiDocSettings } from "../shared/contracts.ts";
import { INSPECTION_CATALOG } from "../shared/asciidoc-inspections.ts";
import { pane, stylesFor } from "./ui-helpers.ts";

function choices<T extends string>(...values: T[]) {
  return values.map(value => ({ value, label: value === "html" ? "HTML" : value[0].toUpperCase() + value.slice(1) }));
}

export function AsciiDocSettingsScreen({ theme, layout }: PluginSurfaceProps) {
  const settings = useSettings(asciidocSettings);
  const [attribute, setAttribute] = useState("");
  const [inputKey, setInputKey] = useState(0);
  const [confirm, setConfirm] = useState(false);
  const styles = stylesFor(theme);
  const busy = settings.saving;
  function clearInput() {
    setAttribute("");
    setInputKey(n => n + 1);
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
  if (settings.status === "loading") return <View style={{ ...pane, gap: 12 }}>
    <Loading />
    <Text accessibilityLabel={`Paseo AsciiDoc version ${PLUGIN_VERSION}`} style={styles.versionBadge}>{`Paseo AsciiDoc v${PLUGIN_VERSION}`}</Text>
  </View>;
  if (settings.status !== "ready") return <View style={{ gap: 8 }}>
    <Text accessibilityLabel={`Paseo AsciiDoc version ${PLUGIN_VERSION}`} style={styles.versionBadge}>{`Paseo AsciiDoc v${PLUGIN_VERSION}`}</Text>
    <SettingsCard><SettingsAction label="Cannot load AsciiDoc settings" error={settings.saveError ?? settings.error}
      actionLabel="Retry" onPress={settings.reload} /></SettingsCard>
    {settings.status === "invalid" && reset}
  </View>;
  const s = settings.values;
  const update = (patch: Partial<AsciiDocSettings>) => settings.save({ ...s, ...patch }, settings.revision);
  const attr = /^:([\p{L}\p{N}_][\p{L}\p{N}_.-]*):[ \t]*(.*)$/u.exec(attribute.trim());
  const valid = attr && !["__proto__", "constructor", "prototype"].includes(attr[1]);
  return <View style={{ gap: layout.compact ? 12 : 20 }}>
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
    <SettingsSection title="Inspections">
      <SettingsCard>
        <SettingsSwitch label="Enable inspections" value={s.enableInspections} disabled={busy}
          hint="All rules are on by default. Turning inspections off keeps your individual rule choices."
          onValueChange={enableInspections => update({ enableInspections })} />
        {INSPECTION_CATALOG.map(rule => <SettingsSwitch key={rule.id} label={rule.displayName} hint={rule.description}
          value={!s.disabledInspections.includes(rule.id)} disabled={busy || !s.enableInspections}
          onValueChange={enabled => update({ disabledInspections: enabled
            ? s.disabledInspections.filter(id => id !== rule.id) : [...s.disabledInspections, rule.id] })} />)}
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
          <Text style={styles.muted}>Example: :icons: font</Text>
        </SettingsRow>}
        {Object.entries(s.customAttributes).map(([key, value]) => <SettingsAction key={key} label={`:${key}: ${value}`}
          actionLabel="Remove" disabled={busy} onPress={() => {
            const customAttributes = { ...s.customAttributes };
            delete customAttributes[key];
            void update({ customAttributes });
          }} />)}
        <SettingsInput key={inputKey} label="Attribute" placeholder=":key: value" disabled={busy}
          error={attribute && !valid ? "Use :key: value" : null} onChangeText={setAttribute} />
        <SettingsAction label="Add or replace attribute" actionLabel="Apply" disabled={!valid || busy} onPress={async () => {
          if (valid && await update({ customAttributes: { ...s.customAttributes, [attr[1]]: attr[2] } })) clearInput();
        }} />
      </SettingsCard>
    </SettingsSection>
    <SettingsSection title="About">
      <SettingsCard>
        <SettingsRow label="Version">
          <Text accessibilityLabel={`Paseo AsciiDoc version ${PLUGIN_VERSION}`} style={styles.muted}>{`Paseo AsciiDoc v${PLUGIN_VERSION}`}</Text>
        </SettingsRow>
        <SettingsRow label="Plugin ID">
          <Text style={styles.muted}>{PLUGIN_ID}</Text>
        </SettingsRow>
      </SettingsCard>
    </SettingsSection>
    {reset}
  </View>;
}
