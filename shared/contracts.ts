import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { autoActionSchema, type ContextGuardSettings } from "./settings.js";

export const healthLevelSchema = z.enum(["ok", "warn", "evict"]);
export type HealthLevel = z.infer<typeof healthLevelSchema>;

export const evictionReasonSchema = z.enum([
  "context_evict",
  "calls_evict",
  "context_warn",
  "calls_warn",
]);
export type EvictionReason = z.infer<typeof evictionReasonSchema>;

export const queuedActionSchema = z.enum(["compact", "handoff_archive"]);
export type QueuedAction = z.infer<typeof queuedActionSchema>;

export const agentContextReportSchema = z.object({
  agentId: z.string(),
  workspaceId: z.string().nullable(),
  workspaceName: z.string(),
  title: z.string(),
  provider: z.string(),
  model: z.string().nullable(),
  status: z.string(),
  cwd: z.string(),
  cwdMissing: z.boolean().default(false),
  background: z.boolean(),
  contextTokens: z.number().int().nonnegative(),
  contextMaxTokens: z.number().int().nonnegative().nullable(),
  contextRatio: z.number().nonnegative().nullable(),
  calls: z.number().int().nonnegative(),
  turns: z.number().int().nonnegative(),
  cumulativeInputTokens: z.number().int().nonnegative(),
  cumulativeCachedTokens: z.number().int().nonnegative(),
  cumulativeOutputTokens: z.number().int().nonnegative(),
  totalCostUsd: z.number().nonnegative().nullable(),
  replayMultiplier: z.number().nonnegative(),
  level: healthLevelSchema,
  reasons: z.array(evictionReasonSchema),
  queuedAction: queuedActionSchema.nullable(),
  updatedAt: z.string(),
});
export type AgentContextReport = z.infer<typeof agentContextReportSchema>;

export const workspaceContextSummarySchema = z.object({
  workspaceId: z.string(),
  workspaceName: z.string(),
  level: healthLevelSchema,
  evictCount: z.number().int().nonnegative(),
  warnCount: z.number().int().nonnegative(),
  activeCount: z.number().int().nonnegative(),
  maxContextTokens: z.number().int().nonnegative(),
  maxCalls: z.number().int().nonnegative(),
  topAgentId: z.string().nullable(),
});
export type WorkspaceContextSummary = z.infer<typeof workspaceContextSummarySchema>;

export const snapshotOutputSchema = z.object({
  generatedAt: z.string(),
  settings: z.object({
    warnContextTokens: z.number().int(),
    evictContextTokens: z.number().int(),
    warnCalls: z.number().int(),
    evictCalls: z.number().int(),
    includeBackgroundAgents: z.boolean(),
    autoAction: autoActionSchema,
  }),
  totals: z.object({
    activeAgents: z.number().int().nonnegative(),
    evictCount: z.number().int().nonnegative(),
    warnCount: z.number().int().nonnegative(),
    queuedCount: z.number().int().nonnegative(),
    highestContextTokens: z.number().int().nonnegative(),
    highestCalls: z.number().int().nonnegative(),
  }),
  agents: z.array(agentContextReportSchema),
  workspaces: z.record(z.string(), workspaceContextSummarySchema),
});
export type ContextGuardSnapshot = z.infer<typeof snapshotOutputSchema>;

export const snapshotRpc = defineRpc({
  name: "guard.snapshot",
  input: z.object({
    workspaceId: z.string().optional(),
  }),
  output: snapshotOutputSchema,
});

export const compactAgentRpc = defineRpc({
  name: "guard.compact",
  input: z.object({
    agentId: z.string().min(1),
  }),
  output: z.object({
    ok: z.boolean(),
    queued: z.boolean(),
    commandSent: z.string(),
    message: z.string(),
  }),
});

export const archiveAgentRpc = defineRpc({
  name: "guard.archive",
  input: z.object({
    agentId: z.string().min(1),
  }),
  output: z.object({
    ok: z.boolean(),
    archivedAt: z.string(),
  }),
});

export const handoffAndArchiveRpc = defineRpc({
  name: "guard.handoff_and_archive",
  input: z.object({
    agentId: z.string().min(1),
  }),
  output: z.object({
    ok: z.boolean(),
    queued: z.boolean(),
    newAgentId: z.string().nullable(),
    archivedAt: z.string().nullable(),
    message: z.string(),
  }),
});

export const cancelQueuedActionRpc = defineRpc({
  name: "guard.cancel_queued",
  input: z.object({
    agentId: z.string().min(1),
  }),
  output: z.object({
    ok: z.boolean(),
    message: z.string(),
  }),
});

export const bulkScopeSchema = z.enum(["evict", "attention"]);
export type BulkScope = z.infer<typeof bulkScopeSchema>;

const bulkActionOutputSchema = z.object({
  ok: z.boolean(),
  executedCount: z.number().int().nonnegative(),
  queuedCount: z.number().int().nonnegative(),
  skippedCount: z.number().int().nonnegative(),
  failedCount: z.number().int().nonnegative(),
  message: z.string(),
});

export const compactAllRpc = defineRpc({
  name: "guard.compact_all",
  input: z.object({
    scope: bulkScopeSchema.default("attention"),
    workspaceId: z.string().optional(),
  }),
  output: bulkActionOutputSchema,
});

export const handoffAllRpc = defineRpc({
  name: "guard.handoff_all",
  input: z.object({
    scope: bulkScopeSchema.default("attention"),
    workspaceId: z.string().optional(),
  }),
  output: bulkActionOutputSchema,
});

export const resetCounterRpc = defineRpc({
  name: "guard.reset_counter",
  input: z.object({
    agentId: z.string().min(1),
  }),
  output: z.object({
    ok: z.boolean(),
  }),
});

const BASELINE_CONTEXT_TOKENS = 50_000;

export function computeReplayMultiplier(contextTokens: number): number {
  if (contextTokens <= 0) return 1;
  return Math.max(1, Math.round((contextTokens / BASELINE_CONTEXT_TOKENS) * 10) / 10);
}

export function evaluateHealth(
  contextTokens: number,
  calls: number,
  settings: Pick<
    ContextGuardSettings,
    "warnContextTokens" | "evictContextTokens" | "warnCalls" | "evictCalls"
  >,
): { level: HealthLevel; reasons: EvictionReason[] } {
  const evictCtx = Math.max(settings.evictContextTokens, settings.warnContextTokens);
  const evictCalls = Math.max(settings.evictCalls, settings.warnCalls);
  const reasons: EvictionReason[] = [];

  if (contextTokens >= evictCtx) {
    reasons.push("context_evict");
  } else if (contextTokens >= settings.warnContextTokens) {
    reasons.push("context_warn");
  }

  if (calls >= evictCalls) {
    reasons.push("calls_evict");
  } else if (calls >= settings.warnCalls) {
    reasons.push("calls_warn");
  }

  if (reasons.includes("context_evict") || reasons.includes("calls_evict")) {
    return { level: "evict", reasons };
  }
  if (reasons.includes("context_warn") || reasons.includes("calls_warn")) {
    return { level: "warn", reasons };
  }
  return { level: "ok", reasons };
}

export function severityRank(level: HealthLevel): number {
  if (level === "evict") return 2;
  if (level === "warn") return 1;
  return 0;
}

export function formatTokens(tokens: number): string {
  if (tokens >= 1_000_000) {
    return `${(tokens / 1_000_000).toFixed(tokens >= 10_000_000 ? 1 : 2)}M`;
  }
  if (tokens >= 1_000) {
    return `${Math.round(tokens / 1_000)}k`;
  }
  return String(tokens);
}
