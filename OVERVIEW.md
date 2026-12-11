# Context Guard

Context Guard watches active coding agents across every workspace on a Paseo host, tracks each agent's live context window size and cumulative call count, and highlights sessions that should be compacted or archived before long-history replay drives up token consumption.

## How it works

The plugin listens to Paseo agent lifecycle hooks (`agent.create.after`, `agent.turn.after`, and `agent.archive.after`) and combines each active agent's reported Paseo usage (`lastUsage`) with persisted per-agent counters. For sessions that started before Context Guard was installed, it also reads token usage lines from local Claude Code and Antigravity transcript files to backfill call counts and context size.

Each active agent is evaluated against configurable warning and eviction thresholds for both current context tokens and cumulative call count:

- Healthy agents stay quiet with no visual clutter.
- Warning agents show an amber workspace row badge and a composer pill above the prompt box.
- Eviction-ready agents show a red workspace row badge, a composer pill with one-click **Compact** or **Handoff to new agent & archive** actions, and bubble to the top of the Context Guard screen.

## Setup

No external accounts, API keys, or third-party services are required. Context Guard works with any coding agent provider supported by Paseo on macOS, Linux, and Windows on Paseo 0.20.2 or later.

Thresholds can be tuned under Settings > Plugins > Context Guard:

- Warning context tokens (default 120,000)
- Eviction context tokens (default 150,000)
- Warning call count (default 40)
- Eviction call count (default 60)
- Automatic eviction action (Notify only, Auto-compact, or Auto-handoff to new agent & archive; default Notify only)
- Include background agents (default enabled)

## Capabilities, data, and limits

Context Guard adds a sidebar item, a full dashboard screen, a Command Center command, workspace row badges, composer pills with an action popover, and a plugin settings screen.

The daemon-side service reads:

- Active agent and workspace metadata through the local Paseo SDK.
- Token usage fields from local Claude Code transcript files under `~/.claude/projects/` (or `$CLAUDE_CONFIG_DIR/projects/`) and Antigravity transcript files under `~/.gemini/antigravity-cli/brain/<session>/.system_generated/logs/transcript.jsonl`.

It writes lightweight per-agent numeric counters under `$PASEO_HOME/plugin-data/context-guard/state.json` (default `~/.paseo/plugin-data/context-guard/state.json`). No transcript text or usage data leaves the local machine.

Compaction sends `/compact` to providers that support it (such as Claude Code and Antigravity) or a brief summary-and-handoff instruction to providers without a built-in compact command. Context counts depend on usage fields reported by each provider and refresh after turns complete.
