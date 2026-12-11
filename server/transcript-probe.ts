import { readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

export interface TranscriptMetrics {
  calls: number;
  lastContextTokens: number;
  cumulativeInputTokens: number;
  cumulativeCachedTokens: number;
  cumulativeOutputTokens: number;
}

interface CacheEntry {
  mtimeMs: number;
  size: number;
  metrics: TranscriptMetrics;
}

const MAX_CACHE_ENTRIES = 250;
const MAX_READ_BYTES = 8 * 1024 * 1024;

function encodeClaudeProjectDir(cwd: string): string {
  return cwd.replace(/[^A-Za-z0-9]/g, "-");
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function num(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : 0;
}

export function parseClaudeTranscript(raw: string): TranscriptMetrics {
  const byMessage = new Map<
    string,
    { input: number; cacheWrite: number; cacheRead: number; output: number; order: number }
  >();
  let order = 0;

  for (const line of raw.split("\n")) {
    if (!line.includes('"usage"')) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      continue;
    }
    const obj = asRecord(parsed);
    if (!obj || obj["type"] !== "assistant") continue;
    const msg = asRecord(obj["message"]);
    const usage = msg ? asRecord(msg["usage"]) : null;
    if (!msg || !usage) continue;

    const input = num(usage["input_tokens"]);
    const cacheWrite = num(usage["cache_creation_input_tokens"]);
    const cacheRead = num(usage["cache_read_input_tokens"]);
    const output = num(usage["output_tokens"]);
    if (input + cacheWrite + cacheRead + output === 0) continue;

    const id =
      (typeof msg["id"] === "string" && msg["id"]) ||
      (typeof obj["requestId"] === "string" && obj["requestId"]) ||
      `anon_${order}`;
    const prev = byMessage.get(id);
    if (!prev || output >= prev.output) {
      byMessage.set(id, {
        input,
        cacheWrite,
        cacheRead,
        output,
        order: prev ? prev.order : order++,
      });
    }
  }

  let lastContextTokens = 0;
  let lastOrder = -1;
  let cumulativeInputTokens = 0;
  let cumulativeCachedTokens = 0;
  let cumulativeOutputTokens = 0;

  for (const entry of byMessage.values()) {
    cumulativeInputTokens += entry.input + entry.cacheWrite;
    cumulativeCachedTokens += entry.cacheRead;
    cumulativeOutputTokens += entry.output;
    if (entry.order > lastOrder) {
      lastOrder = entry.order;
      lastContextTokens = entry.input + entry.cacheWrite + entry.cacheRead;
    }
  }

  return {
    calls: byMessage.size,
    lastContextTokens,
    cumulativeInputTokens,
    cumulativeCachedTokens,
    cumulativeOutputTokens,
  };
}

export function parseAntigravityTranscript(raw: string): TranscriptMetrics {
  let calls = 0;
  let lastContextTokens = 0;
  let cumulativeInputTokens = 0;
  let cumulativeCachedTokens = 0;
  let cumulativeOutputTokens = 0;

  for (const line of raw.split("\n")) {
    if (!line.includes('"PLANNER_RESPONSE"')) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      continue;
    }
    const obj = asRecord(parsed);
    if (!obj || obj["type"] !== "PLANNER_RESPONSE") continue;
    const input = num(obj["input_tokens"]);
    const cached = num(obj["cache_read_tokens"]);
    const output = num(obj["output_tokens"]);
    if (input + cached + output === 0) continue;

    calls += 1;
    lastContextTokens = input + cached;
    cumulativeInputTokens += input;
    cumulativeCachedTokens += cached;
    cumulativeOutputTokens += output;
  }

  return {
    calls,
    lastContextTokens,
    cumulativeInputTokens,
    cumulativeCachedTokens,
    cumulativeOutputTokens,
  };
}

export class TranscriptProbe {
  #cache = new Map<string, CacheEntry>();
  #homeDir: string;

  constructor(homeDir: string = homedir()) {
    this.#homeDir = homeDir;
  }

  async read(
    provider: string,
    cwd: string,
    sessionId: string | null | undefined,
  ): Promise<TranscriptMetrics | null> {
    if (!sessionId || !sessionId.trim()) return null;

    const candidates = this.#candidatePaths(provider, cwd, sessionId.trim());
    for (const filePath of candidates) {
      const parsed = await this.#readCandidate(provider, filePath);
      if (parsed) return parsed;
    }
    return null;
  }

  #candidatePaths(provider: string, cwd: string, sessionId: string): string[] {
    if (provider === "claude") {
      const encoded = encodeClaudeProjectDir(cwd);
      const claudeConfigDir = process.env["CLAUDE_CONFIG_DIR"]?.trim();
      const bases = [
        ...(claudeConfigDir ? [claudeConfigDir] : []),
        join(this.#homeDir, ".claude"),
      ];
      return bases.map((base) => join(base, "projects", encoded, `${sessionId}.jsonl`));
    }
    if (provider === "antigravity") {
      return [
        join(
          this.#homeDir,
          ".gemini",
          "antigravity-cli",
          "brain",
          sessionId,
          ".system_generated",
          "logs",
          "transcript.jsonl",
        ),
      ];
    }
    return [];
  }

  async #readCandidate(provider: string, filePath: string): Promise<TranscriptMetrics | null> {
    try {
      const info = await stat(filePath);
      if (!info.isFile() || info.size === 0 || info.size > MAX_READ_BYTES) {
        return null;
      }
      const cached = this.#cache.get(filePath);
      if (cached && cached.mtimeMs === info.mtimeMs && cached.size === info.size) {
        return cached.metrics;
      }
      const raw = await readFile(filePath, "utf8");
      const metrics =
        provider === "claude"
          ? parseClaudeTranscript(raw)
          : parseAntigravityTranscript(raw);
      this.#cache.set(filePath, { mtimeMs: info.mtimeMs, size: info.size, metrics });
      if (this.#cache.size > MAX_CACHE_ENTRIES) {
        const oldest = this.#cache.keys().next().value;
        if (oldest) this.#cache.delete(oldest);
      }
      return metrics;
    } catch {
      return null;
    }
  }
}
