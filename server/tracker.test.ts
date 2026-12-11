import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PaseoApi } from "@getpaseo/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CounterStore } from "./store.js";
import { ContextGuardTracker } from "./tracker.js";
import {
  isValidSessionId,
  parseAntigravityTranscript,
  parseClaudeTranscript,
} from "./transcript-probe.js";

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

describe("transcript parsers", () => {
  it("deduplicates streaming Claude chunks by message id and keeps latest context", () => {
    const jsonl = [
      JSON.stringify({
        type: "assistant",
        message: {
          id: "msg_1",
          usage: {
            input_tokens: 5,
            cache_creation_input_tokens: 40_000,
            cache_read_input_tokens: 10_000,
            output_tokens: 50,
          },
        },
      }),
      JSON.stringify({
        type: "assistant",
        message: {
          id: "msg_1",
          usage: {
            input_tokens: 5,
            cache_creation_input_tokens: 40_000,
            cache_read_input_tokens: 10_000,
            output_tokens: 320,
          },
        },
      }),
      JSON.stringify({
        type: "assistant",
        message: {
          id: "msg_2",
          usage: {
            input_tokens: 10,
            cache_creation_input_tokens: 15_000,
            cache_read_input_tokens: 150_000,
            output_tokens: 400,
          },
        },
      }),
    ].join("\n");

    const parsed = parseClaudeTranscript(jsonl);
    expect(parsed.calls).toBe(2);
    expect(parsed.lastContextTokens).toBe(165_010);
    expect(parsed.cumulativeOutputTokens).toBe(720);
  });

  it("parses Antigravity PLANNER_RESPONSE steps", () => {
    const jsonl = [
      JSON.stringify({
        type: "PLANNER_RESPONSE",
        input_tokens: 18_000,
        cache_read_tokens: 0,
        output_tokens: 500,
      }),
      JSON.stringify({
        type: "PLANNER_RESPONSE",
        input_tokens: 2_000,
        cache_read_tokens: 130_000,
        output_tokens: 900,
      }),
    ].join("\n");

    const parsed = parseAntigravityTranscript(jsonl);
    expect(parsed.calls).toBe(2);
    expect(parsed.lastContextTokens).toBe(132_000);
    expect(parsed.cumulativeOutputTokens).toBe(1_400);
  });
});

describe("ContextGuardTracker", () => {
  it("ranks evict agents above warn/ok and supports compact + archive", async () => {
    const dir = await mkdtemp(join(tmpdir(), "context-guard-test-"));
    tempDirs.push(dir);

    const store = new CounterStore(join(dir, "state.json"));
    const tracker = new ContextGuardTracker(store, undefined, undefined, async () => true);

    const sendMock = vi.fn().mockResolvedValue(undefined);
    const archiveMock = vi.fn().mockResolvedValue({ archivedAt: "2026-12-11T12:00:00Z" });
    const fakeAgents = [
      {
        id: "ag_ok",
        workspaceId: "wks_1",
        provider: "claude",
        model: "claude-sonnet-5-5",
        status: "idle",
        cwd: "/repo/a",
        title: "Small task",
        background: false,
        archivedAt: null,
        updatedAt: "2026-12-11T11:00:00Z",
        lastUsage: { contextWindowUsedTokens: 42_000, contextWindowMaxTokens: 200_000 },
      },
      {
        id: "ag_evict",
        workspaceId: "wks_2",
        provider: "claude",
        model: "claude-opus-5-5",
        status: "idle",
        cwd: "/repo/b",
        title: "Long orchestrator",
        background: false,
        archivedAt: null,
        updatedAt: "2026-12-11T11:05:00Z",
        lastUsage: { contextWindowUsedTokens: 280_000, contextWindowMaxTokens: 1_000_000 },
      },
    ];

    const paseo = {
      agents: {
        list: vi.fn().mockResolvedValue({
          entries: fakeAgents.map((agent) => ({ agent })),
        }),
        ref: vi.fn((id: string) => ({
          refresh: vi.fn().mockResolvedValue({
            agent: fakeAgents.find((a) => a.id === id),
          }),
          send: sendMock,
          archive: archiveMock,
        })),
      },
      workspaces: {
        list: vi.fn().mockResolvedValue({
          entries: [
            { id: "wks_1", title: "Workspace A", cwd: "/repo/a" },
            { id: "wks_2", title: "Workspace B", cwd: "/repo/b" },
          ],
        }),
      },
    } as unknown as PaseoApi;

    const snap = await tracker.getSnapshot(paseo);
    expect(snap.totals.activeAgents).toBe(2);
    expect(snap.totals.evictCount).toBe(1);
    expect(snap.agents[0]?.agentId).toBe("ag_evict");
    expect(snap.agents[0]?.level).toBe("evict");
    expect(snap.workspaces["wks_2"]?.level).toBe("evict");
    expect(snap.workspaces["wks_1"]?.level).toBe("ok");

    const compactRes = await tracker.compactAgent(paseo, "ag_evict");
    expect(compactRes.ok).toBe(true);
    expect(compactRes.commandSent).toBe("/compact");
    expect(sendMock).toHaveBeenCalledWith("/compact");

    const archiveRes = await tracker.archiveAgent(paseo, "ag_evict");
    expect(archiveRes.ok).toBe(true);
    expect(archiveMock).toHaveBeenCalledTimes(1);
    await store.flush();
  });

  it("serializes concurrent CounterStore loads and rejects traversal session IDs", async () => {
    expect(isValidSessionId("abc-123_def.456")).toBe(true);
    expect(isValidSessionId("../etc/passwd")).toBe(false);
    expect(isValidSessionId("foo/bar")).toBe(false);
    expect(isValidSessionId("a..b")).toBe(false);

    const dir = await mkdtemp(join(tmpdir(), "context-guard-store-"));
    tempDirs.push(dir);
    const statePath = join(dir, "state.json");
    await writeFile(
      statePath,
      JSON.stringify({
        version: 1,
        agents: {
          ag_existing: {
            turns: 12,
            calls: 45,
            lastContextTokens: 130_000,
            contextMaxTokens: 200_000,
            cumulativeInputTokens: 200_000,
            cumulativeCachedTokens: 500_000,
            cumulativeOutputTokens: 10_000,
            totalCostUsd: 1.5,
            updatedAt: "2026-12-11T10:00:00Z",
            resetAt: null,
          },
        },
      }),
      "utf8",
    );

    const store = new CounterStore(statePath);
    await Promise.all([store.load(), store.load(), store.load()]);
    expect(store.get("ag_existing")?.calls).toBe(45);
    expect(store.get("ag_existing")?.lastContextTokens).toBe(130_000);
  });

  it("clears flagged status after resetCounter until a newer turn updates the agent", async () => {
    const dir = await mkdtemp(join(tmpdir(), "context-guard-reset-"));
    tempDirs.push(dir);
    const store = new CounterStore(join(dir, "state.json"));
    const tracker = new ContextGuardTracker(
      store,
      undefined,
      () => new Date("2026-12-11T12:00:00Z"),
      async () => true,
    );

    const fakeAgent = {
      id: "ag_big",
      workspaceId: "wks_1",
      provider: "claude",
      model: "claude-sonnet-5-5",
      status: "idle",
      cwd: "/repo/a",
      title: "Large agent",
      background: false,
      archivedAt: null,
      updatedAt: "2026-12-11T11:55:00Z",
      lastUsage: { contextWindowUsedTokens: 280_000, contextWindowMaxTokens: 1_000_000 },
    };

    const paseo = {
      agents: {
        list: vi.fn().mockResolvedValue({ entries: [{ agent: fakeAgent }] }),
      },
      workspaces: {
        list: vi.fn().mockResolvedValue({ entries: [] }),
      },
    } as unknown as PaseoApi;

    expect((await tracker.getSnapshot(paseo)).agents[0]?.level).toBe("evict");
    await tracker.resetCounter("ag_big");
    const afterReset = await tracker.getSnapshot(paseo);
    expect(afterReset.agents[0]?.level).toBe("ok");
    expect(afterReset.agents[0]?.contextTokens).toBe(0);
    await store.flush();
  });

  it("creates a fresh replacement agent with handoff summary before archiving the old agent", async () => {
    const dir = await mkdtemp(join(tmpdir(), "context-guard-handoff-"));
    tempDirs.push(dir);
    const store = new CounterStore(join(dir, "state.json"));
    const tracker = new ContextGuardTracker(store, undefined, undefined, async () => true);

    const callOrder: string[] = [];
    const createAgentMock = vi.fn().mockImplementation(async (opts: { prompt?: string; title?: string }) => {
      callOrder.push("create");
      expect(opts.title).toContain("(continued)");
      expect(opts.prompt).toContain("Implement billing webhook");
      expect(opts.prompt).toContain("Added signature validation");
      return { id: "ag_fresh_123" };
    });
    const archiveMock = vi.fn().mockImplementation(async () => {
      callOrder.push("archive");
      return { archivedAt: "2026-12-11T12:15:00Z" };
    });

    const oldAgent = {
      id: "ag_bloated",
      workspaceId: "wks_billing",
      provider: "claude",
      model: "claude-sonnet-5-5",
      currentModeId: "bypassPermissions",
      thinkingOptionId: "medium",
      status: "idle",
      cwd: "/repo/billing",
      title: "Billing webhook",
      background: false,
      archivedAt: null,
      updatedAt: "2026-12-11T12:10:00Z",
      lastUsage: { contextWindowUsedTokens: 210_000 },
    };

    const paseo = {
      agents: {
        ref: vi.fn(() => ({
          refresh: vi.fn().mockResolvedValue({ agent: oldAgent }),
          archive: archiveMock,
          timeline: {
            refetch: vi.fn().mockResolvedValue({
              entries: [
                { item: { type: "user_message", text: "Implement billing webhook with HMAC verification." } },
                { item: { type: "assistant_message", text: "Added signature validation and unit tests; remaining step is retry handling." } },
              ],
            }),
          },
        })),
      },
      workspaces: {
        ref: vi.fn(() => ({
          agents: { create: createAgentMock },
        })),
      },
    } as unknown as PaseoApi;

    const res = await tracker.handoffAndArchiveAgent(paseo, "ag_bloated");
    expect(res.ok).toBe(true);
    expect(res.newAgentId).toBe("ag_fresh_123");
    expect(callOrder).toEqual(["create", "archive"]);
    await store.flush();
  });

  it("triggers auto-action once when over evict threshold and enforces cooldown", async () => {
    const dir = await mkdtemp(join(tmpdir(), "context-guard-auto-"));
    tempDirs.push(dir);
    let nowMs = Date.parse("2026-12-11T12:00:00Z");
    const store = new CounterStore(join(dir, "state.json"));
    const tracker = new ContextGuardTracker(store, undefined, () => new Date(nowMs), async () => true);

    const sendMock = vi.fn().mockResolvedValue(undefined);
    const paseo = {
      agents: {
        ref: vi.fn(() => ({
          refresh: vi.fn().mockResolvedValue({
            agent: {
              id: "ag_auto",
              provider: "claude",
              status: "idle",
              cwd: "/repo/x",
            },
          }),
          send: sendMock,
        })),
      },
    } as unknown as PaseoApi;

    const overLimit = {
      turns: 10,
      calls: 70,
      lastContextTokens: 180_000,
      contextMaxTokens: 200_000,
      cumulativeInputTokens: 0,
      cumulativeCachedTokens: 0,
      cumulativeOutputTokens: 0,
      totalCostUsd: null,
      updatedAt: "2026-12-11T12:00:00Z",
      resetAt: null,
      queuedAction: null,
    };

    const settings = {
      warnContextTokens: 120_000,
      evictContextTokens: 150_000,
      warnCalls: 40,
      evictCalls: 60,
      includeBackgroundAgents: true,
      autoAction: "compact" as const,
    };

    const first = await tracker.maybeRunAutoAction(paseo, "ag_auto", overLimit, settings);
    expect(first.triggered).toBe(true);
    expect(sendMock).toHaveBeenCalledTimes(1);

    // Immediate second call within 5-minute cooldown must be skipped
    nowMs += 60_000;
    const second = await tracker.maybeRunAutoAction(paseo, "ag_auto", overLimit, settings);
    expect(second.triggered).toBe(false);
    expect(sendMock).toHaveBeenCalledTimes(1);
    await store.flush();
  });

  it("enqueues handoff for a running agent and drains it once the turn finishes", async () => {
    const dir = await mkdtemp(join(tmpdir(), "context-guard-queue-"));
    tempDirs.push(dir);
    const store = new CounterStore(join(dir, "state.json"));
    const tracker = new ContextGuardTracker(store, undefined, undefined, async () => true);

    let agentStatus: "running" | "idle" = "running";
    const createAgentMock = vi.fn().mockResolvedValue({ id: "ag_replacement" });
    const archiveMock = vi.fn().mockResolvedValue({ archivedAt: "2026-12-11T12:30:00Z" });

    const makeAgent = () => ({
      id: "ag_busy",
      workspaceId: "wks_1",
      provider: "claude",
      model: "claude-sonnet-5-5",
      status: agentStatus,
      cwd: "/repo/a",
      title: "Busy task",
      background: false,
      archivedAt: null,
      updatedAt: "2026-12-11T12:20:00Z",
      lastUsage: { contextWindowUsedTokens: 190_000 },
    });

    const paseo = {
      agents: {
        list: vi.fn().mockImplementation(async () => ({ entries: [{ agent: makeAgent() }] })),
        ref: vi.fn(() => ({
          refresh: vi.fn().mockImplementation(async () => ({ agent: makeAgent() })),
          archive: archiveMock,
          timeline: {
            refetch: vi.fn().mockResolvedValue({
              entries: [
                { item: { type: "user_message", text: "Refactor auth middleware" } },
                { item: { type: "assistant_message", text: "Updated middleware and tests." } },
              ],
            }),
          },
        })),
      },
      workspaces: {
        list: vi.fn().mockResolvedValue({ entries: [] }),
        ref: vi.fn(() => ({ agents: { create: createAgentMock } })),
      },
    } as unknown as PaseoApi;

    const queued = await tracker.handoffAndArchiveAgent(paseo, "ag_busy");
    expect(queued.ok).toBe(true);
    expect(queued.queued).toBe(true);
    expect(createAgentMock).not.toHaveBeenCalled();

    const snap = await tracker.getSnapshot(paseo);
    expect(snap.totals.queuedCount).toBe(1);
    expect(snap.agents[0]?.queuedAction).toBe("handoff_archive");

    // Once the running turn ends, draining executes the handoff and archives the old agent.
    agentStatus = "idle";
    const drained = await tracker.drainQueuedAction(paseo, "ag_busy");
    expect(drained.ran).toBe(true);
    expect(drained.action).toBe("handoff_archive");
    expect(createAgentMock).toHaveBeenCalledTimes(1);
    expect(archiveMock).toHaveBeenCalledTimes(1);
    await store.flush();
  });

  it("cancels a queued action and supports bulk compactAll/handoffAll across idle and running agents", async () => {
    const dir = await mkdtemp(join(tmpdir(), "context-guard-bulk-"));
    tempDirs.push(dir);
    const store = new CounterStore(join(dir, "state.json"));
    const tracker = new ContextGuardTracker(store, undefined, undefined, async () => true);

    const sendMock = vi.fn().mockResolvedValue(undefined);
    const agents = [
      {
        id: "ag_idle_evict",
        workspaceId: "wks_1",
        provider: "claude",
        model: "claude-sonnet-5-5",
        status: "idle",
        cwd: "/repo/a",
        title: "Idle bloated",
        background: false,
        archivedAt: null,
        updatedAt: "2026-12-11T12:20:00Z",
        lastUsage: { contextWindowUsedTokens: 170_000 },
      },
      {
        id: "ag_running_warn",
        workspaceId: "wks_1",
        provider: "claude",
        model: "claude-sonnet-5-5",
        status: "running",
        cwd: "/repo/a",
        title: "Running warn",
        background: false,
        archivedAt: null,
        updatedAt: "2026-12-11T12:21:00Z",
        lastUsage: { contextWindowUsedTokens: 130_000 },
      },
      {
        id: "ag_healthy",
        workspaceId: "wks_1",
        provider: "claude",
        model: "claude-sonnet-5-5",
        status: "idle",
        cwd: "/repo/a",
        title: "Healthy",
        background: false,
        archivedAt: null,
        updatedAt: "2026-12-11T12:22:00Z",
        lastUsage: { contextWindowUsedTokens: 30_000 },
      },
    ];

    const paseo = {
      agents: {
        list: vi.fn().mockResolvedValue({ entries: agents.map((agent) => ({ agent })) }),
        ref: vi.fn((id: string) => ({
          refresh: vi.fn().mockResolvedValue({ agent: agents.find((a) => a.id === id) }),
          send: sendMock,
        })),
      },
      workspaces: {
        list: vi.fn().mockResolvedValue({ entries: [] }),
      },
    } as unknown as PaseoApi;

    const settings = {
      warnContextTokens: 120_000,
      evictContextTokens: 150_000,
      warnCalls: 40,
      evictCalls: 60,
      includeBackgroundAgents: true,
      autoAction: "off" as const,
    };

    const bulk = await tracker.compactAll(paseo, settings, "attention");
    expect(bulk.ok).toBe(true);
    expect(bulk.executedCount).toBe(1);
    expect(bulk.queuedCount).toBe(1);
    expect(sendMock).toHaveBeenCalledTimes(1);

    expect(store.get("ag_running_warn")?.queuedAction).toBe("compact");
    const canceled = await tracker.cancelQueuedAction("ag_running_warn");
    expect(canceled.ok).toBe(true);
    expect(store.get("ag_running_warn")?.queuedAction).toBeNull();
    await store.flush();
  });

  it("drops contextTokens after compaction instead of ratcheting upward and skips /compact's own turn", async () => {
    const dir = await mkdtemp(join(tmpdir(), "context-guard-drop-"));
    tempDirs.push(dir);
    let nowMs = Date.parse("2026-12-11T12:00:00Z");
    const store = new CounterStore(join(dir, "state.json"));
    const tracker = new ContextGuardTracker(store, undefined, () => new Date(nowMs), async () => true);

    let liveTokens = 260_000;
    const sendMock = vi.fn().mockResolvedValue(undefined);
    const makeAgent = () => ({
      id: "ag_compact_loop",
      workspaceId: "wks_1",
      provider: "claude",
      model: "claude-sonnet-5-5",
      status: "idle",
      cwd: "/repo/a",
      title: "Compactable agent",
      background: false,
      archivedAt: null,
      updatedAt: new Date(nowMs).toISOString(),
      lastUsage: { contextWindowUsedTokens: liveTokens, contextWindowMaxTokens: 1_000_000 },
    });

    const paseo = {
      agents: {
        list: vi.fn().mockImplementation(async () => ({ entries: [{ agent: makeAgent() }] })),
        ref: vi.fn(() => ({
          refresh: vi.fn().mockImplementation(async () => ({ agent: makeAgent() })),
          send: sendMock,
        })),
      },
      workspaces: { list: vi.fn().mockResolvedValue({ entries: [] }) },
    } as unknown as PaseoApi;

    type TurnAfterFn = (
      event: { agent: ReturnType<typeof makeAgent>; outcome: { kind: string } },
      ctx: { paseo: PaseoApi },
    ) => Promise<void>;
    const hooks = new Map<string, TurnAfterFn>();
    const fakeServer = {
      addHook: vi.fn((event: string, handler: TurnAfterFn) => {
        hooks.set(event, handler);
        return () => {};
      }),
    };

    const settings = {
      warnContextTokens: 150_000,
      evictContextTokens: 250_000,
      warnCalls: 80,
      evictCalls: 120,
      includeBackgroundAgents: true,
      autoAction: "compact" as const,
    };

    tracker.registerHooks(fakeServer as never, async () => settings);
    const turnAfterHandler = hooks.get("agent.turn.after");
    expect(turnAfterHandler).toBeDefined();

    // Turn 1 hits 260k -> triggers auto-compact once.
    await turnAfterHandler!({ agent: makeAgent(), outcome: { kind: "completed" } }, { paseo });
    expect(sendMock).toHaveBeenCalledTimes(1);

    // /compact's own turn finishes while provider still reports 260k -> must NOT re-populate or re-compact.
    nowMs += 10 * 60_000; // even past cooldown
    await turnAfterHandler!({ agent: makeAgent(), outcome: { kind: "completed" } }, { paseo });
    expect(sendMock).toHaveBeenCalledTimes(1);
    expect(store.get("ag_compact_loop")?.lastContextTokens).toBe(0);

    // Next real turn reports compacted 48k -> must record 48k (not ratcheted 260k) and stay healthy.
    nowMs += 60_000;
    liveTokens = 48_000;
    await turnAfterHandler!({ agent: makeAgent(), outcome: { kind: "completed" } }, { paseo });
    expect(sendMock).toHaveBeenCalledTimes(1);
    expect(store.get("ag_compact_loop")?.lastContextTokens).toBe(48_000);
    const snap = await tracker.getSnapshot(paseo, settings);
    expect(snap.agents[0]?.contextTokens).toBe(48_000);
    expect(snap.agents[0]?.level).toBe("ok");
    await store.flush();
  });

  it("refuses compact/handoff on archived agents and skips missing-cwd agents in bulk handoffAll", async () => {
    const dir = await mkdtemp(join(tmpdir(), "context-guard-orphan-"));
    tempDirs.push(dir);
    const store = new CounterStore(join(dir, "state.json"));
    const tracker = new ContextGuardTracker(
      store,
      undefined,
      undefined,
      async (p) => p === "/repo/exists",
    );

    const createMock = vi.fn().mockResolvedValue({ id: "ag_new" });
    const archiveMock = vi.fn().mockResolvedValue({ archivedAt: "2026-12-11T13:00:00Z" });
    const sendMock = vi.fn().mockResolvedValue(undefined);

    const agents = [
      {
        id: "ag_missing_cwd",
        workspaceId: "wks_1",
        provider: "claude",
        model: "claude-sonnet-5-5",
        status: "closed",
        cwd: "/repo/deleted-worktree",
        title: "Orphaned ticksim",
        background: false,
        archivedAt: null,
        updatedAt: "2026-12-11T12:00:00Z",
        lastUsage: { contextWindowUsedTokens: 300_000 },
      },
      {
        id: "ag_valid_cwd",
        workspaceId: "wks_1",
        provider: "claude",
        model: "claude-sonnet-5-5",
        status: "idle",
        cwd: "/repo/exists",
        title: "Valid agent",
        background: false,
        archivedAt: null,
        updatedAt: "2026-12-11T12:01:00Z",
        lastUsage: { contextWindowUsedTokens: 280_000 },
      },
      {
        id: "ag_already_archived",
        workspaceId: "wks_1",
        provider: "claude",
        model: "claude-sonnet-5-5",
        status: "idle",
        cwd: "/repo/exists",
        title: "Archived agent",
        background: false,
        archivedAt: "2026-12-11T11:50:00Z",
        updatedAt: "2026-12-11T11:50:00Z",
        lastUsage: { contextWindowUsedTokens: 280_000 },
      },
    ];

    const paseo = {
      agents: {
        list: vi.fn().mockResolvedValue({ entries: agents.map((agent) => ({ agent })) }),
        ref: vi.fn((id: string) => ({
          refresh: vi.fn().mockResolvedValue({ agent: agents.find((a) => a.id === id) }),
          send: sendMock,
          archive: archiveMock,
          timeline: { refetch: vi.fn().mockResolvedValue({ entries: [] }) },
        })),
      },
      workspaces: {
        list: vi.fn().mockResolvedValue({ entries: [] }),
        ref: vi.fn(() => ({ agents: { create: createMock } })),
      },
    } as unknown as PaseoApi;

    // Archived agent must not be compacted
    const archivedCompact = await tracker.compactAgent(paseo, "ag_already_archived");
    expect(archivedCompact.ok).toBe(false);
    expect(sendMock).not.toHaveBeenCalled();

    // Snapshot marks missing cwd cleanly
    const snap = await tracker.getSnapshot(paseo);
    const orphanReport = snap.agents.find((a) => a.agentId === "ag_missing_cwd");
    expect(orphanReport?.cwdMissing).toBe(true);

    // Bulk handoffAll skips missing cwd with clear message and succeeds on valid agent
    const bulk = await tracker.handoffAll(paseo, {
      warnContextTokens: 150_000,
      evictContextTokens: 250_000,
      warnCalls: 80,
      evictCalls: 120,
      includeBackgroundAgents: true,
      autoAction: "off",
    });
    expect(bulk.ok).toBe(true);
    expect(bulk.executedCount).toBe(1);
    expect(bulk.skippedCount).toBe(1);
    expect(bulk.failedCount).toBe(0);
    expect(bulk.message).toContain("missing directory");
    expect(createMock).toHaveBeenCalledTimes(1);
    expect(archiveMock).toHaveBeenCalledTimes(1);
    await store.flush();
  });
});
