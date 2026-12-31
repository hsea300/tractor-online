// AI difficulty levels for Tractor Online.
// easy | normal | hard | impossible
// Impossible uses perfect information (all hands and the kitty) and a time-bounded search.

import {
  NON_JOKER_SUITS,
  getGameConfig,
  seatTeam,
  cardPoints,
  sumPoints,
  effectiveSuit,
  cardOrder,
  extractPairs,
  analyzePlay,
  validatePlay,
  resolveTrickWinner,
  scoreHand,
  getLegalDeclarations,
  chooseAiDeclaration,
  chooseAiBury,
  chooseAiPlay,
  findTractorsOfLength,
  generateAiFollowCandidates,
} from "./engine.js";

export const AI_LEVELS = ["easy", "normal", "hard", "impossible"];

export const AI_LEVEL_LABELS = {
  easy: "Easy",
  normal: "Normal",
  hard: "Hard",
  impossible: "Impossible (sees all cards)",
};

export function normalizeAiLevel(level, fallback = "normal") {
  return AI_LEVELS.includes(level) ? level : fallback;
}

export function effectiveAiLevel(seat, defaultLevel) {
  const fallback = normalizeAiLevel(defaultLevel, "normal");
  if (!seat) return fallback;
  // A human seat taken over by the watchdog uses the room default.
  if (seat.isHuman) return fallback;
  if (seat.aiLevel && AI_LEVELS.includes(seat.aiLevel)) return seat.aiLevel;
  return fallback;
}

function rand(rng) {
  return rng ? rng() : Math.random();
}

function keyOf(cards) {
  return cards.map((c) => c.id).sort((a, b) => a - b).join(",");
}

function uniqueMoves(moves) {
  const seen = new Set();
  const out = [];
  for (const m of moves) {
    if (!m || m.length === 0) continue;
    const k = keyOf(m);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(m);
  }
  return out;
}

export function legalLeadMoves(hand, trumpSuit, trumpRank) {
  const moves = [];
  for (const c of hand) moves.push([c]);
  for (const p of extractPairs(hand, trumpSuit, trumpRank)) moves.push([p.pair[0], p.pair[1]]);
  for (const suit of ["S", "H", "C", "D", "T"]) {
    const cards = hand.filter((c) => effectiveSuit(c, trumpSuit, trumpRank) === suit);
    const maxK = Math.min(6, Math.floor(cards.length / 2));
    for (let k = 2; k <= maxK; k++) {
      for (const tr of findTractorsOfLength(cards, k, trumpSuit, trumpRank)) moves.push(tr);
    }
  }
  return uniqueMoves(moves).filter((m) => analyzePlay(m, trumpSuit, trumpRank));
}

function combinations(cards, k, limit = 40) {
  const out = [];
  const n = cards.length;
  if (k <= 0 || k > n) return out;
  const idx = Array.from({ length: k }, (_, i) => i);
  while (out.length < limit) {
    out.push(idx.map((i) => cards[i]));
    let i = k - 1;
    while (i >= 0 && idx[i] === n - k + i) i--;
    if (i < 0) break;
    idx[i]++;
    for (let j = i + 1; j < k; j++) idx[j] = idx[j - 1] + 1;
  }
  return out;
}

export function legalFollowMoves(hand, leadPattern, trumpSuit, trumpRank) {
  const generated = generateAiFollowCandidates(hand, leadPattern, trumpSuit, trumpRank) || [];
  const reqCount = leadPattern.type === "single" ? 1 : leadPattern.pairCount * 2;
  const leadSuit = leadPattern.suit;
  const inSuit = hand.filter((c) => effectiveSuit(c, trumpSuit, trumpRank) === leadSuit);
  const extra = [];
  if (leadPattern.type === "single") {
    if (inSuit.length >= 1) {
      for (const c of inSuit) extra.push([c]);
    } else {
      for (const c of hand) extra.push([c]);
    }
  } else if (inSuit.length >= reqCount) {
    extra.push(...combinations(inSuit, reqCount, 60));
  } else {
    const outside = hand.filter((c) => effectiveSuit(c, trumpSuit, trumpRank) !== leadSuit);
    const need = reqCount - inSuit.length;
    for (const fill of combinations(outside, need, 30)) extra.push([...inSuit, ...fill]);
  }
  const legal = uniqueMoves([...generated, ...extra]).filter(
    (m) => validatePlay(m, hand, leadPattern, trumpSuit, trumpRank).valid
  );
  if (legal.length > 0) return legal;
  return uniqueMoves(generated).filter((m) => validatePlay(m, hand, leadPattern, trumpSuit, trumpRank).valid);
}

export function legalMovesFor(hand, trickPlays, trumpSuit, trumpRank) {
  if (!trickPlays || trickPlays.length === 0) return legalLeadMoves(hand, trumpSuit, trumpRank);
  const leadPattern = analyzePlay(trickPlays[0].cards, trumpSuit, trumpRank);
  return legalFollowMoves(hand, leadPattern, trumpSuit, trumpRank);
}

function playCost(cards, trumpSuit, trumpRank) {
  return cards.reduce((acc, c) => {
    const isT = effectiveSuit(c, trumpSuit, trumpRank) === "T";
    return acc + (isT ? 40 : 0) + cardOrder(c, trumpSuit, trumpRank) * 2;
  }, 0);
}

function chooseEasyPlay(seat, hand, trickPlays, trumpSuit, trumpRank, rng) {
  const moves = legalMovesFor(hand, trickPlays, trumpSuit, trumpRank);
  if (moves.length === 0) return chooseAiPlay(seat, hand, trickPlays, trumpSuit, trumpRank, 4);
  // Waste high cards: bias toward expensive plays, but still mix in random legal choices.
  const scored = moves.map((m) => ({
    m,
    waste: playCost(m, trumpSuit, trumpRank) + sumPoints(m) * 3 + rand(rng) * 18,
  }));
  scored.sort((a, b) => b.waste - a.waste);
  if (rand(rng) < 0.35) return moves[Math.floor(rand(rng) * moves.length)];
  const top = Math.max(1, Math.ceil(scored.length * 0.4));
  return scored[Math.floor(rand(rng) * top)].m;
}

function chooseEasyBury(hand, kittySize, trumpSuit, trumpRank, rng) {
  const scored = hand.map((c) => {
    const isT = effectiveSuit(c, trumpSuit, trumpRank) === "T";
    const ord = cardOrder(c, trumpSuit, trumpRank);
    // Poor burying: throw away high cards and trumps, and sometimes points.
    let bury = ord * 3 + (isT ? 25 : 0) + cardPoints(c) * 1.5 + rand(rng) * 20;
    return { card: c, bury };
  });
  scored.sort((a, b) => b.bury - a.bury);
  return scored.slice(0, kittySize).map((x) => x.card);
}

function chooseEasyDeclaration(hand, seat, trumpRank, current, rng) {
  if (rand(rng) > 0.18) return null;
  const opts = getLegalDeclarations(hand, seat, trumpRank, current);
  if (opts.length === 0) return null;
  return opts[Math.floor(rand(rng) * opts.length)];
}

function cardKey(c) {
  return c.suit + "-" + c.rank;
}

function buildMemory(ctx, seat, trumpSuit, trumpRank) {
  const played = [];
  for (const trick of ctx.trickHistory || []) {
    for (const p of trick.plays || []) played.push(...p.cards);
  }
  for (const p of ctx.trickPlays || []) played.push(...p.cards);
  const voids = Array.from({ length: ctx.playerCount }, () => new Set());
  const noteTrick = (plays) => {
    if (!plays || plays.length === 0) return;
    const leadPattern = analyzePlay(plays[0].cards, trumpSuit, trumpRank);
    if (!leadPattern) return;
    const need = leadPattern.type === "single" ? 1 : leadPattern.pairCount * 2;
    for (let i = 1; i < plays.length; i++) {
      const p = plays[i];
      const inSuit = p.cards.filter((c) => effectiveSuit(c, trumpSuit, trumpRank) === leadPattern.suit).length;
      if (inSuit < need && inSuit < p.cards.length) voids[p.seat].add(leadPattern.suit);
      if (inSuit === 0) voids[p.seat].add(leadPattern.suit);
    }
  };
  for (const trick of ctx.trickHistory || []) noteTrick(trick.plays);
  noteTrick(ctx.trickPlays || []);

  const playedCount = new Map();
  for (const c of played) playedCount.set(cardKey(c), (playedCount.get(cardKey(c)) || 0) + 1);
  return { played, playedCount, voids };
}

function remainingHigher(card, hand, memory, trumpSuit, trumpRank, decks) {
  const eff = effectiveSuit(card, trumpSuit, trumpRank);
  const ord = cardOrder(card, trumpSuit, trumpRank);
  // Count unseen cards of same effective suit with higher order.
  const mine = new Map();
  for (const c of hand) mine.set(cardKey(c), (mine.get(cardKey(c)) || 0) + 1);
  let higher = 0;
  const ranks = [];
  for (let r = 2; r <= 14; r++) ranks.push(r);
  const candidates = [];
  for (const suit of NON_JOKER_SUITS) {
    for (const r of ranks) candidates.push({ suit, rank: r });
  }
  candidates.push({ suit: "J", rank: 15 }, { suit: "J", rank: 16 });
  for (const proto of candidates) {
    if (effectiveSuit(proto, trumpSuit, trumpRank) !== eff) continue;
    if (cardOrder(proto, trumpSuit, trumpRank) <= ord) continue;
    const copies = proto.suit === "J" ? decks : decks;
    const seen = (memory.playedCount.get(cardKey(proto)) || 0) + (mine.get(cardKey(proto)) || 0);
    higher += Math.max(0, copies - seen);
  }
  return higher;
}

function teammates(seat, playerCount) {
  const out = [];
  for (let s = 0; s < playerCount; s++) if (s !== seat && seatTeam(s) === seatTeam(seat)) out.push(s);
  return out;
}

function opponents(seat, playerCount) {
  const out = [];
  for (let s = 0; s < playerCount; s++) if (seatTeam(s) !== seatTeam(seat)) out.push(s);
  return out;
}

function chooseHardPlay(seat, hand, trickPlays, trumpSuit, trumpRank, playerCount, ctx) {
  const cfg = getGameConfig(playerCount);
  const memory = buildMemory({ ...ctx, playerCount, trickPlays }, seat, trumpSuit, trumpRank);
  const moves = legalMovesFor(hand, trickPlays, trumpSuit, trumpRank);
  if (moves.length === 0) return chooseAiPlay(seat, hand, trickPlays, trumpSuit, trumpRank, playerCount);

  const trumpsInHand = hand.filter((c) => effectiveSuit(c, trumpSuit, trumpRank) === "T");

  if (!trickPlays || trickPlays.length === 0) {
    const scored = moves.map((m) => {
      const pat = analyzePlay(m, trumpSuit, trumpRank);
      let score = 0;
      const boss = m.every((c) => remainingHigher(c, hand, memory, trumpSuit, trumpRank, cfg.decks) === 0);
      const pts = sumPoints(m);
      if (pat.suit === "T") {
        // Draw trumps when strong.
        score += trumpsInHand.length >= Math.max(6, Math.floor(hand.length * 0.35)) ? 28 : -8;
        score += pat.type === "pair" ? 6 : 0;
        score += boss ? 10 : -4;
      } else {
        if (boss) score += 22;
        else score -= cardOrder(m[0], trumpSuit, trumpRank);
        // Lead a suit a partner is void in, so the partner can ruff.
        const mates = teammates(seat, playerCount);
        const opps = opponents(seat, playerCount);
        const mateVoid = mates.some((s) => memory.voids[s].has(pat.suit));
        const oppVoid = opps.some((s) => memory.voids[s].has(pat.suit));
        if (mateVoid && !oppVoid) score += 16;
        if (oppVoid && !mateVoid) score -= 10;
        if (pts > 0 && !boss) score -= 14;
        // Hold boss cards: don't lead a non-boss ace-like card early if alternatives exist.
        if (!boss && cardOrder(m[0], trumpSuit, trumpRank) >= 10) score -= 6;
      }
      if (pat.type === "tractor") score += 8;
      if (pat.type === "pair" && boss) score += 4;
      return { m, score };
    });
    scored.sort((a, b) => b.score - a.score);
    return scored[0].m;
  }

  const leadPattern = analyzePlay(trickPlays[0].cards, trumpSuit, trumpRank);
  const current = resolveTrickWinner(trickPlays, trumpSuit, trumpRank);
  const partnerWinning = seatTeam(current.winner) === seatTeam(seat);
  const pointsInTrick = trickPlays.reduce((acc, p) => acc + sumPoints(p.cards), 0);
  const isLast = trickPlays.length === playerCount - 1;
  const later = [];
  const leader = trickPlays[0].seat;
  for (let i = 1; i < playerCount; i++) {
    const s = (leader + i) % playerCount;
    if (!trickPlays.some((p) => p.seat === s)) later.push(s);
  }

  const beats = (cards) => resolveTrickWinner([...trickPlays, { seat, cards }], trumpSuit, trumpRank).winner === seat;

  const partnerCertain = partnerWinning && isLast;
  const scored = moves.map((m) => {
    const pts = sumPoints(m);
    const cost = playCost(m, trumpSuit, trumpRank);
    const wins = beats(m);
    let score = 0;
    if (partnerWinning) {
      // Feed points to partner when partner is certain to win; otherwise avoid handing points to opponents.
      if (partnerCertain || (partnerWinning && later.every((s) => seatTeam(s) === seatTeam(seat) || memory.voids[s].has(leadPattern.suit) === false))) {
        score += pts * 12;
      } else if (partnerCertain) {
        score += pts * 12;
      } else {
        score -= pts * 8;
      }
      if (wins && !isLast) score -= 6;
      score -= cost * 0.15;
    } else {
      if (wins) {
        score += 20 + pointsInTrick * 2 + (isLast ? pts * 3 : 0);
        score -= cost * 0.4;
        const ruff = leadPattern.suit !== "T" && effectiveSuit(m[0], trumpSuit, trumpRank) === "T";
        if (ruff && pointsInTrick < 5 && hand.length > 6) score -= 12;
      } else {
        score -= pts * 16;
        score -= cost * 0.2;
      }
    }
    if (partnerCertain && !wins) score += pts * 10;
    return { m, score };
  });
  scored.sort((a, b) => b.score - a.score);
  return scored[0].m;
}

function chooseHardBury(hand, kittySize, trumpSuit, trumpRank) {
  const suitCounts = new Map();
  for (const c of hand) {
    const s = effectiveSuit(c, trumpSuit, trumpRank);
    suitCounts.set(s, (suitCounts.get(s) || 0) + 1);
  }
  const pairIds = new Set();
  for (const p of extractPairs(hand, trumpSuit, trumpRank)) {
    pairIds.add(p.pair[0].id);
    pairIds.add(p.pair[1].id);
  }
  // Prefer voiding the shortest non-trump suits.
  const sideSuits = ["S", "H", "C", "D"].filter((s) => s !== trumpSuit);
  sideSuits.sort((a, b) => (suitCounts.get(a) || 0) - (suitCounts.get(b) || 0));
  const voidTarget = sideSuits[0];

  const scored = hand.map((c) => {
    const s = effectiveSuit(c, trumpSuit, trumpRank);
    const ord = cardOrder(c, trumpSuit, trumpRank);
    let keep = 0;
    if (s === "T") keep += 120 + ord * 5;
    else {
      keep += ord * 3;
      if (c.rank === 14) keep += 20;
      if (s === voidTarget) keep -= 30;
      const cnt = suitCounts.get(s) || 0;
      if (cnt <= 2) keep -= 16;
    }
    if (pairIds.has(c.id)) keep += 18;
    // Declarer: burying points is unsafe if attackers win the last trick.
    keep += cardPoints(c) * 6;
    return { card: c, keep };
  });
  scored.sort((a, b) => a.keep - b.keep);
  const chosen = [];
  const pool = scored.map((x) => x.card);
  // If the shortest suit can be fully buried, do that first.
  const targetCards = pool.filter((c) => effectiveSuit(c, trumpSuit, trumpRank) === voidTarget);
  if (targetCards.length > 0 && targetCards.length <= kittySize) {
    for (const c of targetCards) chosen.push(c);
  }
  for (const c of pool) {
    if (chosen.length >= kittySize) break;
    if (chosen.some((x) => x.id === c.id)) continue;
    chosen.push(c);
  }
  return chosen.slice(0, kittySize);
}

function handStrength(hand, trumpRank, suit) {
  let score = 0;
  let suitLen = 0;
  for (const c of hand) {
    if (c.rank === 16) score += 4;
    else if (c.rank === 15) score += 3;
    else if (c.rank === trumpRank) score += 2;
    if (suit && suit !== "NT" && c.suit === suit && c.rank !== trumpRank) suitLen++;
    if (c.rank === 14 && c.suit !== "J") score += 1.5;
    if (cardPoints(c) > 0) score += 0.3;
  }
  score += suitLen * 1.2;
  score += extractPairs(hand, suit === "NT" ? null : suit, trumpRank).length * 1.5;
  return score;
}

function chooseHardDeclaration(hand, seat, trumpRank, current) {
  const opts = getLegalDeclarations(hand, seat, trumpRank, current);
  if (opts.length === 0) return null;
  const ranked = opts.map((o) => ({ o, strength: handStrength(hand, trumpRank, o.suit) + o.strength * 2 }));
  ranked.sort((a, b) => b.strength - a.strength);
  const best = ranked[0];
  if (!current && best.strength < 16) return null;
  if (current && best.o.strength <= current.strength) return null;
  if (current && best.strength < 18) return null;
  return best.o;
}

function cloneHands(hands) {
  return hands.map((h) => h.slice());
}

function removeCards(hand, cards) {
  const ids = new Set(cards.map((c) => c.id));
  return hand.filter((c) => !ids.has(c.id));
}

function teamValue(attackerPoints, declarerTeam, seat) {
  // Attackers want more points; declarers want fewer.
  return seatTeam(seat) === declarerTeam ? -attackerPoints : attackerPoints;
}

function finishScore(state) {
  const last = state.lastTrick;
  if (!last) return state.attackerPoints;
  const summary = scoreHand(
    state.attackerPoints,
    last.winner,
    last.cardsCount,
    state.kitty || [],
    state.declarerTeam,
    state.dealer,
    state.levels || [2, 2],
    state.playerCount
  );
  return summary.finalAttackerPoints;
}

function applyMove(state, seat, cards) {
  const hands = cloneHands(state.hands);
  hands[seat] = removeCards(hands[seat], cards);
  const trickPlays = [...state.trickPlays, { seat, cards }];
  const next = {
    ...state,
    hands,
    trickPlays,
  };
  if (trickPlays.length === state.playerCount) {
    const res = resolveTrickWinner(trickPlays, state.trumpSuit, state.trumpRank);
    const pts = trickPlays.reduce((acc, p) => acc + sumPoints(p.cards), 0);
    if (seatTeam(res.winner) !== state.declarerTeam) next.attackerPoints = state.attackerPoints + pts;
    next.lastTrick = { winner: res.winner, cardsCount: trickPlays[0].cards.length };
    next.trickPlays = [];
    next.turn = res.winner;
    next.trickHistory = [...(state.trickHistory || []), { plays: trickPlays, winner: res.winner }];
  } else {
    next.turn = (seat + 1) % state.playerCount;
  }
  return next;
}

function handEmpty(state) {
  return state.hands.every((h) => h.length === 0) && state.trickPlays.length === 0;
}

function perfectPolicy(state, seat) {
  const hand = state.hands[seat];
  const moves = legalMovesFor(hand, state.trickPlays, state.trumpSuit, state.trumpRank);
  if (moves.length <= 1) return moves[0] || chooseAiPlay(seat, hand, state.trickPlays, state.trumpSuit, state.trumpRank, state.playerCount);

  const trumpSuit = state.trumpSuit;
  const trumpRank = state.trumpRank;
  if (!state.trickPlays.length) {
    let best = moves[0];
    let bestScore = -Infinity;
    for (const m of moves) {
      const pat = analyzePlay(m, trumpSuit, trumpRank);
      let score = 0;
      let beaten = false;
      for (let s = 0; s < state.playerCount; s++) {
        if (s === seat) continue;
        const other = state.hands[s];
        const same = other.filter((c) => effectiveSuit(c, trumpSuit, trumpRank) === pat.suit);
        if (same.length === 0 && pat.suit !== "T") {
          const trumps = other.filter((c) => effectiveSuit(c, trumpSuit, trumpRank) === "T");
          if (seatTeam(s) !== seatTeam(seat) && trumps.length >= m.length) beaten = true;
        } else {
          const higher = same.some((c) => cardOrder(c, trumpSuit, trumpRank) > pat.topOrder);
          if (higher && seatTeam(s) !== seatTeam(seat)) beaten = true;
        }
      }
      if (!beaten) score += 30;
      if (pat.suit === "T") score += 4;
      if (sumPoints(m) > 0 && beaten) score -= 12;
      score += pat.topOrder * 0.2;
      if (score > bestScore) {
        bestScore = score;
        best = m;
      }
    }
    return best;
  }

  const current = resolveTrickWinner(state.trickPlays, trumpSuit, trumpRank);
  const partnerWinning = seatTeam(current.winner) === seatTeam(seat);
  const isLast = state.trickPlays.length === state.playerCount - 1;
  const pointsInTrick = state.trickPlays.reduce((acc, p) => acc + sumPoints(p.cards), 0);
  let best = moves[0];
  let bestScore = -Infinity;
  for (const m of moves) {
    const res = resolveTrickWinner([...state.trickPlays, { seat, cards: m }], trumpSuit, trumpRank);
    const wins = res.winner === seat;
    const pts = sumPoints(m);
    let score = 0;
    if (partnerWinning) {
      if (isLast && !wins) score += pts * 14;
      else if (isLast && wins) score += pts * 2 - playCost(m, trumpSuit, trumpRank);
      else score -= pts * 6;
      if (!wins) score += 2;
    } else if (wins) {
      score += 18 + pointsInTrick + (isLast ? pts * 4 : 0) - playCost(m, trumpSuit, trumpRank) * 0.3;
    } else {
      score -= pts * 12 + playCost(m, trumpSuit, trumpRank) * 0.2;
    }
    if (score > bestScore) {
      bestScore = score;
      best = m;
    }
  }
  return best;
}

function rollout(state, deadline) {
  let cur = state;
  let guard = 0;
  while (!handEmpty(cur) && guard++ < 400) {
    if (Date.now() > deadline && guard > 2) break;
    const seat = cur.turn;
    if (!cur.hands[seat] || cur.hands[seat].length === 0) break;
    let move;
    try {
      move = chooseAiPlay(seat, cur.hands[seat], cur.trickPlays, cur.trumpSuit, cur.trumpRank, cur.playerCount);
    } catch {
      move = perfectPolicy(cur, seat);
    }
    if (!move) break;
    cur = applyMove(cur, seat, move);
  }
  return finishScore(cur);
}

function chooseImpossiblePlay(seat, hand, trickPlays, trumpSuit, trumpRank, playerCount, ctx) {
  const budget = Math.max(20, Math.min(300, ctx.timeBudgetMs || 280));
  const start = Date.now();
  const deadline = start + budget;
  const moves = legalMovesFor(hand, trickPlays, trumpSuit, trumpRank);
  if (moves.length === 0) return chooseAiPlay(seat, hand, trickPlays, trumpSuit, trumpRank, playerCount);
  if (moves.length === 1) return moves[0];

  const base = {
    hands: ctx.hands.map((h, i) => (i === seat ? hand.slice() : h.slice())),
    trickPlays: trickPlays.map((p) => ({ seat: p.seat, cards: p.cards })),
    turn: seat,
    playerCount,
    trumpSuit,
    trumpRank,
    declarerTeam: ctx.declarerTeam,
    dealer: ctx.dealer,
    kitty: (ctx.kitty || []).slice(),
    attackerPoints: ctx.attackerPoints || 0,
    trickHistory: ctx.trickHistory || [],
    levels: ctx.levels || [2, 2],
    lastTrick: null,
  };

  // Order candidates with the perfect-info policy so good moves are searched first.
  const ordered = moves.slice();
  const pref = perfectPolicy({ ...base, hands: base.hands }, seat);
  ordered.sort((a, b) => (keyOf(b) === keyOf(pref) ? 1 : 0) - (keyOf(a) === keyOf(pref) ? 1 : 0));

  let best = ordered[0];
  let bestValue = -Infinity;
  const limit = ordered.length;
  for (let i = 0; i < limit; i++) {
    if (Date.now() > deadline && i > 0) break;
    const next = applyMove(base, seat, ordered[i]);
    const attackerPoints = rollout(next, deadline);
    const value = teamValue(attackerPoints, base.declarerTeam, seat);
    if (value > bestValue) {
      bestValue = value;
      best = ordered[i];
    }
  }
  return best;
}

function chooseImpossibleBury(hand, kittySize, trumpSuit, trumpRank) {
  // Dealer sees the kitty only after picking it up; burying still uses the strong voiding policy.
  return chooseHardBury(hand, kittySize, trumpSuit, trumpRank);
}

function chooseImpossibleDeclaration(hand, seat, trumpRank, current, ctx) {
  const opts = getLegalDeclarations(hand, seat, trumpRank, current);
  if (opts.length === 0) return null;
  let best = null;
  let bestScore = -Infinity;
  for (const o of opts) {
    let score = handStrength(hand, trumpRank, o.suit) + o.strength * 3;
    if (ctx && ctx.hands) {
      for (let s = 0; s < ctx.hands.length; s++) {
        if (s === seat) continue;
        const other = handStrength(ctx.hands[s], trumpRank, o.suit);
        score += seatTeam(s) === seatTeam(seat) ? other * 0.15 : -other * 0.25;
      }
    }
    if (score > bestScore) {
      bestScore = score;
      best = o;
    }
  }
  if (!current && bestScore < 14) return null;
  return best;
}

export function choosePlayByLevel(level, seat, hand, trickPlays, trumpSuit, trumpRank, playerCount, ctx = {}) {
  const lv = normalizeAiLevel(level);
  const rng = ctx.rng;
  if (lv === "easy") return chooseEasyPlay(seat, hand, trickPlays, trumpSuit, trumpRank, rng);
  if (lv === "hard") return chooseHardPlay(seat, hand, trickPlays, trumpSuit, trumpRank, playerCount, ctx);
  if (lv === "impossible") return chooseImpossiblePlay(seat, hand, trickPlays, trumpSuit, trumpRank, playerCount, ctx);
  return chooseAiPlay(seat, hand, trickPlays, trumpSuit, trumpRank, playerCount);
}

export function chooseBuryByLevel(level, hand, kittySize, trumpSuit, trumpRank, ctx = {}) {
  const lv = normalizeAiLevel(level);
  if (lv === "easy") return chooseEasyBury(hand, kittySize, trumpSuit, trumpRank, ctx.rng);
  if (lv === "hard") return chooseHardBury(hand, kittySize, trumpSuit, trumpRank);
  if (lv === "impossible") return chooseImpossibleBury(hand, kittySize, trumpSuit, trumpRank);
  return chooseAiBury(hand, kittySize, trumpSuit, trumpRank);
}

export function chooseDeclarationByLevel(level, hand, seat, trumpRank, current, ctx = {}) {
  const lv = normalizeAiLevel(level);
  if (lv === "easy") return chooseEasyDeclaration(hand, seat, trumpRank, current, ctx.rng);
  if (lv === "hard") return chooseHardDeclaration(hand, seat, trumpRank, current);
  if (lv === "impossible") return chooseImpossibleDeclaration(hand, seat, trumpRank, current, ctx);
  return chooseAiDeclaration(hand, seat, trumpRank, current);
}
