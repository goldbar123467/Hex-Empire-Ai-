# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

```bash
npm install          # Install dependencies
npm start            # Start server on port 3000 (or node server.js)
npm run stream       # Start Livepeer RTMP livestream (also starts server internally)
```

There is no build step, linter, or test suite configured.

## Environment Variables

- `PORT` — server port (default 3000)
- `OPENROUTER_API_KEY` — fallback LLM API key (can also be set per-session in the browser UI, stored in localStorage)
- `STREAM_KEY` — Livepeer RTMP stream key (used by stream.js)

## Architecture

**Browser-based hex-grid strategy game** where 4 AI factions battle automatically. The game runs entirely in the browser using raw ES modules (no bundler/transpiler). The server exists only to proxy LLM API calls to OpenRouter so the API key stays server-side.

### Server (`server.js`)

Express 5 + EJS. Two routes:
- `GET /` — renders `views/index.ejs` (the entire UI)
- `POST /api/llm-move` — OpenRouter proxy with retry logic and 429 handling

### Frontend Module Graph

```
Main.js           ← Entry point, event wiring, game loop (150-turn max)
  ├── Game.js     ← Central orchestrator: wires all subsystems, runs turns
  │     ├── Map.js        ← Game engine (~1400 lines): generation, combat, movement, victory
  │     │     ├── Bot.js         ← Heuristic AI: profitability-based move scoring
  │     │     └── Pathfinder.js  ← A* pathfinding, hex movement enumeration
  │     ├── LLMBot.js     ← LLM AI: serializes state → prompt, parses JSON moves
  │     ├── MapRender.js  ← Canvas renderer: hexes, armies, borders, territory
  │     ├── Replay.js     ← Full-state snapshot capture/restore per turn
  │     └── Statistics.js ← Chart.js line charts (cities, army, territory, morale)
  └── UI.js       ← DOM events: log filtering, tabs, replay controls, status sync
```

### Dual AI System

Each faction independently uses either:
1. **Heuristic Bot** (`Bot.js`) — synchronous, profitability-weighted move scoring
2. **LLM Bot** (`LLMBot.js`) — sends structured text prompt to OpenRouter, expects JSON `{"army": "A", "target": [x, y], "reasoning": "..."}`, retries once on parse failure, falls back to heuristic on second failure

A configurable token budget (default 500K) auto-switches all factions to heuristic when exceeded.

### Key Design Patterns

- **No build step**: Browser-native ES modules served directly from `public/game/`. All modules use `export/import` syntax.
- **Snapshot-based replay**: Captures full board state per turn (not move sequences), restores by mutating the live board object.
- **Seeded PRNG**: Map generation uses a seed for reproducibility — same map number produces same layout.
- **Canvas rendering**: Single `<canvas>` element (800x500), drawn from scratch each frame via `MapRender.drawMap()`.

### Game Model

- 20x11 hex grid, 4 factions in corners (Redosia/red, Violetnam/violet, Bluegaria/blue, Greenland/green)
- Combat: `count + morale` comparison; loser destroyed
- Victory: capture enemy capital to eliminate; last standing wins
- Up to 5 army moves per faction per turn; reinforcements spawn at capitals and towns

### Livestream (`stream.js`)

Puppeteer + FFmpeg pipeline: launches headless Chrome, auto-starts a game, captures screenshots in a loop, and pipes to an RTMP endpoint. Detects game end via `window.game.isVictory()` or turn 150.
