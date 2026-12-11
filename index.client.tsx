import type { PluginClientContext } from "@getpaseo/plugin/client";
import { ComposerGuardPill, DASHBOARD_SCREEN_ID } from "./client/ComposerGuardPill.js";
import {
  ContextGuardDashboardScreen,
  ContextGuardSidebarItem,
} from "./client/DashboardScreen.js";
import { ContextGuardSettingsScreen } from "./client/SettingsScreen.js";
import { ContextGuardWorkspaceBadge } from "./client/WorkspaceBadge.js";

export default function contribute(client: PluginClientContext) {
  const cleanups = [
    client.addScreen({
      id: DASHBOARD_SCREEN_ID,
      title: "Context Guard",
      Component: ContextGuardDashboardScreen,
    }),
    client.addSidebarFooterItem({
      id: "context-guard",
      title: "Context Guard",
      Component: ContextGuardSidebarItem,
    }),
    client.addWorkspaceRowBadgeItem({
      id: "context-guard-badge",
      title: "Context Guard",
      icon: "Gauge",
      Component: ContextGuardWorkspaceBadge,
    }),
    client.addComposerPillItem({
      id: "context-guard-pill",
      title: "Context Guard",
      Component: ComposerGuardPill,
    }),
    client.addSettingsScreen({
      id: "context-guard-thresholds",
      title: "Context Guard",
      icon: "Gauge",
      Component: ContextGuardSettingsScreen,
    }),
    client.addCommandCenterItem({
      id: "open-context-guard",
      title: "Open Context Guard",
      icon: "Gauge",
      keywords: ["context", "evict", "compact", "tokens", "calls", "guard", "bloat"],
      context: "global",
      onSelect: ({ openScreen }) => openScreen({ screenId: DASHBOARD_SCREEN_ID }),
    }),
  ];

  return () => {
    for (const cleanup of cleanups) cleanup();
  };
}
