import assert from "node:assert/strict";
import {
  createDeck, shuffleDeck, getGameConfig, analyzePlay, validatePlay,
  resolveTrickWinner, seatTeam, sumPoints, scoreHand,
} from "../engine.js";
import {
  choosePlayByLevel, chooseBuryByLevel, chooseDeclarationByLevel, effectiveAiLevel, AI_LEVELS,
} from "../ai.js";

function deal(n) {
  const cfg = getGameConfig(n);
  const d = shuffleDeck(createDeck(cfg.decks));
  const hands = [];
  for (let i = 0; i < n; i++) hands.push(d.slice(i * cfg.handSize, (i + 1) * cfg.handSize));
  return { cfg, hands, kitty: d.slice(n * cfg.handSize) };
}

function playHand(n, levelsBySeat, budget = 25) {
  const { cfg, hands, kitty } = deal(n);
  const dealer = 0;
  const trumpSuit = "H";
  const trumpRank = 2;
  hands[dealer] = hands[dealer].concat(kitty);
  const buried = chooseBuryByLevel(levelsBySeat[dealer], hands[dealer], cfg.kittySize, trumpSuit, trumpRank);
  assert.equal(buried.length, cfg.kittySize);
  const ids = new Set(buried.map((c) => c.id));
  assert.equal(ids.size, buried.length);
  for (const c of buried) assert.ok(hands[dealer].some((h) => h.id === c.id));
  hands[dealer] = hands[dealer].filter((c) => !ids.has(c.id));

  let turn = dealer;
  let trick = [];
  let attacker = 0;
  const history = [];
  let last = null;
  let illegal = 0;
  let maxMs = 0;
  let guard = 0;
  while (hands.some((h) => h.length) && guard++ < 3000) {
    const t0 = Date.now();
    const cards = choosePlayByLevel(levelsBySeat[turn], turn, hands[turn], trick, trumpSuit, trumpRank, n, {
      hands, kitty: buried, declarerTeam: 0, dealer, attackerPoints: attacker,
      trickHistory: history, playerCount: n, levels: [2, 2], timeBudgetMs: budget,
    });
    maxMs = Math.max(maxMs, Date.now() - t0);
    const lead = trick.length ? analyzePlay(trick[0].cards, trumpSuit, trumpRank) : null;
    const v = validatePlay(cards, hands[turn], lead, trumpSuit, trumpRank);
    if (!v.valid) { illegal++; break; }
    const rm = new Set(cards.map((c) => c.id));
    hands[turn] = hands[turn].filter((c) => !rm.has(c.id));
    trick.push({ seat: turn, cards });
    if (trick.length === n) {
      const res = resolveTrickWinner(trick, trumpSuit, trumpRank);
      const pts = trick.reduce((a, p) => a + sumPoints(p.cards), 0);
      if (seatTeam(res.winner) !== 0) attacker += pts;
      last = { winner: res.winner, count: trick[0].cards.length };
      history.push({ plays: trick, winner: res.winner });
      turn = res.winner;
      trick = [];
    } else {
      turn = (turn + 1) % n;
    }
  }
  if (illegal || !last || hands.some((h) => h.length)) return { illegal: illegal || 1, maxMs, attacker: 0, teamAWon: false };
  const summary = scoreHand(attacker, last.winner, last.count, buried, 0, dealer, [2, 2], n);
  // Team A is declarer (seat 0). Team A wins the hand if declarers defend.
  return { illegal: 0, maxMs, attacker: summary.finalAttackerPoints, teamAWon: summary.declarerDefended };
}

function seatsFor(n, teamA, teamB) {
  return Array.from({ length: n }, (_, i) => (seatTeam(i) === 0 ? teamA : teamB));
}

let illegalTotal = 0;
for (const n of [4, 6, 8, 10, 12]) {
  for (const lv of AI_LEVELS) {
    const r = playHand(n, Array(n).fill(lv), lv === "impossible" ? 40 : 25);
    illegalTotal += r.illegal;
    assert.equal(r.illegal, 0, lv + " illegal at " + n + " players");
  }
}
console.log("Legality: all levels legal for 4-12 players");

assert.equal(effectiveAiLevel({ isHuman: true, connected: false, aiLevel: "easy" }, "hard"), "hard");
assert.equal(effectiveAiLevel({ isHuman: false, aiLevel: "impossible" }, "easy"), "impossible");
assert.equal(effectiveAiLevel({ isHuman: false, aiLevel: null }, "hard"), "hard");

function match(n, a, b, hands, budget) {
  let aWins = 0;
  let margin = 0;
  for (let i = 0; i < hands; i++) {
    // Alternate which team is which by swapping levels every other hand, and swap declarer perspective by seating.
    const swap = i % 2 === 1;
    const levels = swap ? seatsFor(n, b, a) : seatsFor(n, a, b);
    const r = playHand(n, levels, budget);
    assert.equal(r.illegal, 0);
    const aIsDeclarer = !swap;
    const aWon = aIsDeclarer ? r.teamAWon : !r.teamAWon;
    // Point margin from A's perspective: declarer wants low attacker points.
    const signed = aIsDeclarer ? -r.attacker : r.attacker;
    // When swapped, team A seats hold level b, so invert.
    const aMargin = signed;
    if (aWon) aWins++;
    margin += aMargin;
  }
  return { winRate: aWins / hands, avgMargin: margin / hands, hands };
}

const hardEasy = match(4, "hard", "easy", 24, 20);
const impNormal = match(4, "impossible", "normal", 12, 45);
console.log("Hard vs Easy:", hardEasy);
console.log("Impossible vs Normal:", impNormal);

const timing = [];
for (let i = 0; i < 6; i++) {
  const r = playHand(4, Array(4).fill("impossible"), 280);
  timing.push(r.maxMs);
  assert.equal(r.illegal, 0);
}
const worst = Math.max(...timing);
console.log("Impossible worst move ms:", worst, timing);
assert.ok(worst <= 450, "Impossible move exceeded budget: " + worst);

if (!(hardEasy.winRate > 0.5)) console.log("WARN hard did not beat easy");
if (!(impNormal.winRate > 0.5)) console.log("WARN impossible did not beat normal");
assert.ok(hardEasy.winRate >= 0.5, "Hard should beat Easy");
assert.ok(impNormal.winRate >= 0.5, "Impossible should beat Normal");
console.log("AI LEVEL TESTS PASSED");
