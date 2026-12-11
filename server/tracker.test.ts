import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PaseoApi } from "@getpaseo/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CounterStore } from "./store.js";
import { ContextGuardTracker } from "./tracker.js";
import { parseAntigravityTranscript, parseClaudeTranscript } from "./transcript-probe.js";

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
    const tracker = new ContextGuardTracker(store);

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
        lastUsage: { contextWindowUsedTokens: 240_000, contextWindowMaxTokens: 1_000_000 },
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
});
