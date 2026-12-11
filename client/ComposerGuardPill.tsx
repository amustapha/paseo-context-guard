import type {
  PluginComposerPillItemProps,
  PluginComposerPillPopoverProps,
} from "@getpaseo/plugin/client";
import { ComposerPill, Icon, ScrollView } from "@getpaseo/plugin/client/ui";
import { Pressable, Text, View } from "react-native";
import { formatTokens } from "../shared/contracts.js";
import { useContextGuardActions, useContextGuardSnapshot } from "./hooks.js";

export const DASHBOARD_SCREEN_ID = "context-guard-dashboard";

function GuardPillPopover({
  theme,
  agentId,
  close,
  openScreen,
}: PluginComposerPillPopoverProps) {
  const { data } = useContextGuardSnapshot();
  const { compact, handoffAndArchive, cancelQueued, archive, reset } = useContextGuardActions();
  const report = data?.agents.find((a) => a.agentId === agentId);

  if (!report) {
    return (
      <View style={{ padding: 14, backgroundColor: theme.colors.surface0 }}>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>
          No active context metrics for this agent yet.
        </Text>
      </View>
    );
  }

  const isEvict = report.level === "evict";
  const toneColor = isEvict ? theme.colors.statusDanger : theme.colors.statusWarning;
  const isBusy = report.status === "running" || report.status === "initializing";
  const mutating =
    compact.isPending ||
    handoffAndArchive.isPending ||
    cancelQueued.isPending ||
    archive.isPending;

  return (
    <View style={{ flex: 1, minHeight: 0, backgroundColor: theme.colors.surface0 }}>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 14, gap: 12 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Icon name={isEvict ? "Flame" : "AlertTriangle"} size={16} color={toneColor} />
          <Text style={{ color: theme.colors.foreground, fontSize: 14, fontWeight: "600", flex: 1 }}>
            {isEvict ? "Session needs compaction or handoff" : "Context approaching threshold"}
          </Text>
        </View>

        <View
          style={{
            backgroundColor: theme.colors.surface1,
            borderRadius: 8,
            borderWidth: 1,
            borderColor: theme.colors.border,
            padding: 10,
            gap: 6,
          }}
        >
          <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>Context window</Text>
            <Text style={{ color: toneColor, fontSize: 12, fontWeight: "600" }}>
              {formatTokens(report.contextTokens)}
              {report.contextMaxTokens ? ` / ${formatTokens(report.contextMaxTokens)}` : ""}
            </Text>
          </View>
          <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>Calls / turns</Text>
            <Text style={{ color: theme.colors.foreground, fontSize: 12, fontWeight: "600" }}>
              {report.calls} calls · {report.turns} turns
            </Text>
          </View>
          <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>Est. replay cost</Text>
            <Text style={{ color: theme.colors.foreground, fontSize: 12, fontWeight: "600" }}>
              {report.replayMultiplier.toFixed(1)}x vs 50k session
            </Text>
          </View>
        </View>

        {report.queuedAction ? (
          <View
            style={{
              backgroundColor: theme.colors.surface1,
              borderRadius: 8,
              borderWidth: 1,
              borderColor: theme.colors.accent,
              padding: 10,
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
            }}
          >
            <Text style={{ color: theme.colors.foreground, fontSize: 12, flex: 1 }}>
              {report.queuedAction === "handoff_archive"
                ? "Queued: handoff & archive when this turn finishes."
                : "Queued: /compact when this turn finishes."}
            </Text>
            <Pressable
              accessibilityRole="button"
              disabled={mutating}
              onPress={() => cancelQueued.mutate(agentId)}
              style={{
                backgroundColor: theme.colors.surface2,
                paddingHorizontal: 8,
                paddingVertical: 5,
                borderRadius: 6,
              }}
            >
              <Text style={{ color: theme.colors.foreground, fontSize: 11, fontWeight: "600" }}>
                Cancel
              </Text>
            </Pressable>
          </View>
        ) : null}

        <View style={{ gap: 8 }}>
          <Pressable
            accessibilityRole="button"
            disabled={mutating || report.queuedAction === "compact"}
            onPress={() => {
              compact.mutate(agentId, {
                onSuccess: (res) => {
                  if (res.ok && !res.queued) close();
                },
              });
            }}
            style={{
              flexDirection: "row",
              justifyContent: "center",
              alignItems: "center",
              gap: 6,
              backgroundColor: theme.colors.accent,
              paddingVertical: 10,
              paddingHorizontal: 12,
              borderRadius: 8,
              opacity: mutating || report.queuedAction === "compact" ? 0.6 : 1,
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
              {compact.isPending
                ? "Working..."
                : report.queuedAction === "compact"
                  ? "Queued: /compact after turn"
                  : isBusy
                    ? "Queue compact (after turn)"
                    : "Compact (/compact)"}
            </Text>
          </Pressable>

          <Pressable
            accessibilityRole="button"
            disabled={mutating || report.queuedAction === "handoff_archive"}
            onPress={() => {
              handoffAndArchive.mutate(agentId, {
                onSuccess: (res) => {
                  if (res.ok && !res.queued) close();
                },
              });
            }}
            style={{
              flexDirection: "row",
              justifyContent: "center",
              alignItems: "center",
              gap: 6,
              backgroundColor: theme.colors.surface1,
              borderWidth: 1,
              borderColor: toneColor,
              paddingVertical: 10,
              paddingHorizontal: 12,
              borderRadius: 8,
              opacity: mutating || report.queuedAction === "handoff_archive" ? 0.6 : 1,
            }}
          >
            <Icon name="ArrowRightLeft" size={14} color={toneColor} />
            <Text style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: "600" }}>
              {handoffAndArchive.isPending
                ? "Working..."
                : report.queuedAction === "handoff_archive"
                  ? "Queued: handoff & archive after turn"
                  : isBusy
                    ? "Queue handoff & archive (after turn)"
                    : "Handoff to new agent & archive"}
            </Text>
          </Pressable>

          <View style={{ flexDirection: "row", gap: 8 }}>
            <Pressable
              accessibilityRole="button"
              disabled={mutating}
              onPress={() => {
                archive.mutate(agentId, { onSuccess: () => close() });
              }}
              style={{
                flex: 1,
                backgroundColor: theme.colors.surface1,
                borderWidth: 1,
                borderColor: theme.colors.border,
                paddingVertical: 8,
                paddingHorizontal: 10,
                borderRadius: 8,
                alignItems: "center",
              }}
            >
              <Text style={{ color: theme.colors.statusDanger, fontSize: 12, fontWeight: "600" }}>
                Archive only
              </Text>
            </Pressable>

            <Pressable
              accessibilityRole="button"
              disabled={reset.isPending}
              onPress={() => {
                reset.mutate(agentId, { onSuccess: () => close() });
              }}
              style={{
                flex: 1,
                backgroundColor: theme.colors.surface1,
                borderWidth: 1,
                borderColor: theme.colors.border,
                paddingVertical: 8,
                paddingHorizontal: 10,
                borderRadius: 8,
                alignItems: "center",
              }}
            >
              <Text style={{ color: theme.colors.foreground, fontSize: 12, fontWeight: "500" }}>
                Reset counter
              </Text>
            </Pressable>
          </View>

          <Pressable
            accessibilityRole="button"
            onPress={() => {
              close();
              openScreen({ screenId: DASHBOARD_SCREEN_ID });
            }}
            style={{ paddingVertical: 6, alignItems: "center" }}
          >
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
              Open Context Guard dashboard
            </Text>
          </Pressable>
        </View>
      </ScrollView>
    </View>
  );
}

export function ComposerGuardPill({ agentId, openPopover }: PluginComposerPillItemProps) {
  const { data } = useContextGuardSnapshot();
  const report = data?.agents.find((a) => a.agentId === agentId);
  if (!report || report.level === "ok") {
    return null;
  }

  const isEvict = report.level === "evict";
  const callsText = `${report.calls} ${report.calls === 1 ? "call" : "calls"}`;
  const label =
    report.queuedAction === "handoff_archive"
      ? `${formatTokens(report.contextTokens)} · Handoff queued`
      : report.queuedAction === "compact"
        ? `${formatTokens(report.contextTokens)} · Compact queued`
        : isEvict
          ? `${formatTokens(report.contextTokens)} · Compact / Handoff`
          : `${formatTokens(report.contextTokens)} · ${callsText}`;

  return (
    <ComposerPill
      icon={isEvict ? "Flame" : "AlertTriangle"}
      label={label}
      title={`Context Guard: ${label}`}
      onPress={() => openPopover(GuardPillPopover)}
    />
  );
}
