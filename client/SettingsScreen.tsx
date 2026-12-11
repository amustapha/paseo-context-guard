import { useSettings, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import {
  Loading,
  ScrollView,
  SettingsCard,
  SettingsInput,
  SettingsSection,
  SettingsSwitch,
} from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Text, View } from "react-native";
import { contextGuardSettings, DEFAULT_SETTINGS } from "../shared/settings.js";

function parsePositiveInt(raw: string): number | null {
  const cleaned = raw.replace(/[_, ]/g, "").trim();
  if (!/^\d+$/.test(cleaned)) return null;
  const parsed = Number.parseInt(cleaned, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

export function ContextGuardSettingsScreen({ theme, layout }: PluginSurfaceProps) {
  const settings = useSettings(contextGuardSettings);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  if (settings.status === "loading") {
    return <Loading />;
  }

  const isReady = settings.status === "ready";
  const values = isReady ? settings.values : DEFAULT_SETTINGS;
  const revision = isReady || settings.status === "invalid" ? settings.revision : null;

  const updateNumber = (
    key: "warnContextTokens" | "evictContextTokens" | "warnCalls" | "evictCalls",
    raw: string,
    min: number,
  ) => {
    if (!revision) return;
    const parsed = parsePositiveInt(raw);
    if (parsed === null || parsed < min) {
      setErrorMsg(`Enter a whole number >= ${min}.`);
      return;
    }
    setErrorMsg(null);
    void settings.save({ ...values, [key]: parsed }, revision);
  };

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: theme.colors.surface0 }}
      contentContainerStyle={{ padding: layout.compact ? 14 : 24, gap: 16 }}
    >
      {errorMsg || settings.saveError ? (
        <View
          style={{
            backgroundColor: theme.colors.surface1,
            borderColor: theme.colors.statusWarning,
            borderWidth: 1,
            borderRadius: 8,
            padding: 10,
          }}
        >
          <Text style={{ color: theme.colors.statusWarning, fontSize: 12 }}>
            {errorMsg ?? settings.saveError}
          </Text>
        </View>
      ) : null}

      <SettingsSection title="Context window thresholds">
        <SettingsCard>
          <SettingsInput
            label="Warning context tokens"
            hint="Show amber badge and composer pill above this context size."
            initialValue={String(values.warnContextTokens)}
            placeholder="120000"
            disabled={!revision || settings.saving}
            onChangeText={(text) => updateNumber("warnContextTokens", text, 10_000)}
          />
          <SettingsInput
            label="Eviction context tokens"
            hint="Flag agent in red as needing compaction or eviction."
            initialValue={String(values.evictContextTokens)}
            placeholder="150000"
            disabled={!revision || settings.saving}
            onChangeText={(text) => updateNumber("evictContextTokens", text, 20_000)}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="Call count thresholds">
        <SettingsCard>
          <SettingsInput
            label="Warning calls"
            hint="Warn once an agent reaches this many model calls or turns."
            initialValue={String(values.warnCalls)}
            placeholder="40"
            disabled={!revision || settings.saving}
            onChangeText={(text) => updateNumber("warnCalls", text, 5)}
          />
          <SettingsInput
            label="Eviction calls"
            hint="Flag for eviction once an agent reaches this many calls."
            initialValue={String(values.evictCalls)}
            placeholder="60"
            disabled={!revision || settings.saving}
            onChangeText={(text) => updateNumber("evictCalls", text, 10)}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="Scope">
        <SettingsCard>
          <SettingsSwitch
            label="Monitor background agents"
            hint="Include background and helper agents when scanning workspaces."
            value={values.includeBackgroundAgents}
            disabled={!revision || settings.saving}
            onValueChange={(next) => {
              if (!revision) return;
              void settings.save({ ...values, includeBackgroundAgents: next }, revision);
            }}
          />
        </SettingsCard>
      </SettingsSection>
    </ScrollView>
  );
}
