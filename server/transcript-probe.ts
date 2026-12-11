import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";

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
const MAX_STREAM_BYTES = 64 * 1024 * 1024;
const SAFE_SESSION_ID = /^[A-Za-z0-9._-]+$/;

export function isValidSessionId(sessionId: string): boolean {
  return SAFE_SESSION_ID.test(sessionId) && !sessionId.includes("..");
}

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

class ClaudeAccumulator {
  #byMessage = new Map<
    string,
    { input: number; cacheWrite: number; cacheRead: number; output: number; order: number }
  >();
  #order = 0;

  pushLine(line: string): void {
    if (!line.includes('"usage"')) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      return;
    }
    const obj = asRecord(parsed);
    if (!obj || obj["type"] !== "assistant") return;
    const msg = asRecord(obj["message"]);
    const usage = msg ? asRecord(msg["usage"]) : null;
    if (!msg || !usage) return;

    const input = num(usage["input_tokens"]);
    const cacheWrite = num(usage["cache_creation_input_tokens"]);
    const cacheRead = num(usage["cache_read_input_tokens"]);
    const output = num(usage["output_tokens"]);
    if (input + cacheWrite + cacheRead + output === 0) return;

    const id =
      (typeof msg["id"] === "string" && msg["id"]) ||
      (typeof obj["requestId"] === "string" && obj["requestId"]) ||
      `anon_${this.#order}`;
    const prev = this.#byMessage.get(id);
    if (!prev || output >= prev.output) {
      this.#byMessage.set(id, {
        input,
        cacheWrite,
        cacheRead,
        output,
        order: prev ? prev.order : this.#order++,
      });
    }
  }

  finish(): TranscriptMetrics {
    let lastContextTokens = 0;
    let lastOrder = -1;
    let cumulativeInputTokens = 0;
    let cumulativeCachedTokens = 0;
    let cumulativeOutputTokens = 0;

    for (const entry of this.#byMessage.values()) {
      cumulativeInputTokens += entry.input + entry.cacheWrite;
      cumulativeCachedTokens += entry.cacheRead;
      cumulativeOutputTokens += entry.output;
      if (entry.order > lastOrder) {
        lastOrder = entry.order;
        lastContextTokens = entry.input + entry.cacheWrite + entry.cacheRead;
      }
    }

    return {
      calls: this.#byMessage.size,
      lastContextTokens,
      cumulativeInputTokens,
      cumulativeCachedTokens,
      cumulativeOutputTokens,
    };
  }
}

class AntigravityAccumulator {
  #calls = 0;
  #lastContextTokens = 0;
  #cumulativeInputTokens = 0;
  #cumulativeCachedTokens = 0;
  #cumulativeOutputTokens = 0;

  pushLine(line: string): void {
    if (!line.includes('"PLANNER_RESPONSE"')) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      return;
    }
    const obj = asRecord(parsed);
    if (!obj || obj["type"] !== "PLANNER_RESPONSE") return;
    const input = num(obj["input_tokens"]);
    const cached = num(obj["cache_read_tokens"]);
    const output = num(obj["output_tokens"]);
    if (input + cached + output === 0) return;

    this.#calls += 1;
    this.#lastContextTokens = input + cached;
    this.#cumulativeInputTokens += input;
    this.#cumulativeCachedTokens += cached;
    this.#cumulativeOutputTokens += output;
  }

  finish(): TranscriptMetrics {
    return {
      calls: this.#calls,
      lastContextTokens: this.#lastContextTokens,
      cumulativeInputTokens: this.#cumulativeInputTokens,
      cumulativeCachedTokens: this.#cumulativeCachedTokens,
      cumulativeOutputTokens: this.#cumulativeOutputTokens,
    };
  }
}

export function parseClaudeTranscript(raw: string): TranscriptMetrics {
  const acc = new ClaudeAccumulator();
  for (const line of raw.split("\n")) {
    acc.pushLine(line);
  }
  return acc.finish();
}

export function parseAntigravityTranscript(raw: string): TranscriptMetrics {
  const acc = new AntigravityAccumulator();
  for (const line of raw.split("\n")) {
    acc.pushLine(line);
  }
  return acc.finish();
}

async function streamParseFile(provider: string, filePath: string): Promise<TranscriptMetrics> {
  const acc = provider === "claude" ? new ClaudeAccumulator() : new AntigravityAccumulator();
  const stream = createReadStream(filePath, { encoding: "utf8" });
  const rl = createInterface({ input: stream, crlfDelay: Infinity });
  try {
    for await (const line of rl) {
      acc.pushLine(line);
    }
  } finally {
    rl.close();
    stream.destroy();
  }
  return acc.finish();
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
    const trimmed = sessionId?.trim();
    if (!trimmed || !isValidSessionId(trimmed)) return null;

    const candidates = this.#candidatePaths(provider, cwd, trimmed);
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
      if (!info.isFile() || info.size === 0 || info.size > MAX_STREAM_BYTES) {
        return null;
      }
      const cached = this.#cache.get(filePath);
      if (cached && cached.mtimeMs === info.mtimeMs && cached.size === info.size) {
        return cached.metrics;
      }
      const metrics = await streamParseFile(provider, filePath);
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
