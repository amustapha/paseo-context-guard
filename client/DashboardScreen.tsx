import { useSettings, type PluginScreenProps, type PluginSidebarItemProps } from "@getpaseo/plugin/client";
import {
  Icon,
  Loading,
  ProviderIcon,
  ScrollView,
  SettingsCard,
  SettingsInput,
  SettingsSwitch,
  SidebarRow,
  useToast,
} from "@getpaseo/plugin/client/ui";
import { useEffect, useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import {
  formatTokens,
  type AgentContextReport,
  type EvictionReason,
} from "../shared/contracts.js";
import {
  contextGuardSettings,
  contextGuardSettingsSchema,
  DEFAULT_SETTINGS,
  type AutoAction,
  type ContextGuardSettings,
} from "../shared/settings.js";
import { DASHBOARD_SCREEN_ID } from "./ComposerGuardPill.js";
import { useContextGuardActions, useContextGuardSnapshot } from "./hooks.js";

type FilterMode = "attention" | "all";
type NumericField = "warnContextTokens" | "evictContextTokens" | "warnCalls" | "evictCalls";

function parseIntInRange(raw: string, min: number, max: number): number | null {
  const cleaned = raw.replace(/[_, ]/g, "").trim();
  if (!/^\d+$/.test(cleaned)) return null;
  const parsed = Number.parseInt(cleaned, 10);
  if (!Number.isFinite(parsed) || parsed < min || parsed > max) return null;
  return parsed;
}

function reasonLabel(reason: EvictionReason): string {
  switch (reason) {
    case "context_evict":
      return "Context over evict limit";
    case "calls_evict":
      return "Calls over evict limit";
    case "context_warn":
      return "Context over warn limit";
    case "calls_warn":
      return "Calls over warn limit";
  }
}

export function ContextGuardSidebarItem({
  theme,
  currentScreen,
  openScreen,
}: PluginSidebarItemProps) {
  const { data } = useContextGuardSnapshot();
  const evictCount = data?.totals.evictCount ?? 0;
  const warnCount = data?.totals.warnCount ?? 0;
  const flagged = evictCount + warnCount;

  const trailing =
    flagged > 0 ? (
      <View
        style={{
          paddingHorizontal: 6,
          paddingVertical: 2,
          borderRadius: 999,
          backgroundColor:
            evictCount > 0 ? theme.colors.statusDanger : theme.colors.statusWarning,
        }}
      >
        <Text style={{ color: theme.colors.accentForeground, fontSize: 11, fontWeight: "700" }}>
          {flagged}
        </Text>
      </View>
    ) : undefined;

  return (
    <SidebarRow
      icon={evictCount > 0 ? "Flame" : "Gauge"}
      label="Context Guard"
      active={currentScreen?.screenId === DASHBOARD_SCREEN_ID}
      trailing={trailing}
      onPress={() => openScreen({ screenId: DASHBOARD_SCREEN_ID })}
    />
  );
}

function StatCard({
  label,
  value,
  color,
  theme,
  compact,
}: {
  label: string;
  value: string;
  color: string;
  theme: PluginScreenProps["theme"];
  compact: boolean;
}) {
  return (
    <View
      style={{
        flex: 1,
        minWidth: compact ? 130 : 150,
        backgroundColor: theme.colors.surface1,
        borderColor: theme.colors.border,
        borderWidth: 1,
        borderRadius: 10,
        padding: compact ? 10 : 14,
        gap: 4,
      }}
    >
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{label}</Text>
      <Text style={{ color, fontSize: compact ? 20 : 24, fontWeight: "700" }}>{value}</Text>
    </View>
  );
}

function AgentRow({
  report,
  evictContextTokens,
  evictCalls,
  theme,
  compact,
  onOpen,
  onCompact,
  onHandoffAndArchive,
  onCancelQueued,
  onArchive,
  busyAction,
}: {
  report: AgentContextReport;
  evictContextTokens: number;
  evictCalls: number;
  theme: PluginScreenProps["theme"];
  compact: boolean;
  onOpen?: () => void;
  onCompact: () => void;
  onHandoffAndArchive: () => void;
  onCancelQueued: () => void;
  onArchive: () => void;
  busyAction: boolean;
}) {
  const toneColor =
    report.level === "evict"
      ? theme.colors.statusDanger
      : report.level === "warn"
        ? theme.colors.statusWarning
        : theme.colors.statusSuccess;

  const ctxFill = Math.min(1, evictContextTokens > 0 ? report.contextTokens / evictContextTokens : 0);
  const callFill = Math.min(1, evictCalls > 0 ? report.calls / evictCalls : 0);
  const agentBusy = report.status === "running" || report.status === "initializing";

  return (
    <View
      style={{
        backgroundColor: theme.colors.surface1,
        borderColor: report.level === "ok" ? theme.colors.border : toneColor,
        borderWidth: 1,
        borderRadius: 10,
        padding: compact ? 12 : 14,
        gap: 10,
      }}
    >
      <View
        style={{
          flexDirection: compact ? "column" : "row",
          justifyContent: "space-between",
          alignItems: compact ? "flex-start" : "center",
          gap: 8,
        }}
      >
        <View style={{ flex: 1, gap: 3 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
            <ProviderIcon provider={report.provider} size={15} />
            <Text
              numberOfLines={1}
              style={{ color: theme.colors.foreground, fontSize: 14, fontWeight: "600", flexShrink: 1 }}
            >
              {report.title}
            </Text>
            <View
              style={{
                paddingHorizontal: 7,
                paddingVertical: 2,
                borderRadius: 999,
                backgroundColor: theme.colors.surface2,
              }}
            >
              <Text style={{ color: toneColor, fontSize: 11, fontWeight: "700" }}>
                {report.level.toUpperCase()}
              </Text>
            </View>
            {report.cwdMissing ? (
              <View
                style={{
                  paddingHorizontal: 7,
                  paddingVertical: 2,
                  borderRadius: 999,
                  backgroundColor: theme.colors.surface2,
                }}
              >
                <Text
                  style={{
                    color: theme.colors.statusDanger,
                    fontSize: 11,
                    fontWeight: "700",
                  }}
                >
                  MISSING CWD
                </Text>
              </View>
            ) : null}
            {report.queuedAction ? (
              <View
                style={{
                  paddingHorizontal: 7,
                  paddingVertical: 2,
                  borderRadius: 999,
                  backgroundColor: theme.colors.accent,
                }}
              >
                <Text
                  style={{
                    color: theme.colors.accentForeground,
                    fontSize: 11,
                    fontWeight: "700",
                  }}
                >
                  {report.queuedAction === "handoff_archive"
                    ? "QUEUED: HANDOFF"
                    : "QUEUED: COMPACT"}
                </Text>
              </View>
            ) : null}
          </View>
          <Text numberOfLines={1} style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
            {report.workspaceName} · {report.model ?? report.provider} · {report.status}
            {report.background ? " · background" : ""}
          </Text>
        </View>

        <View style={{ flexDirection: "row", gap: 6, flexWrap: "wrap" }}>
          {onOpen ? (
            <Pressable
              accessibilityRole="button"
              onPress={onOpen}
              style={{
                backgroundColor: theme.colors.surface2,
                paddingHorizontal: 10,
                paddingVertical: 6,
                borderRadius: 6,
              }}
            >
              <Text style={{ color: theme.colors.foreground, fontSize: 12, fontWeight: "500" }}>
                Open
              </Text>
            </Pressable>
          ) : null}

          <Pressable
            accessibilityRole="button"
            disabled={busyAction}
            onPress={onArchive}
            style={{
              backgroundColor: theme.colors.surface2,
              paddingHorizontal: 10,
              paddingVertical: 6,
              borderRadius: 6,
              opacity: busyAction ? 0.55 : 1,
            }}
          >
            <Text style={{ color: theme.colors.statusDanger, fontSize: 12, fontWeight: "600" }}>
              Archive only
            </Text>
          </Pressable>
        </View>
      </View>

      <View style={{ flexDirection: compact ? "column" : "row", gap: 12 }}>
        <View style={{ flex: 1, gap: 4 }}>
          <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>Context</Text>
            <Text style={{ color: theme.colors.foreground, fontSize: 12, fontWeight: "600" }}>
              {formatTokens(report.contextTokens)} / {formatTokens(evictContextTokens)} evict (
              {report.replayMultiplier.toFixed(1)}x)
            </Text>
          </View>
          <View
            style={{
              height: 6,
              borderRadius: 3,
              backgroundColor: theme.colors.surface2,
              overflow: "hidden",
            }}
          >
            <View
              style={{
                width: `${Math.round(ctxFill * 100)}%`,
                height: "100%",
                backgroundColor: toneColor,
              }}
            />
          </View>
        </View>

        <View style={{ flex: 1, gap: 4 }}>
          <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>Calls</Text>
            <Text style={{ color: theme.colors.foreground, fontSize: 12, fontWeight: "600" }}>
              {report.calls} / {evictCalls} evict · {report.turns} turns
            </Text>
          </View>
          <View
            style={{
              height: 6,
              borderRadius: 3,
              backgroundColor: theme.colors.surface2,
              overflow: "hidden",
            }}
          >
            <View
              style={{
                width: `${Math.round(callFill * 100)}%`,
                height: "100%",
                backgroundColor: toneColor,
              }}
            />
          </View>
        </View>
      </View>

      {report.reasons.length > 0 ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
          {report.reasons.map((r) => (
            <View
              key={r}
              style={{
                backgroundColor: theme.colors.surface2,
                paddingHorizontal: 8,
                paddingVertical: 3,
                borderRadius: 6,
              }}
            >
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
                {reasonLabel(r)}
              </Text>
            </View>
          ))}
        </View>
      ) : null}

      <View style={{ flexDirection: compact ? "column" : "row", gap: 8, paddingTop: 2 }}>
        <Pressable
          accessibilityRole="button"
          disabled={busyAction || report.cwdMissing || report.queuedAction === "compact"}
          onPress={onCompact}
          style={{
            flex: 1,
            flexDirection: "row",
            justifyContent: "center",
            alignItems: "center",
            gap: 6,
            backgroundColor: theme.colors.accent,
            paddingHorizontal: 12,
            paddingVertical: 9,
            borderRadius: 8,
            opacity:
              busyAction || report.cwdMissing || report.queuedAction === "compact" ? 0.55 : 1,
          }}
        >
          <Icon name="Minimize2" size={14} color={theme.colors.accentForeground} />
          <Text
            style={{
              color: theme.colors.accentForeground,
              fontSize: 13,
              fontWeight: "600",
            }}
          >
            {report.cwdMissing
              ? "Directory missing — archive only"
              : report.queuedAction === "compact"
                ? "Queued: compact after turn"
                : agentBusy
                  ? "Queue compact (after turn)"
                  : "Compact (/compact)"}
          </Text>
        </Pressable>

        <Pressable
          accessibilityRole="button"
          disabled={busyAction || report.cwdMissing || report.queuedAction === "handoff_archive"}
          onPress={onHandoffAndArchive}
          style={{
            flex: 1,
            flexDirection: "row",
            justifyContent: "center",
            alignItems: "center",
            gap: 6,
            backgroundColor: theme.colors.surface0,
            borderColor: report.level === "ok" ? theme.colors.border : toneColor,
            borderWidth: 1,
            paddingHorizontal: 12,
            paddingVertical: 9,
            borderRadius: 8,
            opacity:
              busyAction || report.cwdMissing || report.queuedAction === "handoff_archive"
                ? 0.55
                : 1,
          }}
        >
          <Icon name="ArrowRightLeft" size={14} color={toneColor} />
          <Text style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: "600" }}>
            {report.cwdMissing
              ? "Handoff unavailable (missing cwd)"
              : report.queuedAction === "handoff_archive"
                ? "Queued: handoff after turn"
                : agentBusy
                  ? "Queue handoff & archive (after turn)"
                  : "Handoff to new agent & archive"}
          </Text>
        </Pressable>

        {report.queuedAction ? (
          <Pressable
            accessibilityRole="button"
            disabled={busyAction}
            onPress={onCancelQueued}
            style={{
              flexDirection: "row",
              justifyContent: "center",
              alignItems: "center",
              gap: 5,
              backgroundColor: theme.colors.surface2,
              paddingHorizontal: 12,
              paddingVertical: 9,
              borderRadius: 8,
              opacity: busyAction ? 0.55 : 1,
            }}
          >
            <Icon name="X" size={14} color={theme.colors.foreground} />
            <Text style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: "600" }}>
              Cancel queue
            </Text>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

export function ContextGuardDashboardScreen({
  theme,
  layout,
  host,
  navigation,
}: PluginScreenProps) {
  const { data, isLoading, isFetching, refetch, error } = useContextGuardSnapshot();
  const {
    compact,
    handoffAndArchive,
    cancelQueued,
    compactAll,
    handoffAll,
    archive,
  } = useContextGuardActions();
  const settingsState = useSettings(contextGuardSettings);
  const toast = useToast();
  const [filter, setFilter] = useState<FilterMode>("attention");
  const [showSettings, setShowSettings] = useState(false);
  const [settingsError, setSettingsError] = useState<string | null>(null);

  const settingsReady = settingsState.status === "ready";
  const liveSettings = settingsReady ? settingsState.values : DEFAULT_SETTINGS;
  const settingsRevision =
    settingsReady || settingsState.status === "invalid" ? settingsState.revision : null;

  const [draft, setDraft] = useState<Record<NumericField, string>>({
    warnContextTokens: String(liveSettings.warnContextTokens),
    evictContextTokens: String(liveSettings.evictContextTokens),
    warnCalls: String(liveSettings.warnCalls),
    evictCalls: String(liveSettings.evictCalls),
  });

  useEffect(() => {
    if (!settingsReady) return;
    setDraft({
      warnContextTokens: String(settingsState.values.warnContextTokens),
      evictContextTokens: String(settingsState.values.evictContextTokens),
      warnCalls: String(settingsState.values.warnCalls),
      evictCalls: String(settingsState.values.evictCalls),
    });
  }, [
    settingsReady,
    liveSettings.warnContextTokens,
    liveSettings.evictContextTokens,
    liveSettings.warnCalls,
    liveSettings.evictCalls,
  ]);

  const filteredAgents = useMemo(() => {
    const all = data?.agents ?? [];
    if (filter === "all") return all;
    return all.filter((a) => a.level !== "ok" || a.queuedAction != null);
  }, [data?.agents, filter]);

  if (isLoading && !data) {
    return <Loading />;
  }

  const padding = layout.compact ? 14 : 24;
  const totals = data?.totals ?? {
    activeAgents: 0,
    evictCount: 0,
    warnCount: 0,
    queuedCount: 0,
    highestContextTokens: 0,
    highestCalls: 0,
  };
  const settings = data?.settings ?? liveSettings;
  const attentionCount = totals.evictCount + totals.warnCount;
  const autoLabel =
    settings.autoAction === "compact"
      ? " · Auto: Compact"
      : settings.autoAction === "handoff_archive"
        ? " · Auto: Handoff & archive"
        : "";
  const bulkBusy = compactAll.isPending || handoffAll.isPending;
  const rowBusy =
    compact.isPending ||
    handoffAndArchive.isPending ||
    cancelQueued.isPending ||
    archive.isPending ||
    bulkBusy;

  const handleAutoActionChange = async (next: AutoAction) => {
    if (!settingsRevision) return;
    const saved = await settingsState.save({ ...liveSettings, autoAction: next }, settingsRevision);
    if (saved) {
      toast.show("Automatic eviction policy updated.", { variant: "success" });
      void refetch();
    }
  };

  const handleSaveThresholds = async () => {
    if (!settingsRevision) return;
    const warnContextTokens = parseIntInRange(draft.warnContextTokens, 10_000, 2_000_000);
    if (warnContextTokens === null) {
      setSettingsError("Warning context tokens must be between 10,000 and 2,000,000.");
      return;
    }
    const evictContextTokens = parseIntInRange(draft.evictContextTokens, 20_000, 2_000_000);
    if (evictContextTokens === null) {
      setSettingsError("Eviction context tokens must be between 20,000 and 2,000,000.");
      return;
    }
    const warnCalls = parseIntInRange(draft.warnCalls, 5, 1_000);
    if (warnCalls === null) {
      setSettingsError("Warning calls must be between 5 and 1,000.");
      return;
    }
    const evictCalls = parseIntInRange(draft.evictCalls, 10, 2_000);
    if (evictCalls === null) {
      setSettingsError("Eviction calls must be between 10 and 2,000.");
      return;
    }
    if (evictContextTokens < warnContextTokens) {
      setSettingsError("Eviction context tokens must be >= warning context tokens.");
      return;
    }
    if (evictCalls < warnCalls) {
      setSettingsError("Eviction calls must be >= warning calls.");
      return;
    }
    const next: ContextGuardSettings = {
      ...liveSettings,
      warnContextTokens,
      evictContextTokens,
      warnCalls,
      evictCalls,
    };
    const checked = contextGuardSettingsSchema.safeParse(next);
    if (!checked.success) {
      setSettingsError("Settings values are out of range.");
      return;
    }
    setSettingsError(null);
    const saved = await settingsState.save(checked.data, settingsRevision);
    if (saved) {
      toast.show("Context Guard settings saved.", { variant: "success" });
      void refetch();
    }
  };

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: theme.colors.surface0 }}
      contentContainerStyle={{ padding, gap: 16 }}
    >
      <View
        style={{
          flexDirection: layout.compact ? "column" : "row",
          justifyContent: "space-between",
          alignItems: layout.compact ? "flex-start" : "center",
          gap: 10,
        }}
      >
        <View style={{ gap: 2 }}>
          <Text style={{ color: theme.colors.foreground, fontSize: layout.compact ? 20 : 22, fontWeight: "700" }}>
            Context Guard
          </Text>
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>
            Warn at {formatTokens(settings.warnContextTokens)} / {settings.warnCalls} calls · Evict
            at {formatTokens(settings.evictContextTokens)} / {settings.evictCalls} calls{autoLabel}
          </Text>
        </View>

        <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
          <Pressable
            accessibilityRole="button"
            onPress={() => setShowSettings((prev) => !prev)}
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 6,
              backgroundColor: showSettings ? theme.colors.accent : theme.colors.surface1,
              borderColor: showSettings ? theme.colors.accent : theme.colors.border,
              borderWidth: 1,
              paddingHorizontal: 12,
              paddingVertical: 7,
              borderRadius: 8,
            }}
          >
            <Icon
              name="Settings"
              size={14}
              color={showSettings ? theme.colors.accentForeground : theme.colors.foreground}
            />
            <Text
              style={{
                color: showSettings ? theme.colors.accentForeground : theme.colors.foreground,
                fontSize: 13,
                fontWeight: "500",
              }}
            >
              Settings
            </Text>
          </Pressable>

          <Pressable
            accessibilityRole="button"
            onPress={() => void refetch()}
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 6,
              backgroundColor: theme.colors.surface1,
              borderColor: theme.colors.border,
              borderWidth: 1,
              paddingHorizontal: 12,
              paddingVertical: 7,
              borderRadius: 8,
            }}
          >
            <Icon name="RefreshCw" size={14} color={theme.colors.foreground} />
            <Text style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: "500" }}>
              {isFetching ? "Refreshing..." : "Refresh"}
            </Text>
          </Pressable>
        </View>
      </View>

      {showSettings ? (
        <View
          style={{
            backgroundColor: theme.colors.surface1,
            borderColor: theme.colors.border,
            borderWidth: 1,
            borderRadius: 10,
            padding: layout.compact ? 12 : 16,
            gap: 12,
          }}
        >
          <Text style={{ color: theme.colors.foreground, fontSize: 14, fontWeight: "700" }}>
            Guard Policy & Thresholds
          </Text>

          {settingsError || settingsState.saveError ? (
            <Text style={{ color: theme.colors.statusWarning, fontSize: 12 }}>
              {settingsError ?? settingsState.saveError}
            </Text>
          ) : null}

          <View style={{ gap: 6 }}>
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, fontWeight: "600" }}>
              Automatic action when an agent finishes a turn over the eviction limit
            </Text>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
              {(
                [
                  { value: "off", label: "Manual only" },
                  { value: "compact", label: "Auto-compact" },
                  { value: "handoff_archive", label: "Auto-handoff & archive" },
                ] as const
              ).map((option) => {
                const selected = liveSettings.autoAction === option.value;
                return (
                  <Pressable
                    key={option.value}
                    accessibilityRole="button"
                    disabled={!settingsRevision || settingsState.saving}
                    onPress={() => void handleAutoActionChange(option.value)}
                    style={{
                      backgroundColor: selected ? theme.colors.accent : theme.colors.surface0,
                      borderColor: selected ? theme.colors.accent : theme.colors.border,
                      borderWidth: 1,
                      paddingHorizontal: 11,
                      paddingVertical: 7,
                      borderRadius: 8,
                      opacity: !settingsRevision || settingsState.saving ? 0.55 : 1,
                    }}
                  >
                    <Text
                      style={{
                        color: selected ? theme.colors.accentForeground : theme.colors.foreground,
                        fontSize: 12,
                        fontWeight: "600",
                      }}
                    >
                      {option.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </View>

          <SettingsCard>
            <SettingsInput
              key={`warn-ctx-${settingsRevision ?? "init"}`}
              label="Warning context tokens"
              initialValue={String(liveSettings.warnContextTokens)}
              placeholder="120000"
              onChangeText={(text) => setDraft((prev) => ({ ...prev, warnContextTokens: text }))}
            />
            <SettingsInput
              key={`evict-ctx-${settingsRevision ?? "init"}`}
              label="Eviction context tokens"
              initialValue={String(liveSettings.evictContextTokens)}
              placeholder="150000"
              onChangeText={(text) => setDraft((prev) => ({ ...prev, evictContextTokens: text }))}
            />
            <SettingsInput
              key={`warn-calls-${settingsRevision ?? "init"}`}
              label="Warning calls"
              initialValue={String(liveSettings.warnCalls)}
              placeholder="40"
              onChangeText={(text) => setDraft((prev) => ({ ...prev, warnCalls: text }))}
            />
            <SettingsInput
              key={`evict-calls-${settingsRevision ?? "init"}`}
              label="Eviction calls"
              initialValue={String(liveSettings.evictCalls)}
              placeholder="60"
              onChangeText={(text) => setDraft((prev) => ({ ...prev, evictCalls: text }))}
            />
            <SettingsSwitch
              label="Monitor background agents"
              value={liveSettings.includeBackgroundAgents}
              disabled={!settingsRevision || settingsState.saving}
              onValueChange={(next) => {
                if (!settingsRevision) return;
                void settingsState
                  .save({ ...liveSettings, includeBackgroundAgents: next }, settingsRevision)
                  .then((saved) => {
                    if (saved) void refetch();
                  });
              }}
            />
          </SettingsCard>

          <View style={{ flexDirection: "row", justifyContent: "flex-end" }}>
            <Pressable
              accessibilityRole="button"
              disabled={!settingsRevision || settingsState.saving}
              onPress={() => void handleSaveThresholds()}
              style={{
                backgroundColor: theme.colors.accent,
                paddingHorizontal: 14,
                paddingVertical: 8,
                borderRadius: 8,
                opacity: !settingsRevision || settingsState.saving ? 0.55 : 1,
              }}
            >
              <Text style={{ color: theme.colors.accentForeground, fontSize: 13, fontWeight: "600" }}>
                {settingsState.saving ? "Saving..." : "Save thresholds"}
              </Text>
            </Pressable>
          </View>
        </View>
      ) : null}

      {error ? (
        <View
          style={{
            backgroundColor: theme.colors.surface1,
            borderColor: theme.colors.statusDanger,
            borderWidth: 1,
            borderRadius: 8,
            padding: 12,
          }}
        >
          <Text style={{ color: theme.colors.statusDanger, fontSize: 13 }}>
            {error instanceof Error ? error.message : "Unable to load Context Guard snapshot."}
          </Text>
        </View>
      ) : null}

      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
        <StatCard
          label="Needs eviction"
          value={String(totals.evictCount)}
          color={totals.evictCount > 0 ? theme.colors.statusDanger : theme.colors.foreground}
          theme={theme}
          compact={layout.compact}
        />
        <StatCard
          label="Warning"
          value={String(totals.warnCount)}
          color={totals.warnCount > 0 ? theme.colors.statusWarning : theme.colors.foreground}
          theme={theme}
          compact={layout.compact}
        />
        <StatCard
          label="Active agents"
          value={String(totals.activeAgents)}
          color={theme.colors.foreground}
          theme={theme}
          compact={layout.compact}
        />
        <StatCard
          label="Peak context"
          value={formatTokens(totals.highestContextTokens)}
          color={
            totals.highestContextTokens >= settings.evictContextTokens
              ? theme.colors.statusDanger
              : theme.colors.foreground
          }
          theme={theme}
          compact={layout.compact}
        />
      </View>

      <View
        style={{
          flexDirection: layout.compact ? "column" : "row",
          justifyContent: "space-between",
          alignItems: layout.compact ? "stretch" : "center",
          gap: 10,
        }}
      >
        <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
          {(
            [
              { id: "attention", label: `Action needed (${attentionCount})` },
              { id: "all", label: `All active (${totals.activeAgents})` },
            ] as const
          ).map((tab) => {
            const active = filter === tab.id;
            return (
              <Pressable
                key={tab.id}
                accessibilityRole="button"
                onPress={() => setFilter(tab.id)}
                style={{
                  backgroundColor: active ? theme.colors.accent : theme.colors.surface1,
                  borderColor: active ? theme.colors.accent : theme.colors.border,
                  borderWidth: 1,
                  paddingHorizontal: 12,
                  paddingVertical: 7,
                  borderRadius: 8,
                }}
              >
                <Text
                  style={{
                    color: active ? theme.colors.accentForeground : theme.colors.foreground,
                    fontSize: 13,
                    fontWeight: "600",
                  }}
                >
                  {tab.label}
                </Text>
              </Pressable>
            );
          })}
        </View>

        {attentionCount > 0 ? (
          <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
            <Pressable
              accessibilityRole="button"
              disabled={bulkBusy}
              onPress={() => compactAll.mutate({ scope: "attention" })}
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 6,
                backgroundColor: theme.colors.accent,
                paddingHorizontal: 12,
                paddingVertical: 7,
                borderRadius: 8,
                opacity: bulkBusy ? 0.55 : 1,
              }}
            >
              <Icon name="Minimize2" size={14} color={theme.colors.accentForeground} />
              <Text
                style={{
                  color: theme.colors.accentForeground,
                  fontSize: 13,
                  fontWeight: "600",
                }}
              >
                {compactAll.isPending ? "Compacting all..." : `Compact all (${attentionCount})`}
              </Text>
            </Pressable>

            <Pressable
              accessibilityRole="button"
              disabled={bulkBusy}
              onPress={() => handoffAll.mutate({ scope: "attention" })}
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 6,
                backgroundColor: theme.colors.surface1,
                borderColor:
                  totals.evictCount > 0 ? theme.colors.statusDanger : theme.colors.statusWarning,
                borderWidth: 1,
                paddingHorizontal: 12,
                paddingVertical: 7,
                borderRadius: 8,
                opacity: bulkBusy ? 0.55 : 1,
              }}
            >
              <Icon
                name="ArrowRightLeft"
                size={14}
                color={
                  totals.evictCount > 0 ? theme.colors.statusDanger : theme.colors.statusWarning
                }
              />
              <Text style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: "600" }}>
                {handoffAll.isPending ? "Handing off all..." : `Handoff all (${attentionCount})`}
              </Text>
            </Pressable>
          </View>
        ) : null}
      </View>

      {filteredAgents.length === 0 ? (
        <View
          style={{
            backgroundColor: theme.colors.surface1,
            borderColor: theme.colors.border,
            borderWidth: 1,
            borderRadius: 10,
            padding: 20,
            alignItems: "center",
            gap: 6,
          }}
        >
          <Icon name="CheckCircle2" size={22} color={theme.colors.statusSuccess} />
          <Text style={{ color: theme.colors.foreground, fontSize: 14, fontWeight: "600" }}>
            {filter === "attention"
              ? "All active agents are within healthy context limits"
              : "No active agents on this host"}
          </Text>
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
            Agents crossing {formatTokens(settings.warnContextTokens)} tokens or {settings.warnCalls}{" "}
            calls appear here automatically.
          </Text>
        </View>
      ) : (
        <View style={{ gap: 10 }}>
          {filteredAgents.map((report) => (
            <AgentRow
              key={report.agentId}
              report={report}
              evictContextTokens={settings.evictContextTokens}
              evictCalls={settings.evictCalls}
              theme={theme}
              compact={layout.compact}
              onOpen={
                navigation?.openAgent
                  ? () =>
                      navigation.openAgent({
                        agentId: report.agentId,
                        serverId: host.id,
                      })
                  : undefined
              }
              onCompact={() => compact.mutate(report.agentId)}
              onHandoffAndArchive={() =>
                handoffAndArchive.mutate(report.agentId, {
                  onSuccess: (res) => {
                    if (res.ok && !res.queued && res.newAgentId && navigation?.openAgent) {
                      navigation.openAgent({
                        agentId: res.newAgentId,
                        serverId: host.id,
                      });
                    }
                  },
                })
              }
              onCancelQueued={() => cancelQueued.mutate(report.agentId)}
              onArchive={() => archive.mutate(report.agentId)}
              busyAction={rowBusy}
            />
          ))}
        </View>
      )}
    </ScrollView>
  );
}
