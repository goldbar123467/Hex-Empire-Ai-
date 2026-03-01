class LLMBot {
  constructor(pathfinder) {
    this.pathfinder = pathfinder;

    // Per-model granular tracking
    // Keyed by model string, e.g. "z-ai/glm-5"
    this.modelStats = {};

    // Per-faction summary (for display)
    this.factionStats = {};
    for (let p = 0; p < 4; p++) {
      this.factionStats[p] = {
        totalTokens: 0,
        promptTokens: 0,
        completionTokens: 0,
        calls: 0,
        fallbacks: 0,
        retries: 0,
        // per-turn tracking for averages
        turnTokens: [],  // tokens used each game turn
        turnCalls: [],    // calls made each game turn
      };
    }
    this._currentTurn = -1;
  }

  _ensureModelStats(model) {
    if (!this.modelStats[model]) {
      this.modelStats[model] = {
        totalTokens: 0,
        promptTokens: 0,
        completionTokens: 0,
        calls: 0,
        fallbacks: 0,
        // per-call history for running averages
        callHistory: [],  // { prompt, completion, total }
      };
    }
    return this.modelStats[model];
  }

  _recordUsage(party, model, usage) {
    const prompt = usage.prompt_tokens || 0;
    const completion = usage.completion_tokens || 0;
    const total = usage.total_tokens || (prompt + completion);

    // Model-level
    const ms = this._ensureModelStats(model);
    ms.totalTokens += total;
    ms.promptTokens += prompt;
    ms.completionTokens += completion;
    ms.calls++;
    ms.callHistory.push({ prompt, completion, total });

    // Faction-level
    const fs = this.factionStats[party];
    fs.totalTokens += total;
    fs.promptTokens += prompt;
    fs.completionTokens += completion;
    fs.calls++;
  }

  // Call at start of each game turn to track per-turn averages
  startTurn(turnNumber) {
    if (this._currentTurn === turnNumber) return;
    this._currentTurn = turnNumber;
    for (let p = 0; p < 4; p++) {
      // snapshot current totals; we'll diff at endTurn
      this.factionStats[p]._turnStartTokens = this.factionStats[p].totalTokens;
      this.factionStats[p]._turnStartCalls = this.factionStats[p].calls;
    }
  }

  endTurn() {
    for (let p = 0; p < 4; p++) {
      const fs = this.factionStats[p];
      const tokensThisTurn = fs.totalTokens - (fs._turnStartTokens || 0);
      const callsThisTurn = fs.calls - (fs._turnStartCalls || 0);
      if (callsThisTurn > 0) {
        fs.turnTokens.push(tokensThisTurn);
        fs.turnCalls.push(callsThisTurn);
      }
    }
  }

  // Get per-model averages and recommendations
  getModelAvg(model) {
    const ms = this.modelStats[model];
    if (!ms || ms.calls === 0) return null;
    const h = ms.callHistory;
    const avgPrompt = Math.round(ms.promptTokens / ms.calls);
    const avgCompletion = Math.round(ms.completionTokens / ms.calls);
    const avgTotal = Math.round(ms.totalTokens / ms.calls);
    const maxTotal = Math.max(...h.map(c => c.total));
    // Recommended max_tokens: 2x avg completion (ceiling to nearest 50)
    const recMaxTokens = Math.ceil((avgCompletion * 2) / 50) * 50;
    return { avgPrompt, avgCompletion, avgTotal, maxTotal, recMaxTokens, calls: ms.calls };
  }

  // Get per-faction per-turn average
  getFactionTurnAvg(party) {
    const fs = this.factionStats[party];
    if (fs.turnTokens.length === 0) return null;
    const avgTokensPerTurn = Math.round(fs.turnTokens.reduce((a, b) => a + b, 0) / fs.turnTokens.length);
    const avgCallsPerTurn = (fs.turnCalls.reduce((a, b) => a + b, 0) / fs.turnCalls.length).toFixed(1);
    return { avgTokensPerTurn, avgCallsPerTurn, turns: fs.turnTokens.length };
  }

  getSystemPrompt() {
    return `You are an AI general playing Hex Empire, a turn-based strategy game on a hex grid.

RULES:
- You control one of 4 factions on a 20x11 hex grid. Each turn you make up to 5 move actions.
- Moving an army into an enemy hex triggers combat. The side with higher (count + morale) wins.
- The loser's army is destroyed. The winner keeps the hex with reduced forces.
- Capturing an enemy's ORIGINAL capital eliminates them from the game. Capture all 3 enemy capitals to win.
- Towns and capitals generate reinforcements each turn. More towns = more troops.
- Ports allow naval movement across water tiles.
- Armies that don't move lose 1 morale per turn (use-it-or-lose-it).
- Maximum army size is 99 units.

STRATEGY:
- Protect your capital above all else — losing it means elimination.
- Prioritize capturing towns for reinforcement advantage.
- Concentrate forces before attacking strong enemies (merge smaller armies).
- Use ports for naval flanking when available.
- When only 2 factions remain (duel mode), play aggressively — no time to turtle.
- Don't leave your capital undefended if enemies are nearby.
- Prefer attacking weaker enemies and capturing undefended towns.

OUTPUT FORMAT (strict):
Respond with ONLY a JSON object, no markdown fences, no other text:
{"army": "A", "target": [x, y], "reasoning": "brief explanation"}

The "army" field must be one of the army labels shown (A, B, C, etc.).
The "target" must be an [x, y] coordinate from that army's valid moves list.
The "reasoning" field is your strategic thinking (1-2 sentences max).

If you cannot decide, pick the move that best protects your capital.`;
  }

  serializeGameState(party, board, map) {
    const names = board.hw_parties_names;
    const colors = ['Red', 'Violet', 'Blue', 'Green'];
    const lines = [];

    lines.push(`=== GAME STATE (Turn ${board.turns + 1}) ===`);
    lines.push(`You are ${names[party]} (${colors[party]}, Player ${party}).`);
    lines.push(`Grid: ${board.hw_xmax}x${board.hw_ymax} hexes.`);
    if (board.duel) lines.push(`*** DUEL MODE — only 2 factions remain! Play aggressively. ***`);
    lines.push('');

    // Faction status
    lines.push('FACTION STATUS:');
    for (let p = 0; p < 4; p++) {
      const cap = board.hw_parties_capitals[p];
      const alive = cap.party === cap.capital;
      if (!alive) {
        lines.push(`- ${names[p]}: ELIMINATED`);
        continue;
      }
      const lands = board.hw_parties_lands[p].length;
      const towns = board.hw_parties_towns[p].length;
      const ports = board.hw_parties_ports[p].length;
      const count = board.hw_parties_total_count[p];
      const morale = board.hw_parties_morale[p];
      const capHeld = cap.party === p ? 'HELD' : `CAPTURED by ${names[cap.party]}`;
      lines.push(`- ${names[p]}${p === party ? ' (YOU)' : ''}: ${lands} territory | ${towns} towns, ${ports} ports | Army: ${count} units | Morale: ${morale} | Capital: (${cap.fx},${cap.fy}) ${capHeld}`);
    }

    // Situation report (strategic analysis)
    const sitrep = this.buildSituationReport(party, board);
    for (const line of sitrep) lines.push(line);
    lines.push('');

    // Get unmoved armies and their valid moves
    const unmoved = this.getUnmovedArmies(party, board);
    if (unmoved.length === 0) {
      return { text: lines.join('\n'), armies: [], moveMap: {} };
    }

    const labels = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
    const moveMap = {};

    lines.push('YOUR UNMOVED ARMIES:');
    for (let i = 0; i < unmoved.length; i++) {
      const army = unmoved[i];
      const label = labels[i] || `A${i}`;
      const f = army.field;
      let locDesc = '';
      if (f.capital >= 0 && f.capital === party) locDesc = ' on YOUR CAPITAL';
      else if (f.capital >= 0) locDesc = ` on ${names[f.capital]}'s capital`;
      else if (f.estate === 'town') locDesc = ` on town "${f.town_name}"`;
      else if (f.estate === 'port') locDesc = ` on port "${f.town_name}"`;
      else if (f.type === 'water') locDesc = ' on water';
      else locDesc = ' on land';

      const possibleMoves = this.pathfinder.getPossibleMoves(f, true, false);
      const moveDescs = [];
      const validTargets = [];

      for (const m of possibleMoves) {
        let desc = `(${m.fx},${m.fy}) `;
        if (m.army && m.army.party !== party) {
          const eName = names[m.army.party];
          desc += `enemy ${eName} ${m.army.count}/${m.army.morale}`;
          if (m.capital >= 0 && m.capital === m.army.party) desc += ' [THEIR CAPITAL]';
          else if (m.estate === 'town') desc += ` town "${m.town_name}"`;
          else if (m.estate === 'port') desc += ` port "${m.town_name}"`;
        } else if (m.army && m.army.party === party) {
          desc += `friendly ${m.army.count}/${m.army.morale}`;
          if (m.army.count + army.count > 99) desc += ' [OVER CAP]';
        } else {
          if (m.capital >= 0) {
            const capOwner = board.hw_parties_capitals[m.capital];
            desc += `${names[m.capital]}'s capital (held by ${names[capOwner.party]})`;
          } else if (m.estate === 'town') {
            desc += `town "${m.town_name}"`;
            if (m.party >= 0 && m.party !== party) desc += ` (${names[m.party]})`;
            else if (m.party < 0) desc += ' (unclaimed)';
          } else if (m.estate === 'port') {
            desc += `port "${m.town_name}"`;
            if (m.party >= 0 && m.party !== party) desc += ` (${names[m.party]})`;
          } else if (m.type === 'water') {
            desc += 'water';
          } else {
            desc += 'empty land';
          }
        }
        moveDescs.push(desc);
        validTargets.push({ fx: m.fx, fy: m.fy, field: m });
      }

      moveMap[label] = { army, validTargets };
      lines.push(`[${label}] Army at (${f.fx},${f.fy}) — ${army.count}/${army.morale}${locDesc}`);
      lines.push(`    Valid moves: ${moveDescs.join(' | ')}`);
    }
    lines.push('');

    // Threats near capital
    const cap = board.hw_parties_capitals[party];
    if (cap.party === party) {
      const threats = [];
      const furtherNeighbours = this.pathfinder.getFurtherNeighbours(cap);
      for (const n of furtherNeighbours) {
        if (n && n.army && n.army.party !== party) {
          threats.push(`${names[n.army.party]} army ${n.army.count}/${n.army.morale} at (${n.fx},${n.fy})`);
        }
      }
      if (threats.length > 0) {
        lines.push('THREATS NEAR YOUR CAPITAL:');
        for (const t of threats) lines.push(`- ${t}`);
        lines.push('');
      }
    }

    return { text: lines.join('\n'), armies: unmoved, moveMap };
  }

  getUnmovedArmies(party, board) {
    const armies = [];
    for (const army of board.hw_parties_armies[party]) {
      if (!army.moved) armies.push(army);
    }
    return armies;
  }

  buildSituationReport(party, board) {
    const names = board.hw_parties_names;
    const lines = [];
    const turn = board.turns + 1;

    // 1. Game phase
    const aliveCount = this._countAlive(board);
    let phase, phaseAdvice;
    if (board.duel || aliveCount === 2) {
      phase = 'DUEL';
      phaseAdvice = 'Only 2 factions remain — all-out attack, no time to turtle.';
    } else if (turn <= 15) {
      phase = 'EARLY';
      phaseAdvice = 'Expand aggressively, grab unclaimed towns and territory.';
    } else if (turn <= 60) {
      phase = 'MID';
      phaseAdvice = 'Consolidate territory, target weaker factions, protect flanks.';
    } else {
      phase = 'LATE';
      phaseAdvice = 'Push for enemy capitals — eliminate factions before time runs out.';
    }

    lines.push('SITUATION REPORT:');
    lines.push(`Phase: ${phase} (turn ${turn}) — ${phaseAdvice}`);

    // 2. Power rankings — composite of territory, towns, and army strength
    const scores = [];
    for (let p = 0; p < 4; p++) {
      const cap = board.hw_parties_capitals[p];
      if (cap.party !== cap.capital) continue; // eliminated
      const territory = board.hw_parties_lands[p].length;
      const towns = board.hw_parties_towns[p].length;
      const ports = board.hw_parties_ports[p].length;
      const armyPower = board.hw_parties_total_power[p];
      const score = territory + towns * 10 + ports * 5 + armyPower;
      scores.push({ p, score, territory, towns, ports, armyPower });
    }
    scores.sort((a, b) => b.score - a.score);

    // Label relative strength
    const maxScore = scores[0]?.score || 1;
    for (const s of scores) {
      const ratio = s.score / maxScore;
      if (ratio >= 0.9) s.label = 'dominant';
      else if (ratio >= 0.6) s.label = 'strong';
      else if (ratio >= 0.35) s.label = 'weak';
      else s.label = 'critical';
    }

    lines.push('Power Rankings:');
    for (let i = 0; i < scores.length; i++) {
      const s = scores[i];
      const you = s.p === party ? ' (YOU)' : '';
      lines.push(`  ${i + 1}. ${names[s.p]}${you} — ${s.label} (${s.territory} terr, ${s.towns} towns, ${s.armyPower} army power)`);
    }

    // 3. Your position
    const myRank = scores.findIndex(s => s.p === party);
    if (myRank >= 0 && scores.length > 1) {
      if (myRank === 0) {
        lines.push('You are ranked #1. Press your advantage.');
      } else {
        const leader = scores[0];
        const gap = Math.round((1 - scores[myRank].score / leader.score) * 100);
        lines.push(`You are ranked #${myRank + 1}, ${gap}% behind ${names[leader.p]}.`);
      }
    }

    // 4. Key threats & opportunities — find bordering factions
    const borderFactions = new Set();
    for (const land of board.hw_parties_lands[party]) {
      for (const n of land.neighbours) {
        if (n && n.party >= 0 && n.party !== party) {
          const cap = board.hw_parties_capitals[n.party];
          if (cap.party === cap.capital) borderFactions.add(n.party);
        }
      }
    }

    if (borderFactions.size > 0) {
      const borderScores = scores.filter(s => borderFactions.has(s.p));
      if (borderScores.length > 0) {
        const strongest = borderScores[0];
        const weakest = borderScores[borderScores.length - 1];
        lines.push(`Strongest neighbor: ${names[strongest.p]} (${strongest.label}, ${strongest.armyPower} army power)`);
        if (weakest.p !== strongest.p) {
          lines.push(`Weakest neighbor: ${names[weakest.p]} (${weakest.label}, ${weakest.armyPower} army power)`);
        }
      }
    }

    // 5. Nearby undefended strategic targets
    const oppSet = new Set();
    for (const army of board.hw_parties_armies[party]) {
      const neighbors = this.pathfinder.getFurtherNeighbours(army.field);
      for (const n of neighbors) {
        if (!n || n.party < 0 || n.party === party) continue;
        const eCap = board.hw_parties_capitals[n.party];
        if (!eCap || eCap.party !== eCap.capital) continue;
        if (n.capital >= 0 && n.capital === n.party && !n.army) {
          oppSet.add(`UNDEFENDED ${names[n.party]} capital at (${n.fx},${n.fy})`);
        } else if (n.estate === 'town' && !n.army) {
          oppSet.add(`undefended ${names[n.party]} town "${n.town_name}" at (${n.fx},${n.fy})`);
        }
      }
    }
    const opportunities = [...oppSet];
    if (opportunities.length > 0) {
      lines.push('Nearby opportunities:');
      for (const o of opportunities.slice(0, 4)) lines.push(`  - ${o}`);
    }

    // 6. Recommended priority
    const cap = board.hw_parties_capitals[party];
    let capitalThreatened = false;
    if (cap.party === party) {
      const nearCap = this.pathfinder.getFurtherNeighbours(cap);
      for (const n of nearCap) {
        if (n && n.army && n.army.party !== party) {
          capitalThreatened = true;
          break;
        }
      }
    }

    let priority;
    if (capitalThreatened) {
      priority = 'DEFEND — your capital is under threat. Pull armies back to defend.';
    } else if (phase === 'DUEL') {
      priority = 'ATTACK — only 2 left. Strike their capital before they strike yours.';
    } else if (opportunities.some(o => o.startsWith('UNDEFENDED'))) {
      priority = 'ATTACK — an enemy capital is undefended nearby. Capture it to eliminate a faction.';
    } else if (myRank === 0) {
      priority = 'EXPAND — you lead. Press the weakest neighbor to consolidate your advantage.';
    } else if (phase === 'EARLY') {
      priority = 'EXPAND — grab unclaimed towns and territory before opponents do.';
    } else {
      const borderScores = scores.filter(s => borderFactions.has(s.p));
      const weakestNeighbor = borderScores.length > 0 ? borderScores[borderScores.length - 1] : null;
      if (weakestNeighbor) {
        priority = `ATTACK ${names[weakestNeighbor.p]} — they are your weakest neighbor. Take their towns.`;
      } else {
        priority = 'EXPAND — push into unclaimed or weakly held territory.';
      }
    }
    lines.push(`Recommended: ${priority}`);

    return lines;
  }

  _countAlive(board) {
    let count = 0;
    for (let p = 0; p < 4; p++) {
      const cap = board.hw_parties_capitals[p];
      if (cap.party === cap.capital) count++;
    }
    return count;
  }

  parseResponse(responseText, moveMap) {
    let text = responseText.trim();
    text = text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');

    const jsonMatch = text.match(/\{[\s\S]*?\}/);
    if (!jsonMatch) return null;

    try {
      const parsed = JSON.parse(jsonMatch[0]);
      const label = String(parsed.army).toUpperCase();
      const target = parsed.target;
      const reasoning = parsed.reasoning || '';

      if (!moveMap[label]) {
        console.warn(`[LLMBot] Unknown army label "${label}" — not in moveMap. Available: [${Object.keys(moveMap).join(', ')}]. Falling back to heuristic.`);
        return null;
      }
      if (!Array.isArray(target) || target.length !== 2) return null;

      const [tx, ty] = target;
      const entry = moveMap[label];
      const validTarget = entry.validTargets.find(t => t.fx === tx && t.fy === ty);
      if (!validTarget) return null;

      return {
        army: entry.army,
        targetField: validTarget.field,
        reasoning,
        label
      };
    } catch {
      return null;
    }
  }

  async callLLM(model, messages, apiKey, maxTokens) {
    const response = await fetch('/api/llm-move', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        messages,
        max_tokens: maxTokens || 400,
        apiKey: apiKey || undefined
      })
    });

    if (!response.ok) {
      const err = await response.json().catch(() => ({ error: 'Unknown error' }));
      throw new Error(err.error || `HTTP ${response.status}`);
    }

    return response.json();
  }

  async makeMove(party, board, map, modelConfig) {
    const model = modelConfig.model;
    const apiKey = modelConfig.apiKey;
    const maxTokensPerCall = modelConfig.maxTokensPerCall || 400;

    // Serialize current state
    const { text: stateText, armies, moveMap } = this.serializeGameState(party, board, map);

    if (armies.length === 0) return { success: false, fallback: false, reason: 'No unmoved armies' };

    // Build messages
    const messages = [
      { role: 'system', content: this.getSystemPrompt() },
      { role: 'user', content: stateText }
    ];

    this.showThinking(party, board, model);

    try {
      const result = await this.callLLM(model, messages, apiKey, maxTokensPerCall);
      const content = result.content || '';
      const usage = result.usage || {};

      this._recordUsage(party, model, usage);

      let parsed = this.parseResponse(content, moveMap);

      if (!parsed) {
        // Retry once with error correction
        this.factionStats[party].retries++;
        const retryMessages = [
          ...messages,
          { role: 'assistant', content: content },
          { role: 'user', content: `Your response was invalid or could not be parsed. Please respond with ONLY a valid JSON object: {"army": "LETTER", "target": [x, y], "reasoning": "..."}. The army letter must match one listed above, and target must be from that army's valid moves.` }
        ];

        const retryResult = await this.callLLM(model, retryMessages, apiKey, maxTokensPerCall);
        this._recordUsage(party, model, retryResult.usage || {});

        parsed = this.parseResponse(retryResult.content || '', moveMap);
      }

      this.hideThinking();

      if (!parsed) {
        this.factionStats[party].fallbacks++;
        const ms = this._ensureModelStats(model);
        ms.fallbacks++;
        this.logToGame(party, board, `LLM returned invalid move — falling back to heuristic`, 'warning');
        return { success: false, fallback: true };
      }

      this.logToGame(party, board, `[${parsed.label}] → (${parsed.targetField.fx},${parsed.targetField.fy}): ${parsed.reasoning}`, 'reasoning');

      map.moveArmy(parsed.army, parsed.targetField, board);

      return { success: true, reasoning: parsed.reasoning };
    } catch (err) {
      this.hideThinking();
      this.factionStats[party].fallbacks++;
      const ms = this._ensureModelStats(model);
      ms.fallbacks++;
      this.logToGame(party, board, `LLM error: ${err.message} — falling back to heuristic`, 'warning');
      return { success: false, fallback: true, reason: err.message };
    }
  }

  showThinking(party, board, model) {
    const indicator = document.getElementById('llmThinkingIndicator');
    if (!indicator) return;
    const names = board.hw_parties_names;
    const colors = ['#ff0000', '#ff00ff', '#00bbff', '#00ff00'];
    const shortModel = model ? model.split('/').pop() : '';
    indicator.style.display = 'flex';
    indicator.innerHTML = `<span class="thinking-dot" style="background:${colors[party]}"></span> ${names[party]} (${shortModel}) thinking...`;
  }

  hideThinking() {
    const indicator = document.getElementById('llmThinkingIndicator');
    if (indicator) indicator.style.display = 'none';
  }

  logToGame(party, board, message, type) {
    const container = window.currentTurnLogContainer;
    if (!container) return;

    const names = board.hw_parties_names;
    const entry = document.createElement('div');

    if (type === 'reasoning') {
      entry.className = 'log-entry log-llm-reasoning';
      entry.innerHTML = `<span class="party-name party-${party}">${names[party]}</span> <span class="llm-reasoning">${this.escapeHtml(message)}</span>`;
    } else {
      entry.className = 'log-entry log-llm-warning';
      entry.innerHTML = `<span class="party-name party-${party}">${names[party]}</span> <span class="llm-warning">${this.escapeHtml(message)}</span>`;
    }

    container.appendChild(entry);
  }

  escapeHtml(text) {
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
  }

  // Full stats for display
  getStats() {
    return {
      factions: { ...this.factionStats },
      models: { ...this.modelStats },
    };
  }

  // Summary for end-of-game report
  getGameSummary() {
    const lines = [];
    lines.push('=== MODEL PERFORMANCE SUMMARY ===');
    for (const [model, ms] of Object.entries(this.modelStats)) {
      if (ms.calls === 0) continue;
      const avg = this.getModelAvg(model);
      lines.push(`${model}:`);
      lines.push(`  Calls: ${ms.calls} | Fallbacks: ${ms.fallbacks}`);
      lines.push(`  Avg per call: ${avg.avgPrompt} prompt + ${avg.avgCompletion} completion = ${avg.avgTotal} total`);
      lines.push(`  Max single call: ${avg.maxTotal} tokens`);
      lines.push(`  Recommended max_tokens: ${avg.recMaxTokens}`);
    }
    lines.push('');
    lines.push('=== PER-FACTION PER-TURN AVERAGES ===');
    const names = ['Redosia', 'Violetnam', 'Bluegaria', 'Greenland'];
    for (let p = 0; p < 4; p++) {
      const ta = this.getFactionTurnAvg(p);
      if (!ta) continue;
      const fs = this.factionStats[p];
      lines.push(`${names[p]}: ${ta.avgTokensPerTurn} tok/turn avg (${ta.avgCallsPerTurn} calls/turn) over ${ta.turns} turns | Total: ${fs.totalTokens} tokens`);
    }
    return lines.join('\n');
  }
}

export { LLMBot }
