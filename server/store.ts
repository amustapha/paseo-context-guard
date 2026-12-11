import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { z } from "zod";
import { queuedActionSchema, type QueuedAction } from "../shared/contracts.js";

export const agentCounterSchema = z.object({
  turns: z.number().int().nonnegative().default(0),
  calls: z.number().int().nonnegative().default(0),
  lastContextTokens: z.number().int().nonnegative().default(0),
  contextMaxTokens: z.number().int().nonnegative().nullable().default(null),
  cumulativeInputTokens: z.number().int().nonnegative().default(0),
  cumulativeCachedTokens: z.number().int().nonnegative().default(0),
  cumulativeOutputTokens: z.number().int().nonnegative().default(0),
  totalCostUsd: z.number().nonnegative().nullable().default(null),
  updatedAt: z.string(),
  resetAt: z.string().nullable().default(null),
  queuedAction: queuedActionSchema.nullable().default(null),
});

export type AgentCounter = z.infer<typeof agentCounterSchema>;

const stateFileSchema = z.object({
  version: z.literal(1),
  agents: z.record(z.string(), agentCounterSchema),
});

type StateFile = z.infer<typeof stateFileSchema>;

const MAX_RETAINED_AGENTS = 500;

export function defaultStatePath(): string {
  const paseoHome = process.env["PASEO_HOME"]?.trim() || join(homedir(), ".paseo");
  return join(paseoHome, "plugin-data", "context-guard", "state.json");
}

export class CounterStore {
  #filePath: string;
  #loadPromise: Promise<void> | null = null;
  #data: StateFile = { version: 1, agents: {} };
  #writeQueue: Promise<void> = Promise.resolve();

  constructor(filePath: string = defaultStatePath()) {
    this.#filePath = filePath;
  }

  load(): Promise<void> {
    if (!this.#loadPromise) {
      this.#loadPromise = this.#readFromDisk();
    }
    return this.#loadPromise;
  }

  async #readFromDisk(): Promise<void> {
    try {
      const raw = await readFile(this.#filePath, "utf8");
      const parsed = stateFileSchema.safeParse(JSON.parse(raw));
      if (parsed.success) {
        this.#data = parsed.data;
      } else {
        await this.#backupCorruptFile();
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        console.error("[context-guard] Failed to read state file:", error);
        await this.#backupCorruptFile();
      }
    }
  }

  async #backupCorruptFile(): Promise<void> {
    try {
      await rename(this.#filePath, `${this.#filePath}.bak.${Date.now()}`);
    } catch {
      // Best-effort backup only.
    }
  }

  get(agentId: string): AgentCounter | undefined {
    return this.#data.agents[agentId];
  }

  set(agentId: string, counter: AgentCounter): void {
    this.#data.agents[agentId] = counter;
    this.#prune();
    this.#schedulePersist();
  }

  delete(agentId: string): void {
    if (agentId in this.#data.agents) {
      delete this.#data.agents[agentId];
      this.#schedulePersist();
    }
  }

  reset(agentId: string, nowIso: string): void {
    const prev = this.#data.agents[agentId];
    this.#data.agents[agentId] = {
      turns: 0,
      calls: 0,
      lastContextTokens: 0,
      contextMaxTokens: prev?.contextMaxTokens ?? null,
      cumulativeInputTokens: 0,
      cumulativeCachedTokens: 0,
      cumulativeOutputTokens: 0,
      totalCostUsd: null,
      updatedAt: nowIso,
      resetAt: nowIso,
      queuedAction: null,
    };
    this.#schedulePersist();
  }

  setQueuedAction(agentId: string, action: QueuedAction | null, nowIso: string): void {
    const prev = this.#data.agents[agentId];
    this.#data.agents[agentId] = prev
      ? { ...prev, queuedAction: action }
      : {
          turns: 0,
          calls: 0,
          lastContextTokens: 0,
          contextMaxTokens: null,
          cumulativeInputTokens: 0,
          cumulativeCachedTokens: 0,
          cumulativeOutputTokens: 0,
          totalCostUsd: null,
          updatedAt: nowIso,
          resetAt: null,
          queuedAction: action,
        };
    this.#prune();
    this.#schedulePersist();
  }

  async flush(): Promise<void> {
    await this.#writeQueue;
  }

  #prune(): void {
    const entries = Object.entries(this.#data.agents);
    if (entries.length <= MAX_RETAINED_AGENTS) return;
    entries.sort((a, b) => a[1].updatedAt.localeCompare(b[1].updatedAt));
    const excess = entries.length - MAX_RETAINED_AGENTS;
    for (let i = 0; i < excess; i++) {
      const entry = entries[i];
      if (entry) delete this.#data.agents[entry[0]];
    }
  }

  #schedulePersist(): void {
    const snapshot = JSON.stringify(this.#data, null, 2);
    this.#writeQueue = this.#writeQueue
      .catch(() => {})
      .then(async () => {
        const dir = dirname(this.#filePath);
        await mkdir(dir, { recursive: true });
        const tmp = `${this.#filePath}.tmp.${process.pid}.${Date.now()}`;
        await writeFile(tmp, snapshot, "utf8");
        await rename(tmp, this.#filePath);
      })
      .catch((error) => {
        console.error("[context-guard] Failed to persist state file:", error);
      });
  }
}
