import { basename } from "node:path";
import type { PaseoAgent, PaseoApi } from "@getpaseo/client";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  computeReplayMultiplier,
  evaluateHealth,
  severityRank,
  type AgentContextReport,
  type ContextGuardSnapshot,
  type WorkspaceContextSummary,
} from "../shared/contracts.js";
import { DEFAULT_SETTINGS, type ContextGuardSettings } from "../shared/settings.js";
import { CounterStore, type AgentCounter } from "./store.js";
import { TranscriptProbe } from "./transcript-probe.js";

const COMPACT_PROVIDERS = new Set(["claude", "antigravity"]);

const FALLBACK_HANDOFF_PROMPT =
  "Context Guard: summarize our current state, modified files, verified results, and remaining steps in <= 25 concise bullets so we can continue cleanly in a fresh session.";

function safeInt(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : 0;
}

function readUsageFromAgent(agent: PaseoAgent): {
  contextTokens: number;
  contextMaxTokens: number | null;
  inputTokens: number;
  cachedTokens: number;
  outputTokens: number;
  costUsd: number | null;
} {
  const usage = agent.lastUsage as
    | {
        inputTokens?: number;
        cachedInputTokens?: number;
        outputTokens?: number;
        totalCostUsd?: number;
        contextWindowUsedTokens?: number;
        contextWindowMaxTokens?: number;
      }
    | null
    | undefined;

  if (!usage) {
    return {
      contextTokens: 0,
      contextMaxTokens: null,
      inputTokens: 0,
      cachedTokens: 0,
      outputTokens: 0,
      costUsd: null,
    };
  }

  const inputTokens = safeInt(usage.inputTokens);
  const cachedTokens = safeInt(usage.cachedInputTokens);
  const outputTokens = safeInt(usage.outputTokens);
  const reportedCtx = safeInt(usage.contextWindowUsedTokens);
  const contextTokens = reportedCtx > 0 ? reportedCtx : inputTokens + cachedTokens;
  const maxCtx = safeInt(usage.contextWindowMaxTokens);
  const costUsd =
    typeof usage.totalCostUsd === "number" &&
    Number.isFinite(usage.totalCostUsd) &&
    usage.totalCostUsd >= 0
      ? usage.totalCostUsd
      : null;

  return {
    contextTokens,
    contextMaxTokens: maxCtx > 0 ? maxCtx : null,
    inputTokens,
    cachedTokens,
    outputTokens,
    costUsd,
  };
}

function extractSessionId(agent: PaseoAgent): string | null {
  const persistence = (agent as unknown as { persistence?: { sessionId?: unknown } }).persistence;
  if (typeof persistence?.sessionId === "string" && persistence.sessionId.trim()) {
    return persistence.sessionId.trim();
  }
  const runtimeInfo = agent.runtimeInfo as Record<string, unknown> | null | undefined;
  for (const key of ["sessionId", "conversationId", "providerSessionId"]) {
    const val = runtimeInfo?.[key];
    if (typeof val === "string" && val.trim()) return val.trim();
  }
  return null;
}

function workspaceDisplayName(cwd: string, workspaceTitle: string | null | undefined): string {
  if (workspaceTitle && workspaceTitle.trim()) return workspaceTitle.trim();
  const base = basename(cwd);
  return base || cwd;
}

export class ContextGuardTracker {
  #store: CounterStore;
  #probe: TranscriptProbe;
  #now: () => Date;

  constructor(
    store: CounterStore = new CounterStore(),
    probe: TranscriptProbe = new TranscriptProbe(),
    now: () => Date = () => new Date(),
  ) {
    this.#store = store;
    this.#probe = probe;
    this.#now = now;
  }

  registerHooks(server: PluginServerContext): () => void {
    const cleanups: Array<() => void> = [];

    cleanups.push(
      server.addHook("agent.create.after", async ({ agent }) => {
        await this.#store.load();
        if (!this.#store.get(agent.id)) {
          this.#store.set(agent.id, {
            turns: 0,
            calls: 0,
            lastContextTokens: 0,
            contextMaxTokens: null,
            cumulativeInputTokens: 0,
            cumulativeCachedTokens: 0,
            cumulativeOutputTokens: 0,
            totalCostUsd: null,
            updatedAt: this.#now().toISOString(),
            resetAt: null,
          });
        }
      }),
    );

    cleanups.push(
      server.addHook("agent.turn.after", async ({ agent }, { paseo }) => {
        await this.#store.load();
        await this.recordTurnAfter(paseo, agent.id);
      }),
    );

    cleanups.push(
      server.addHook("agent.archive.after", async ({ agent }) => {
        await this.#store.load();
        this.#store.delete(agent.id);
      }),
    );

    return () => {
      for (const cleanup of cleanups) cleanup();
    };
  }

  async recordTurnAfter(paseo: PaseoApi, agentId: string): Promise<void> {
    const prev: AgentCounter = this.#store.get(agentId) ?? {
      turns: 0,
      calls: 0,
      lastContextTokens: 0,
      contextMaxTokens: null,
      cumulativeInputTokens: 0,
      cumulativeCachedTokens: 0,
      cumulativeOutputTokens: 0,
      totalCostUsd: null,
      updatedAt: this.#now().toISOString(),
      resetAt: null,
    };

    let usage = {
      contextTokens: prev.lastContextTokens,
      contextMaxTokens: prev.contextMaxTokens,
      inputTokens: 0,
      cachedTokens: 0,
      outputTokens: 0,
      costUsd: null as number | null,
    };

    try {
      const refreshed = await paseo.agents.ref(agentId).refresh();
      if (refreshed?.agent) {
        const parsed = readUsageFromAgent(refreshed.agent);
        usage = {
          contextTokens: parsed.contextTokens > 0 ? parsed.contextTokens : prev.lastContextTokens,
          contextMaxTokens: parsed.contextMaxTokens ?? prev.contextMaxTokens,
          inputTokens: parsed.inputTokens,
          cachedTokens: parsed.cachedTokens,
          outputTokens: parsed.outputTokens,
          costUsd: parsed.costUsd,
        };
      }
    } catch {
      // Keep incrementing turn counters even if refresh fails.
    }

    const nextCost =
      usage.costUsd !== null
        ? (prev.totalCostUsd ?? 0) + usage.costUsd
        : prev.totalCostUsd;

    this.#store.set(agentId, {
      turns: prev.turns + 1,
      calls: prev.calls + 1,
      lastContextTokens: usage.contextTokens,
      contextMaxTokens: usage.contextMaxTokens,
      cumulativeInputTokens: prev.cumulativeInputTokens + usage.inputTokens,
      cumulativeCachedTokens: prev.cumulativeCachedTokens + usage.cachedTokens,
      cumulativeOutputTokens: prev.cumulativeOutputTokens + usage.outputTokens,
      totalCostUsd: nextCost,
      updatedAt: this.#now().toISOString(),
      resetAt: prev.resetAt,
    });
  }

  async getSnapshot(
    paseo: PaseoApi,
    rawSettings?: Partial<ContextGuardSettings> | null,
    workspaceFilter?: string,
  ): Promise<ContextGuardSnapshot> {
    await this.#store.load();

    const settings: ContextGuardSettings = {
      warnContextTokens: rawSettings?.warnContextTokens ?? DEFAULT_SETTINGS.warnContextTokens,
      evictContextTokens: rawSettings?.evictContextTokens ?? DEFAULT_SETTINGS.evictContextTokens,
      warnCalls: rawSettings?.warnCalls ?? DEFAULT_SETTINGS.warnCalls,
      evictCalls: rawSettings?.evictCalls ?? DEFAULT_SETTINGS.evictCalls,
      includeBackgroundAgents:
        rawSettings?.includeBackgroundAgents ?? DEFAULT_SETTINGS.includeBackgroundAgents,
    };

    const [agentList, workspaceList] = await Promise.all([
      paseo.agents.list({
        scope: "active",
        includeBackground: settings.includeBackgroundAgents,
        page: { limit: 200 },
      }),
      paseo.workspaces
        .list({ includeBackground: settings.includeBackgroundAgents })
        .catch(() => ({ entries: [] })),
    ]);

    const workspaceNames = new Map<string, string>();
    for (const ws of workspaceList.entries) {
      const rec = ws as unknown as {
        id?: string;
        workspaceId?: string;
        title?: string | null;
        name?: string | null;
        cwd?: string;
        directory?: string;
      };
      const wsId = rec.id ?? rec.workspaceId;
      const wsTitle = rec.title ?? rec.name;
      const wsCwd = rec.cwd ?? rec.directory ?? "";
      if (wsId) {
        workspaceNames.set(wsId, workspaceDisplayName(wsCwd, wsTitle));
      }
    }

    const reports: AgentContextReport[] = [];

    for (const entry of agentList.entries) {
      const agent = entry.agent;
      if (agent.archivedAt) continue;
      const wsId = agent.workspaceId ?? null;
      if (workspaceFilter && wsId !== workspaceFilter) continue;

      const stored = this.#store.get(agent.id);
      const live = readUsageFromAgent(agent);

      // If the counter wasn't manually reset, augment with local transcript probe so
      // agents created prior to plugin load still show accurate calls and context.
      const probed =
        stored?.resetAt != null
          ? null
          : await this.#probe.read(agent.provider, agent.cwd, extractSessionId(agent));

      const contextTokens = Math.max(
        live.contextTokens,
        stored?.lastContextTokens ?? 0,
        probed?.lastContextTokens ?? 0,
      );
      const contextMaxTokens = live.contextMaxTokens ?? stored?.contextMaxTokens ?? null;
      const turns = stored?.turns ?? (probed && probed.calls > 0 ? 1 : 0);
      const calls = Math.max(stored?.calls ?? 0, probed?.calls ?? 0, turns);

      const cumulativeInputTokens = Math.max(
        stored?.cumulativeInputTokens ?? 0,
        probed?.cumulativeInputTokens ?? 0,
        live.inputTokens,
      );
      const cumulativeCachedTokens = Math.max(
        stored?.cumulativeCachedTokens ?? 0,
        probed?.cumulativeCachedTokens ?? 0,
        live.cachedTokens,
      );
      const cumulativeOutputTokens = Math.max(
        stored?.cumulativeOutputTokens ?? 0,
        probed?.cumulativeOutputTokens ?? 0,
        live.outputTokens,
      );

      const { level, reasons } = evaluateHealth(contextTokens, calls, settings);
      const contextRatio =
        contextMaxTokens && contextMaxTokens > 0
          ? Math.min(1, Math.round((contextTokens / contextMaxTokens) * 1000) / 1000)
          : null;

      reports.push({
        agentId: agent.id,
        workspaceId: wsId,
        workspaceName:
          (wsId ? workspaceNames.get(wsId) : undefined) ?? workspaceDisplayName(agent.cwd, null),
        title: agent.title?.trim() || `${agent.provider} (${agent.id.slice(0, 7)})`,
        provider: agent.provider,
        model: agent.model ?? null,
        status: agent.status,
        cwd: agent.cwd,
        background: Boolean(agent.background),
        contextTokens,
        contextMaxTokens,
        contextRatio,
        calls,
        turns,
        cumulativeInputTokens,
        cumulativeCachedTokens,
        cumulativeOutputTokens,
        totalCostUsd: stored?.totalCostUsd ?? live.costUsd,
        replayMultiplier: computeReplayMultiplier(contextTokens),
        level,
        reasons,
        updatedAt: stored?.updatedAt ?? agent.updatedAt ?? this.#now().toISOString(),
      });
    }

    reports.sort((a, b) => {
      const sev = severityRank(b.level) - severityRank(a.level);
      if (sev !== 0) return sev;
      if (b.contextTokens !== a.contextTokens) return b.contextTokens - a.contextTokens;
      return b.calls - a.calls;
    });

    const workspaces: Record<string, WorkspaceContextSummary> = {};
    let evictCount = 0;
    let warnCount = 0;
    let highestContextTokens = 0;
    let highestCalls = 0;

    for (const report of reports) {
      if (report.level === "evict") evictCount += 1;
      else if (report.level === "warn") warnCount += 1;
      if (report.contextTokens > highestContextTokens) highestContextTokens = report.contextTokens;
      if (report.calls > highestCalls) highestCalls = report.calls;

      if (!report.workspaceId) continue;
      const prev = workspaces[report.workspaceId];
      if (!prev) {
        workspaces[report.workspaceId] = {
          workspaceId: report.workspaceId,
          workspaceName: report.workspaceName,
          level: report.level,
          evictCount: report.level === "evict" ? 1 : 0,
          warnCount: report.level === "warn" ? 1 : 0,
          activeCount: 1,
          maxContextTokens: report.contextTokens,
          maxCalls: report.calls,
          topAgentId: report.agentId,
        };
      } else {
        prev.activeCount += 1;
        if (report.level === "evict") prev.evictCount += 1;
        else if (report.level === "warn") prev.warnCount += 1;
        if (severityRank(report.level) > severityRank(prev.level)) {
          prev.level = report.level;
        }
        if (report.contextTokens > prev.maxContextTokens) {
          prev.maxContextTokens = report.contextTokens;
          prev.topAgentId = report.agentId;
        }
        if (report.calls > prev.maxCalls) {
          prev.maxCalls = report.calls;
        }
      }
    }

    return {
      generatedAt: this.#now().toISOString(),
      settings,
      totals: {
        activeAgents: reports.length,
        evictCount,
        warnCount,
        highestContextTokens,
        highestCalls,
      },
      agents: reports,
      workspaces,
    };
  }

  async compactAgent(
    paseo: PaseoApi,
    agentId: string,
  ): Promise<{ ok: boolean; commandSent: string; message: string }> {
    await this.#store.load();
    const ref = paseo.agents.ref(agentId);
    const refreshed = await ref.refresh();
    const agent = refreshed?.agent;
    if (!agent) {
      throw new Error(`Agent ${agentId} not found.`);
    }
    if (agent.status === "running" || agent.status === "initializing") {
      return {
        ok: false,
        commandSent: "",
        message: "Agent is currently busy; wait until the turn finishes before compacting.",
      };
    }

    const command = COMPACT_PROVIDERS.has(agent.provider)
      ? "/compact"
      : FALLBACK_HANDOFF_PROMPT;
    await ref.send(command);
    this.#store.reset(agentId, this.#now().toISOString());

    return {
      ok: true,
      commandSent: command,
      message:
        command === "/compact"
          ? "Sent /compact and reset local counters."
          : "Sent handoff summary prompt and reset local counters.",
    };
  }

  async archiveAgent(
    paseo: PaseoApi,
    agentId: string,
  ): Promise<{ ok: boolean; archivedAt: string }> {
    await this.#store.load();
    const res = await paseo.agents.ref(agentId).archive();
    this.#store.delete(agentId);
    return {
      ok: true,
      archivedAt: res.archivedAt,
    };
  }

  async resetCounter(agentId: string): Promise<{ ok: boolean }> {
    await this.#store.load();
    this.#store.reset(agentId, this.#now().toISOString());
    return { ok: true };
  }
}
