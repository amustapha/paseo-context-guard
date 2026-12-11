import { useSettings, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import {
  Loading,
  ScrollView,
  SettingsCard,
  SettingsInput,
  SettingsSection,
  SettingsSelect,
  SettingsSwitch,
  useToast,
} from "@getpaseo/plugin/client/ui";
import { useEffect, useState } from "react";
import { Pressable, Text, View } from "react-native";
import {
  contextGuardSettings,
  contextGuardSettingsSchema,
  DEFAULT_SETTINGS,
  type AutoAction,
  type ContextGuardSettings,
} from "../shared/settings.js";

type NumericField = "warnContextTokens" | "evictContextTokens" | "warnCalls" | "evictCalls";

function parseIntInRange(raw: string, min: number, max: number): number | null {
  const cleaned = raw.replace(/[_, ]/g, "").trim();
  if (!/^\d+$/.test(cleaned)) return null;
  const parsed = Number.parseInt(cleaned, 10);
  if (!Number.isFinite(parsed) || parsed < min || parsed > max) return null;
  return parsed;
}

export function ContextGuardSettingsScreen({ theme, layout }: PluginSurfaceProps) {
  const settings = useSettings(contextGuardSettings);
  const toast = useToast();
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const isReady = settings.status === "ready";
  const values = isReady ? settings.values : DEFAULT_SETTINGS;
  const revision = isReady || settings.status === "invalid" ? settings.revision : null;

  const [draft, setDraft] = useState<Record<NumericField, string>>({
    warnContextTokens: String(values.warnContextTokens),
    evictContextTokens: String(values.evictContextTokens),
    warnCalls: String(values.warnCalls),
    evictCalls: String(values.evictCalls),
  });

  useEffect(() => {
    if (!isReady) return;
    setDraft({
      warnContextTokens: String(settings.values.warnContextTokens),
      evictContextTokens: String(settings.values.evictContextTokens),
      warnCalls: String(settings.values.warnCalls),
      evictCalls: String(settings.values.evictCalls),
    });
  }, [
    isReady,
    values.warnContextTokens,
    values.evictContextTokens,
    values.warnCalls,
    values.evictCalls,
  ]);

  if (settings.status === "loading") {
    return <Loading />;
  }

  const handleSaveThresholds = async () => {
    if (!revision) return;
    const warnContextTokens = parseIntInRange(draft.warnContextTokens, 10_000, 2_000_000);
    if (warnContextTokens === null) {
      setErrorMsg("Warning context tokens must be between 10,000 and 2,000,000.");
      return;
    }
    const evictContextTokens = parseIntInRange(draft.evictContextTokens, 20_000, 2_000_000);
    if (evictContextTokens === null) {
      setErrorMsg("Eviction context tokens must be between 20,000 and 2,000,000.");
      return;
    }
    const warnCalls = parseIntInRange(draft.warnCalls, 5, 1_000);
    if (warnCalls === null) {
      setErrorMsg("Warning calls must be between 5 and 1,000.");
      return;
    }
    const evictCalls = parseIntInRange(draft.evictCalls, 10, 2_000);
    if (evictCalls === null) {
      setErrorMsg("Eviction calls must be between 10 and 2,000.");
      return;
    }
    if (evictContextTokens < warnContextTokens) {
      setErrorMsg("Eviction context tokens must be greater than or equal to warning context tokens.");
      return;
    }
    if (evictCalls < warnCalls) {
      setErrorMsg("Eviction calls must be greater than or equal to warning calls.");
      return;
    }

    const next: ContextGuardSettings = {
      ...values,
      warnContextTokens,
      evictContextTokens,
      warnCalls,
      evictCalls,
    };
    const checked = contextGuardSettingsSchema.safeParse(next);
    if (!checked.success) {
      setErrorMsg("Settings values are out of range.");
      return;
    }

    setErrorMsg(null);
    const saved = await settings.save(checked.data, revision);
    if (saved) {
      toast.show("Context Guard thresholds saved.", { variant: "success" });
    }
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
            key={`warn-ctx-${revision ?? "init"}`}
            label="Warning context tokens"
            hint="Show amber badge and composer pill above this context size (10,000–2,000,000)."
            initialValue={String(values.warnContextTokens)}
            placeholder="120000"
            onChangeText={(text) => setDraft((prev) => ({ ...prev, warnContextTokens: text }))}
          />
          <SettingsInput
            key={`evict-ctx-${revision ?? "init"}`}
            label="Eviction context tokens"
            hint="Flag agent in red as needing compaction or eviction (20,000–2,000,000)."
            initialValue={String(values.evictContextTokens)}
            placeholder="150000"
            onChangeText={(text) => setDraft((prev) => ({ ...prev, evictContextTokens: text }))}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="Call count thresholds">
        <SettingsCard>
          <SettingsInput
            key={`warn-calls-${revision ?? "init"}`}
            label="Warning calls"
            hint="Warn once an agent reaches this many model calls or turns (5–1,000)."
            initialValue={String(values.warnCalls)}
            placeholder="40"
            onChangeText={(text) => setDraft((prev) => ({ ...prev, warnCalls: text }))}
          />
          <SettingsInput
            key={`evict-calls-${revision ?? "init"}`}
            label="Eviction calls"
            hint="Flag for eviction once an agent reaches this many calls (10–2,000)."
            initialValue={String(values.evictCalls)}
            placeholder="60"
            onChangeText={(text) => setDraft((prev) => ({ ...prev, evictCalls: text }))}
          />
        </SettingsCard>
      </SettingsSection>

      <View style={{ flexDirection: "row", justifyContent: "flex-end" }}>
        <Pressable
          accessibilityRole="button"
          disabled={!revision || settings.saving}
          onPress={() => void handleSaveThresholds()}
          style={{
            backgroundColor: theme.colors.accent,
            paddingHorizontal: 16,
            paddingVertical: 9,
            borderRadius: 8,
            opacity: !revision || settings.saving ? 0.55 : 1,
          }}
        >
          <Text style={{ color: theme.colors.accentForeground, fontSize: 13, fontWeight: "600" }}>
            {settings.saving ? "Saving..." : "Save thresholds"}
          </Text>
        </Pressable>
      </View>

      <SettingsSection title="Automation on eviction">
        <SettingsCard>
          <SettingsSelect<AutoAction>
            label="Automatic eviction action"
            hint="Optional action triggered automatically after a turn completes above the eviction threshold (5-minute cooldown per agent)."
            value={values.autoAction}
            disabled={!revision || settings.saving}
            options={[
              { value: "off", label: "Notify only (manual)" },
              { value: "compact", label: "Auto-compact (/compact)" },
              { value: "handoff_archive", label: "Auto-handoff to new agent & archive" },
            ]}
            onValueChange={(next) => {
              if (!revision) return;
              void settings.save({ ...values, autoAction: next }, revision).then((saved) => {
                if (saved) toast.show("Automatic eviction action updated.", { variant: "success" });
              });
            }}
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
