# Context Guard for Paseo

A [Paseo](https://paseo.sh) plugin that watches active agents across every workspace, tracks live context window size and call counts, and surfaces sessions that need compaction or eviction before quadratic history replay burns through your token quota.

## Why Context Guard?

Every LLM tool call replays the entire active conversation history. A session sitting at 350k tokens costs roughly **7x more per step** than a fresh 50k session. Long-running background and orchestrator agents routinely account for 50–70% of weekly quota burn without being obvious in the sidebar.

Context Guard makes bloated sessions visible in real time and gives you one-click eviction controls.

## Features

- **Workspace Row Badges** — Shows an amber (`warn`) or red (`evict`) badge directly under any workspace with a bloated agent; stays hidden when healthy.
- **Agent Composer Pill + Action Popover** — Appears above an agent's composer once it crosses your warning or eviction threshold, showing live context tokens, call count, estimated replay multiplier, and one-click **Compact** (`/compact`), **Handoff to new agent & archive**, or **Archive only** buttons.
- **Context Guard Dashboard Screen** — Ranked list of active agents across all workspaces with summary counters, progress bars against thresholds, **Action Needed / All Active** filters, and prominent **Compact** and **Handoff to new agent & archive** CTAs on every agent card.
- **Configurable Thresholds & Optional Automation** — Tune warning/eviction token counts, call-count limits, background-agent tracking, and optional automatic eviction actions (**Notify only**, **Auto-compact**, or **Auto-handoff & archive** with a 5-minute loop-prevention cooldown) under **Settings → Plugins → Context Guard**.
- **Command Center Integration** — Press `Cmd+K` / `Ctrl+K` and run **Open Context Guard**.
- **100% Local** — Reads Paseo daemon agent state and local transcripts only; nothing leaves your machine.

## Installation

```bash
paseo plugin install github:amustapha/paseo-context-guard
```

Or install from a local clone:

```bash
git clone https://github.com/amustapha/paseo-context-guard.git
cd paseo-context-guard
npm install
paseo plugin install "$(pwd)"
```

## Development

```bash
npm install
npm run typecheck
npm test
paseo plugin reload context-guard
```

## License

MIT
