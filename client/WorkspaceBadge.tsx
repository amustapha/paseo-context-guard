import type { PluginWorkspaceRowBadgeItemProps } from "@getpaseo/plugin/client";
import { WorkspaceRowBadge } from "@getpaseo/plugin/client/ui";
import { formatTokens } from "../shared/contracts.js";
import { useContextGuardSnapshot } from "./hooks.js";

export function ContextGuardWorkspaceBadge({ workspaceId }: PluginWorkspaceRowBadgeItemProps) {
  const { data } = useContextGuardSnapshot();
  const summary = data?.workspaces[workspaceId];
  if (!summary || summary.level === "ok") {
    return null;
  }

  const isEvict = summary.level === "evict";
  const countPrefix =
    isEvict && summary.evictCount > 1
      ? `${summary.evictCount} evict · `
      : isEvict
        ? "Evict · "
        : "";
  const callsText = `${summary.maxCalls} ${summary.maxCalls === 1 ? "call" : "calls"}`;
  const label = `${countPrefix}${formatTokens(summary.maxContextTokens)} · ${callsText}`;

  return (
    <WorkspaceRowBadge
      icon={isEvict ? "Flame" : "AlertTriangle"}
      tone={isEvict ? "danger" : "warning"}
      label={label}
      accessibilityLabel={`Context Guard: ${label}`}
    />
  );
}
