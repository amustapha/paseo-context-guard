import { stat } from "node:fs/promises";
import { basename } from "node:path";
import type { PaseoAgent, PaseoApi } from "@getpaseo/client";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  computeReplayMultiplier,
  evaluateHealth,
  severityRank,
  type AgentContextReport,
  type BulkScope,
  type ContextGuardSnapshot,
  type QueuedAction,
  type WorkspaceContextSummary,
} from "../shared/contracts.js";
import { DEFAULT_SETTINGS, type ContextGuardSettings } from "../shared/settings.js";
import { CounterStore, type AgentCounter } from "./store.js";
import { TranscriptProbe } from "./transcript-probe.js";

const COMPACT_PROVIDERS = new Set(["claude", "antigravity"]);

const FALLBACK_HANDOFF_PROMPT =
  "Context Guard: summarize our current state, modified files, verified results, and remaining steps in <= 25 concise bullets so we can continue cleanly in a fresh session.";

const MAX_SNIPPET_CHARS = 900;
const MAX_HANDOFF_BODY_CHARS = 3_600;

function truncateText(text: string, maxChars: number): string {
  const cleaned = text.trim();
  if (cleaned.length <= maxChars) return cleaned;
  return `${cleaned.slice(0, maxChars - 1).trimEnd()}…`;
}

function extractTimelineText(entries: readonly unknown[]): {
  firstUser: string | null;
  recentUsers: string[];
  recentAssistants: string[];
} {
  let firstUser: string | null = null;
  const recentUsers: string[] = [];
  const recentAssistants: string[] = [];

  for (const entry of entries) {
    if (!entry || typeof entry !== "object") continue;
    const item = (entry as { item?: Record<string, unknown> }).item;
    if (!item || typeof item !== "object") continue;
    const type = item["type"];
    const text = typeof item["text"] === "string" ? item["text"].trim() : "";
    if (!text) continue;
    if (type === "user_message") {
      if (!firstUser) firstUser = truncateText(text, MAX_SNIPPET_CHARS);
      recentUsers.push(truncateText(text, 500));
    } else if (type === "assistant_message") {
      recentAssistants.push(truncateText(text, MAX_SNIPPET_CHARS));
    }
  }

  return {
    firstUser,
    recentUsers: recentUsers.slice(-2),
    recentAssistants: recentAssistants.slice(-2),
  };
}

export function buildHandoffPrompt(input: {
  oldAgentId: string;
  title: string;
  cwd: string;
  firstUser: string | null;
  recentUsers: string[];
  recentAssistants: string[];
}): string {
  const sections: string[] = [
    `Fresh session handoff from archived agent \`${input.oldAgentId.slice(0, 8)}\` (${input.title}) to keep context lean.`,
    `Working directory: \`${input.cwd}\``,
  ];

  if (input.firstUser) {
    sections.push(`## Original Goal\n${input.firstUser}`);
  }
  if (input.recentUsers.length > 0) {
    const distinctRecent = input.recentUsers.filter((u) => u !== input.firstUser);
    if (distinctRecent.length > 0) {
      sections.push(`## Latest User Instructions\n${distinctRecent.join("\n\n")}`);
    }
  }
  if (input.recentAssistants.length > 0) {
    sections.push(`## Latest Progress & State\n${input.recentAssistants.join("\n\n---\n\n")}`);
  }

  sections.push(
    "## Next Step\nContinue from this clean handoff state. Inspect only the specific files or git status needed to verify current state, then proceed with any remaining work (or wait for the next instruction if the prior task was already complete).",
  );

  return truncateText(sections.join("\n\n"), MAX_HANDOFF_BODY_CHARS);
}

function buildProviderModelSpec(provider: string, model: string | null | undefined): string {
  const trimmedModel = model?.trim();
  if (!trimmedModel) return provider;
  if (trimmedModel.startsWith(`${provider}/`)) return trimmedModel;
  return `${provider}/${trimmedModel}`;
}

function continuationTitle(rawTitle: string | null | undefined): string {
  const base = rawTitle?.trim() || "Continued session";
  if (/\(continued\)$/i.test(base)) return base;
  return `${base.slice(0, 80)} (continued)`;
}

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

const AUTO_ACTION_COOLDOWN_MS = 5 * 60 * 1000;
const TURN_SETTLE_DELAY_MS = 200;

function isAgentBusyStatus(status: string | null | undefined): boolean {
  return status === "running" || status === "initializing";
}

function isTimestampAtOrAfter(aIso: string, bIso: string): boolean {
  const aMs = Date.parse(aIso);
  const bMs = Date.parse(bIso);
  if (Number.isFinite(aMs) && Number.isFinite(bMs)) {
    return aMs >= bMs;
  }
  return aIso >= bIso;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function defaultDirExists(dirPath: string): Promise<boolean> {
  if (!dirPath) return true;
  try {
    const info = await stat(dirPath);
    return info.isDirectory();
  } catch {
    return false;
  }
}

export interface BulkActionResult {
  ok: boolean;
  executedCount: number;
  queuedCount: number;
  skippedCount: number;
  failedCount: number;
  message: string;
}

export class ContextGuardTracker {
  #store: CounterStore;
  #probe: TranscriptProbe;
  #now: () => Date;
  #dirExists: (dirPath: string) => Promise<boolean>;
  #agentQueues = new Map<string, Promise<unknown>>();
  #lastAutoActionAt = new Map<string, number>();
  #pendingCompactTurns = new Set<string>();

  constructor(
    store: CounterStore = new CounterStore(),
    probe: TranscriptProbe = new TranscriptProbe(),
    now: () => Date = () => new Date(),
    dirExists: (dirPath: string) => Promise<boolean> = defaultDirExists,
  ) {
    this.#store = store;
    this.#probe = probe;
    this.#now = now;
    this.#dirExists = dirExists;
  }

  #serialized<T>(agentId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.#agentQueues.get(agentId) ?? Promise.resolve();
    const next = prev.catch(() => {}).then(fn);
    this.#agentQueues.set(agentId, next);
    void next
      .finally(() => {
        if (this.#agentQueues.get(agentId) === next) {
          this.#agentQueues.delete(agentId);
        }
      })
      .catch(() => {});
    return next;
  }

  registerHooks(
    server: PluginServerContext,
    getSettings: () => Promise<ContextGuardSettings> = async () => ({ ...DEFAULT_SETTINGS }),
  ): () => void {
    const cleanups: Array<() => void> = [];

    cleanups.push(
      server.addHook("agent.create.after", async ({ agent }) => {
        await this.#serialized(agent.id, async () => {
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
              queuedAction: null,
            });
          }
        });
      }),
    );

    cleanups.push(
      server.addHook("agent.turn.after", async ({ agent, outcome }, { paseo }) => {
        await this.#store.load();

        if ((agent as { archivedAt?: string | null }).archivedAt) {
          this.#store.delete(agent.id);
          this.#lastAutoActionAt.delete(agent.id);
          this.#pendingCompactTurns.delete(agent.id);
          return;
        }

        // Ignore /compact's own turn completion so pre-compaction usage does not
        // repopulate lastContextTokens or immediately re-trigger auto-compact.
        if (this.#pendingCompactTurns.delete(agent.id)) {
          await this.#serialized(agent.id, async () => {
            await this.#store.load();
            this.#store.reset(agent.id, this.#now().toISOString());
          });
          await this.drainQueuedAction(paseo, agent.id);
          return;
        }

        const latest = await this.recordTurnAfter(paseo, agent.id);
        if (!latest) return;

        // First drain any user-queued compact or handoff action waiting for this turn to finish.
        const drained = await this.drainQueuedAction(paseo, agent.id);
        if (drained.ran) return;

        if (outcome.kind !== "completed") return;

        const settings = await getSettings();
        if (settings.autoAction === "off") return;
        if (agent.background && !settings.includeBackgroundAgents) return;

        await this.maybeRunAutoAction(paseo, agent.id, latest, settings);
      }),
    );

    cleanups.push(
      server.addHook("agent.archive.after", async ({ agent }) => {
        await this.#serialized(agent.id, async () => {
          await this.#store.load();
          this.#store.delete(agent.id);
          this.#lastAutoActionAt.delete(agent.id);
          this.#pendingCompactTurns.delete(agent.id);
        });
      }),
    );

    return () => {
      for (const cleanup of cleanups) cleanup();
    };
  }

  async maybeRunAutoAction(
    paseo: PaseoApi,
    agentId: string,
    counter: AgentCounter,
    settings: ContextGuardSettings,
  ): Promise<{ triggered: boolean; action: ContextGuardSettings["autoAction"] }> {
    if (settings.autoAction === "off") {
      return { triggered: false, action: "off" };
    }
    const { level } = evaluateHealth(counter.lastContextTokens, counter.calls, settings);
    if (level !== "evict") {
      return { triggered: false, action: settings.autoAction };
    }

    const nowMs = this.#now().getTime();
    const lastMs = this.#lastAutoActionAt.get(agentId) ?? 0;
    if (nowMs - lastMs < AUTO_ACTION_COOLDOWN_MS) {
      return { triggered: false, action: settings.autoAction };
    }
    this.#lastAutoActionAt.set(agentId, nowMs);

    try {
      if (settings.autoAction === "compact") {
        const res = await this.compactAgent(paseo, agentId);
        console.log(`[context-guard] Auto-compact for ${agentId}: ${res.message}`);
        return { triggered: res.ok, action: "compact" };
      }
      if (settings.autoAction === "handoff_archive") {
        const res = await this.handoffAndArchiveAgent(paseo, agentId);
        console.log(
          `[context-guard] Auto-handoff & archive for ${agentId} -> ${res.newAgentId ?? "none"}: ${res.message}`,
        );
        return { triggered: res.ok, action: "handoff_archive" };
      }
    } catch (error) {
      console.error(`[context-guard] Auto-action (${settings.autoAction}) failed for ${agentId}:`, error);
    }
    return { triggered: false, action: settings.autoAction };
  }

  recordTurnAfter(paseo: PaseoApi, agentId: string): Promise<AgentCounter | null> {
    return this.#serialized(agentId, async () => {
      await this.#store.load();

      let fetched: ReturnType<typeof readUsageFromAgent> | null = null;
      let agentRecord: PaseoAgent | null = null;
      try {
        const refreshed = await paseo.agents.ref(agentId).refresh();
        if (refreshed?.agent) {
          agentRecord = refreshed.agent;
          if (agentRecord.archivedAt) {
            this.#store.delete(agentId);
            this.#lastAutoActionAt.delete(agentId);
            this.#pendingCompactTurns.delete(agentId);
            return null;
          }
          fetched = readUsageFromAgent(refreshed.agent);
        }
      } catch {
        // Keep incrementing turn counters even if refresh fails.
      }

      // Re-read after awaiting refresh so concurrent reset/compact writes are preserved.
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
        queuedAction: null,
      };

      const probed =
        prev.resetAt != null || !agentRecord
          ? null
          : await this.#probe.read(agentRecord.provider, agentRecord.cwd, extractSessionId(agentRecord));

      // Prefer live usage (so context drops after compaction instead of ratcheting upward).
      const contextTokens =
        fetched && fetched.contextTokens > 0
          ? fetched.contextTokens
          : probed && probed.lastContextTokens > 0
            ? probed.lastContextTokens
            : prev.lastContextTokens;
      const contextMaxTokens = fetched?.contextMaxTokens ?? prev.contextMaxTokens;
      const nextCalls = Math.max(prev.calls + 1, probed?.calls ?? 0);
      const nextCost =
        fetched?.costUsd != null
          ? (prev.totalCostUsd ?? 0) + fetched.costUsd
          : prev.totalCostUsd;

      const updated: AgentCounter = {
        turns: prev.turns + 1,
        calls: nextCalls,
        lastContextTokens: contextTokens,
        contextMaxTokens,
        cumulativeInputTokens: prev.cumulativeInputTokens + (fetched?.inputTokens ?? 0),
        cumulativeCachedTokens: prev.cumulativeCachedTokens + (fetched?.cachedTokens ?? 0),
        cumulativeOutputTokens: prev.cumulativeOutputTokens + (fetched?.outputTokens ?? 0),
        totalCostUsd: nextCost,
        updatedAt: this.#now().toISOString(),
        resetAt: prev.resetAt,
        queuedAction: prev.queuedAction ?? null,
      };
      this.#store.set(agentId, updated);
      return updated;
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
      autoAction: rawSettings?.autoAction ?? DEFAULT_SETTINGS.autoAction,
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
    const dirCheckCache = new Map<string, boolean>();
    const checkDir = async (dirPath: string): Promise<boolean> => {
      if (!dirPath) return true;
      const cached = dirCheckCache.get(dirPath);
      if (cached !== undefined) return cached;
      const exists = await this.#dirExists(dirPath);
      dirCheckCache.set(dirPath, exists);
      return exists;
    };

    for (const entry of agentList.entries) {
      const agent = entry.agent;
      if (agent.archivedAt) continue;
      const wsId = agent.workspaceId ?? null;
      if (workspaceFilter && wsId !== workspaceFilter) continue;

      const stored = this.#store.get(agent.id);
      const live = readUsageFromAgent(agent);

      // Honor manual counter resets until a newer turn updates the agent.
      const recentlyReset =
        stored?.resetAt != null &&
        (!agent.updatedAt || isTimestampAtOrAfter(stored.resetAt, agent.updatedAt)) &&
        stored.turns === 0;

      const probed =
        stored?.resetAt != null
          ? null
          : await this.#probe.read(agent.provider, agent.cwd, extractSessionId(agent));

      const contextTokens = recentlyReset
        ? 0
        : live.contextTokens > 0
          ? live.contextTokens
          : probed && probed.lastContextTokens > 0
            ? probed.lastContextTokens
            : (stored?.lastContextTokens ?? 0);
      const cwdMissing = agent.cwd ? !(await checkDir(agent.cwd)) : false;
      const contextMaxTokens = live.contextMaxTokens ?? stored?.contextMaxTokens ?? null;
      const turns = stored?.turns ?? (probed && probed.calls > 0 ? 1 : 0);
      const calls = recentlyReset ? 0 : Math.max(stored?.calls ?? 0, probed?.calls ?? 0, turns);

      const cumulativeInputTokens = recentlyReset
        ? 0
        : Math.max(
            stored?.cumulativeInputTokens ?? 0,
            probed?.cumulativeInputTokens ?? 0,
            live.inputTokens,
          );
      const cumulativeCachedTokens = recentlyReset
        ? 0
        : Math.max(
            stored?.cumulativeCachedTokens ?? 0,
            probed?.cumulativeCachedTokens ?? 0,
            live.cachedTokens,
          );
      const cumulativeOutputTokens = recentlyReset
        ? 0
        : Math.max(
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
        cwdMissing,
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
        queuedAction: stored?.queuedAction ?? null,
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
    let queuedCount = 0;
    let highestContextTokens = 0;
    let highestCalls = 0;

    for (const report of reports) {
      if (report.level === "evict") evictCount += 1;
      else if (report.level === "warn") warnCount += 1;
      if (report.queuedAction != null) queuedCount += 1;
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
        queuedCount,
        highestContextTokens,
        highestCalls,
      },
      agents: reports,
      workspaces,
    };
  }

  async #executeCompact(
    paseo: PaseoApi,
    agentId: string,
    agent: PaseoAgent,
  ): Promise<{ ok: boolean; queued: boolean; commandSent: string; message: string }> {
    const ref = paseo.agents.ref(agentId);
    const command = COMPACT_PROVIDERS.has(agent.provider) ? "/compact" : FALLBACK_HANDOFF_PROMPT;
    this.#pendingCompactTurns.add(agentId);
    try {
      await ref.send(command);
    } catch (error) {
      this.#pendingCompactTurns.delete(agentId);
      throw error;
    }
    this.#store.reset(agentId, this.#now().toISOString());

    return {
      ok: true,
      queued: false,
      commandSent: command,
      message:
        command === "/compact"
          ? "Sent /compact and reset local counters."
          : "Sent handoff summary prompt and reset local counters.",
    };
  }

  async #executeHandoffAndArchive(
    paseo: PaseoApi,
    agentId: string,
    agent: PaseoAgent,
  ): Promise<{
    ok: boolean;
    queued: boolean;
    newAgentId: string | null;
    archivedAt: string | null;
    message: string;
  }> {
    const ref = paseo.agents.ref(agentId);
    const [headPage, tailPage] = await Promise.all([
      ref.timeline.refetch({ direction: "after", limit: 6 }).catch(() => ({ entries: [] })),
      ref.timeline.refetch({ direction: "tail", limit: 24 }).catch(() => ({ entries: [] })),
    ]);

    const headInfo = extractTimelineText(headPage.entries ?? []);
    const tailInfo = extractTimelineText(tailPage.entries ?? []);
    const title = agent.title?.trim() || `${agent.provider} (${agent.id.slice(0, 7)})`;
    const prompt = buildHandoffPrompt({
      oldAgentId: agent.id,
      title,
      cwd: agent.cwd,
      firstUser: headInfo.firstUser ?? tailInfo.firstUser,
      recentUsers: tailInfo.recentUsers,
      recentAssistants: tailInfo.recentAssistants,
    });

    const config = {
      provider: buildProviderModelSpec(agent.provider, agent.model),
      ...(agent.currentModeId ? { modeId: agent.currentModeId } : {}),
      ...(agent.thinkingOptionId ? { thinkingOptionId: agent.thinkingOptionId } : {}),
    };

    const nextTitle = continuationTitle(agent.title);
    const created = agent.workspaceId
      ? await paseo.workspaces.ref(agent.workspaceId).agents.create({
          config,
          title: nextTitle,
          prompt,
          background: Boolean(agent.background),
        })
      : await paseo.agents.create({
          config,
          cwd: agent.cwd,
          title: nextTitle,
          prompt,
          background: Boolean(agent.background),
        });

    const archived = await ref.archive();
    this.#store.delete(agentId);

    return {
      ok: true,
      queued: false,
      newAgentId: created.id,
      archivedAt: archived.archivedAt,
      message: "Created fresh replacement agent with handoff summary and archived old agent.",
    };
  }

  drainQueuedAction(
    paseo: PaseoApi,
    agentId: string,
  ): Promise<{ ran: boolean; action: QueuedAction | null }> {
    return this.#serialized(agentId, async () => {
      await this.#store.load();
      const action = this.#store.get(agentId)?.queuedAction ?? null;
      if (!action) {
        return { ran: false, action: null };
      }

      const ref = paseo.agents.ref(agentId);
      let refreshed = await ref.refresh().catch(() => null);
      let agent = refreshed?.agent ?? null;
      if (agent && isAgentBusyStatus(agent.status)) {
        // Brief settle wait in case status transitions right after agent.turn.after fires.
        await delay(TURN_SETTLE_DELAY_MS);
        refreshed = await ref.refresh().catch(() => null);
        agent = refreshed?.agent ?? null;
      }

      if (!agent || agent.archivedAt) {
        this.#store.setQueuedAction(agentId, null, this.#now().toISOString());
        return { ran: false, action };
      }

      if (agent.cwd && !(await this.#dirExists(agent.cwd))) {
        this.#store.setQueuedAction(agentId, null, this.#now().toISOString());
        console.warn(
          `[context-guard] Dropped queued ${action} for ${agentId}: working directory no longer exists (${agent.cwd})`,
        );
        return { ran: false, action };
      }

      // If another turn genuinely started, keep the action queued for when it finishes.
      if (isAgentBusyStatus(agent.status)) {
        return { ran: false, action };
      }

      // Clear before executing to avoid re-triggering on /compact's own turn completion.
      this.#store.setQueuedAction(agentId, null, this.#now().toISOString());

      try {
        if (action === "compact") {
          const res = await this.#executeCompact(paseo, agentId, agent);
          console.log(`[context-guard] Ran queued compact for ${agentId}: ${res.message}`);
          return { ran: res.ok, action };
        }
        const res = await this.#executeHandoffAndArchive(paseo, agentId, agent);
        console.log(
          `[context-guard] Ran queued handoff & archive for ${agentId} -> ${res.newAgentId ?? "none"}: ${res.message}`,
        );
        return { ran: res.ok, action };
      } catch (error) {
        console.error(`[context-guard] Queued action (${action}) failed for ${agentId}:`, error);
        return { ran: false, action };
      }
    });
  }

  compactAgent(
    paseo: PaseoApi,
    agentId: string,
  ): Promise<{ ok: boolean; queued: boolean; commandSent: string; message: string }> {
    return this.#serialized(agentId, async () => {
      await this.#store.load();
      const ref = paseo.agents.ref(agentId);
      const refreshed = await ref.refresh();
      const agent = refreshed?.agent;
      if (!agent) {
        throw new Error(`Agent ${agentId} not found.`);
      }
      if (agent.archivedAt) {
        this.#store.delete(agentId);
        this.#lastAutoActionAt.delete(agentId);
        this.#pendingCompactTurns.delete(agentId);
        return {
          ok: false,
          queued: false,
          commandSent: "",
          message: "Agent is already archived.",
        };
      }
      if (agent.cwd && !(await this.#dirExists(agent.cwd))) {
        return {
          ok: false,
          queued: false,
          commandSent: "",
          message: `Working directory no longer exists (${agent.cwd}) — archive this agent instead.`,
        };
      }
      if (isAgentBusyStatus(agent.status)) {
        this.#store.setQueuedAction(agentId, "compact", this.#now().toISOString());
        return {
          ok: true,
          queued: true,
          commandSent: "",
          message: "Queued /compact — will run automatically when the current turn finishes.",
        };
      }

      this.#store.setQueuedAction(agentId, null, this.#now().toISOString());
      return this.#executeCompact(paseo, agentId, agent);
    });
  }

  archiveAgent(
    paseo: PaseoApi,
    agentId: string,
  ): Promise<{ ok: boolean; archivedAt: string }> {
    return this.#serialized(agentId, async () => {
      await this.#store.load();
      const res = await paseo.agents.ref(agentId).archive();
      this.#store.delete(agentId);
      return {
        ok: true,
        archivedAt: res.archivedAt,
      };
    });
  }

  handoffAndArchiveAgent(
    paseo: PaseoApi,
    agentId: string,
  ): Promise<{
    ok: boolean;
    queued: boolean;
    newAgentId: string | null;
    archivedAt: string | null;
    message: string;
  }> {
    return this.#serialized(agentId, async () => {
      await this.#store.load();
      const ref = paseo.agents.ref(agentId);
      const refreshed = await ref.refresh();
      const agent = refreshed?.agent;
      if (!agent) {
        throw new Error(`Agent ${agentId} not found.`);
      }
      if (agent.archivedAt) {
        this.#store.delete(agentId);
        this.#lastAutoActionAt.delete(agentId);
        this.#pendingCompactTurns.delete(agentId);
        return {
          ok: false,
          queued: false,
          newAgentId: null,
          archivedAt: agent.archivedAt,
          message: "Agent is already archived.",
        };
      }
      if (agent.cwd && !(await this.#dirExists(agent.cwd))) {
        return {
          ok: false,
          queued: false,
          newAgentId: null,
          archivedAt: null,
          message: `Working directory no longer exists (${agent.cwd}) — archive this agent instead.`,
        };
      }
      if (isAgentBusyStatus(agent.status)) {
        this.#store.setQueuedAction(agentId, "handoff_archive", this.#now().toISOString());
        return {
          ok: true,
          queued: true,
          newAgentId: null,
          archivedAt: null,
          message:
            "Queued handoff & archive — will run automatically when the current turn finishes.",
        };
      }

      this.#store.setQueuedAction(agentId, null, this.#now().toISOString());
      return this.#executeHandoffAndArchive(paseo, agentId, agent);
    });
  }

  cancelQueuedAction(agentId: string): Promise<{ ok: boolean; message: string }> {
    return this.#serialized(agentId, async () => {
      await this.#store.load();
      const hadQueued = this.#store.get(agentId)?.queuedAction != null;
      this.#store.setQueuedAction(agentId, null, this.#now().toISOString());
      return {
        ok: true,
        message: hadQueued ? "Canceled queued action." : "No queued action to cancel.",
      };
    });
  }

  async compactAll(
    paseo: PaseoApi,
    settings: ContextGuardSettings,
    scope: BulkScope = "attention",
    workspaceId?: string,
  ): Promise<BulkActionResult> {
    return this.#runBulkAction(paseo, settings, scope, "compact", workspaceId);
  }

  async handoffAll(
    paseo: PaseoApi,
    settings: ContextGuardSettings,
    scope: BulkScope = "attention",
    workspaceId?: string,
  ): Promise<BulkActionResult> {
    return this.#runBulkAction(paseo, settings, scope, "handoff_archive", workspaceId);
  }

  async #runBulkAction(
    paseo: PaseoApi,
    settings: ContextGuardSettings,
    scope: BulkScope,
    action: QueuedAction,
    workspaceId?: string,
  ): Promise<BulkActionResult> {
    const snapshot = await this.getSnapshot(paseo, settings, workspaceId);
    const targets = snapshot.agents.filter((agent) =>
      scope === "evict" ? agent.level === "evict" : agent.level !== "ok",
    );

    if (targets.length === 0) {
      return {
        ok: true,
        executedCount: 0,
        queuedCount: 0,
        skippedCount: 0,
        failedCount: 0,
        message:
          action === "compact"
            ? "No flagged agents to compact."
            : "No flagged agents to hand off.",
      };
    }

    let executedCount = 0;
    let queuedCount = 0;
    let skippedCount = 0;
    let missingDirCount = 0;
    let failedCount = 0;
    let firstFailureReason: string | null = null;

    for (const target of targets) {
      if (target.cwdMissing) {
        skippedCount += 1;
        missingDirCount += 1;
        continue;
      }
      try {
        const res =
          action === "compact"
            ? await this.compactAgent(paseo, target.agentId)
            : await this.handoffAndArchiveAgent(paseo, target.agentId);
        if (!res.ok) {
          skippedCount += 1;
        } else if (res.queued) {
          queuedCount += 1;
        } else {
          executedCount += 1;
        }
      } catch (error) {
        failedCount += 1;
        if (!firstFailureReason) {
          firstFailureReason = error instanceof Error ? error.message : String(error);
        }
        console.error(
          `[context-guard] Bulk ${action} failed for ${target.agentId}:`,
          error,
        );
      }
    }

    const parts: string[] = [];
    const verb = action === "compact" ? "Compacted" : "Handed off & archived";
    if (executedCount > 0) {
      parts.push(`${verb} ${executedCount} ${executedCount === 1 ? "agent" : "agents"}`);
    }
    if (queuedCount > 0) {
      parts.push(`queued ${queuedCount} running ${queuedCount === 1 ? "agent" : "agents"}`);
    }
    if (missingDirCount > 0) {
      parts.push(
        `skipped ${missingDirCount} with missing directory (archive to clean up)`,
      );
    }
    const otherSkipped = skippedCount - missingDirCount;
    if (otherSkipped > 0) {
      parts.push(`skipped ${otherSkipped}`);
    }
    if (failedCount > 0) {
      parts.push(
        firstFailureReason
          ? `${failedCount} failed (${firstFailureReason})`
          : `${failedCount} failed`,
      );
    }

    return {
      ok: failedCount === 0,
      executedCount,
      queuedCount,
      skippedCount,
      failedCount,
      message: parts.length > 0 ? `${parts.join(", ")}.` : "No changes applied.",
    };
  }

  resetCounter(agentId: string): Promise<{ ok: boolean }> {
    return this.#serialized(agentId, async () => {
      await this.#store.load();
      this.#store.reset(agentId, this.#now().toISOString());
      return { ok: true };
    });
  }
}
