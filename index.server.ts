import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  archiveAgentRpc,
  cancelQueuedActionRpc,
  compactAgentRpc,
  compactAllRpc,
  handoffAllRpc,
  handoffAndArchiveRpc,
  resetCounterRpc,
  snapshotRpc,
} from "./shared/contracts.js";
import { contextGuardSettings, DEFAULT_SETTINGS, type ContextGuardSettings } from "./shared/settings.js";
import { ContextGuardTracker } from "./server/tracker.js";

export default function contribute(server: PluginServerContext) {
  const settingsHandle = server.registerSettings(contextGuardSettings);
  const tracker = new ContextGuardTracker();

  async function readSettings(): Promise<ContextGuardSettings> {
    try {
      const result = await settingsHandle.read();
      if (result && typeof result === "object" && "status" in result) {
        if (result.status === "ready" && result.values && typeof result.values === "object") {
          return { ...DEFAULT_SETTINGS, ...(result.values as Partial<ContextGuardSettings>) };
        }
        return { ...DEFAULT_SETTINGS };
      }
      if (result && typeof result === "object") {
        return { ...DEFAULT_SETTINGS, ...(result as Partial<ContextGuardSettings>) };
      }
    } catch {
      // Fall back to defaults if settings haven't been initialized yet.
    }
    return { ...DEFAULT_SETTINGS };
  }

  const removeHooks = tracker.registerHooks(server, readSettings);

  server.handle(snapshotRpc, async (input, { paseo }) => {
    const settings = await readSettings();
    return tracker.getSnapshot(paseo, settings, input.workspaceId);
  });

  server.handle(compactAgentRpc, async ({ agentId }, { paseo }) => {
    return tracker.compactAgent(paseo, agentId);
  });

  server.handle(archiveAgentRpc, async ({ agentId }, { paseo }) => {
    return tracker.archiveAgent(paseo, agentId);
  });

  server.handle(handoffAndArchiveRpc, async ({ agentId }, { paseo }) => {
    return tracker.handoffAndArchiveAgent(paseo, agentId);
  });

  server.handle(cancelQueuedActionRpc, async ({ agentId }) => {
    return tracker.cancelQueuedAction(agentId);
  });

  server.handle(compactAllRpc, async ({ scope, workspaceId }, { paseo }) => {
    const settings = await readSettings();
    return tracker.compactAll(paseo, settings, scope, workspaceId);
  });

  server.handle(handoffAllRpc, async ({ scope, workspaceId }, { paseo }) => {
    const settings = await readSettings();
    return tracker.handoffAll(paseo, settings, scope, workspaceId);
  });

  server.handle(resetCounterRpc, async ({ agentId }) => {
    return tracker.resetCounter(agentId);
  });

  return () => {
    removeHooks();
  };
}
