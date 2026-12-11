import type { PluginScreenProps, PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { Icon, Loading, ProviderIcon, ScrollView, SidebarRow } from "@getpaseo/plugin/client/ui";
import { useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import {
  formatTokens,
  type AgentContextReport,
  type EvictionReason,
} from "../shared/contracts.js";
import { DASHBOARD_SCREEN_ID } from "./ComposerGuardPill.js";
import { useContextGuardActions, useContextGuardSnapshot } from "./hooks.js";

type FilterMode = "attention" | "all";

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
          disabled={agentBusy || busyAction}
          onPress={onCompact}
          style={{
            flex: 1,
            flexDirection: "row",
            justifyContent: "center",
            alignItems: "center",
            gap: 6,
            backgroundColor: agentBusy ? theme.colors.surface2 : theme.colors.accent,
            paddingHorizontal: 12,
            paddingVertical: 9,
            borderRadius: 8,
            opacity: agentBusy || busyAction ? 0.55 : 1,
          }}
        >
          <Icon
            name="Minimize2"
            size={14}
            color={agentBusy ? theme.colors.foregroundMuted : theme.colors.accentForeground}
          />
          <Text
            style={{
              color: agentBusy ? theme.colors.foregroundMuted : theme.colors.accentForeground,
              fontSize: 13,
              fontWeight: "600",
            }}
          >
            {agentBusy ? "Busy — wait to compact" : "Compact (/compact)"}
          </Text>
        </Pressable>

        <Pressable
          accessibilityRole="button"
          disabled={agentBusy || busyAction}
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
            opacity: agentBusy || busyAction ? 0.55 : 1,
          }}
        >
          <Icon name="ArrowRightLeft" size={14} color={toneColor} />
          <Text style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: "600" }}>
            Handoff to new agent & archive
          </Text>
        </Pressable>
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
  const { compact, handoffAndArchive, archive } = useContextGuardActions();
  const [filter, setFilter] = useState<FilterMode>("attention");

  const filteredAgents = useMemo(() => {
    const all = data?.agents ?? [];
    if (filter === "all") return all;
    return all.filter((a) => a.level !== "ok");
  }, [data?.agents, filter]);

  if (isLoading && !data) {
    return <Loading />;
  }

  const padding = layout.compact ? 14 : 24;
  const totals = data?.totals ?? {
    activeAgents: 0,
    evictCount: 0,
    warnCount: 0,
    highestContextTokens: 0,
    highestCalls: 0,
  };
  const settings = data?.settings ?? {
    warnContextTokens: 120_000,
    evictContextTokens: 150_000,
    warnCalls: 40,
    evictCalls: 60,
    includeBackgroundAgents: true,
    autoAction: "off" as const,
  };
  const autoLabel =
    settings.autoAction === "compact"
      ? " · Auto: Compact"
      : settings.autoAction === "handoff_archive"
        ? " · Auto: Handoff & archive"
        : "";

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

      <View style={{ flexDirection: "row", gap: 8 }}>
        {(
          [
            { id: "attention", label: `Action needed (${totals.evictCount + totals.warnCount})` },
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
                    if (res.ok && res.newAgentId && navigation?.openAgent) {
                      navigation.openAgent({
                        agentId: res.newAgentId,
                        serverId: host.id,
                      });
                    }
                  },
                })
              }
              onArchive={() => archive.mutate(report.agentId)}
              busyAction={compact.isPending || handoffAndArchive.isPending || archive.isPending}
            />
          ))}
        </View>
      )}
    </ScrollView>
  );
}
