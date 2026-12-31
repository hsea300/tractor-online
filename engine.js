// Tractor (拖拉机 / Sheng Ji / 升级) Multi-Deck Pure Game Engine (4–12 players, 2–6 decks)

export const NON_JOKER_SUITS = ["S", "H", "C", "D"];

export const SUIT_SYMBOLS = {
  S: "♠",
  H: "♥",
  C: "♣",
  D: "♦",
};

export const SUIT_NAMES = {
  S: "Spades",
  H: "Hearts",
  C: "Clubs",
  D: "Diamonds",
};

export const VALID_PLAYER_COUNTS = [4, 6, 8, 10, 12];

export function getGameConfig(playerCount) {
  if (!VALID_PLAYER_COUNTS.includes(playerCount)) {
    throw new Error(`Unsupported playerCount: ${playerCount}`);
  }
  const decks = playerCount / 2;
  const totalCards = decks * 54;
  const handSize = playerCount === 4 ? 25 : 26;
  const kittySize = totalCards - playerCount * handSize;
  const totalPoints = decks * 100;
  const takeOverThreshold = decks * 40;
  const levelStep = decks * 20;
  return {
    playerCount,
    decks,
    totalCards,
    handSize,
    kittySize,
    totalPoints,
    takeOverThreshold,
    levelStep,
  };
}

export function seatTeam(seat) {
  return seat % 2; // 0 = Team A (even seats), 1 = Team B (odd seats)
}

export function rankLabel(rank) {
  if (rank <= 10) return String(rank);
  if (rank === 11) return "J";
  if (rank === 12) return "Q";
  if (rank === 13) return "K";
  if (rank === 14) return "A";
  if (rank === 15) return "SJ";
  return "BJ";
}

export function formatCardShort(c) {
  if (c.rank === 16) return "BJ";
  if (c.rank === 15) return "SJ";
  return `${SUIT_SYMBOLS[c.suit]}${rankLabel(c.rank)}`;
}

export function formatTrumpLabel(trumpSuit, trumpRank) {
  if (!trumpSuit) return `Undeclared (${rankLabel(trumpRank)})`;
  if (trumpSuit === "NT") return `No-Trump (${rankLabel(trumpRank)})`;
  return `${SUIT_SYMBOLS[trumpSuit]} ${rankLabel(trumpRank)}`;
}

export function cardPoints(card) {
  if (card.rank === 5) return 5;
  if (card.rank === 10 || card.rank === 13) return 10;
  return 0;
}

export function sumPoints(cards) {
  let total = 0;
  for (const c of cards) total += cardPoints(c);
  return total;
}

export function createDeck(decks = 2) {
  const cards = [];
  let id = 0;
  for (let deck = 0; deck < decks; deck++) {
    for (const suit of NON_JOKER_SUITS) {
      for (let rank = 2; rank <= 14; rank++) {
        cards.push({ id: id++, deck, suit, rank });
      }
    }
    cards.push({ id: id++, deck, suit: "J", rank: 15 }); // Small Joker
    cards.push({ id: id++, deck, suit: "J", rank: 16 }); // Big Joker
  }
  return cards;
}

export function shuffleDeck(cards) {
  const arr = [...cards];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return arr;
}

export function effectiveSuit(card, trumpSuit, trumpRank) {
  if (card.suit === "J") return "T";
  if (card.rank === trumpRank) return "T";
  if (trumpSuit && trumpSuit !== "NT" && card.suit === trumpSuit) return "T";
  return card.suit;
}

export function cardOrder(card, trumpSuit, trumpRank) {
  const eff = effectiveSuit(card, trumpSuit, trumpRank);
  if (eff !== "T") {
    return card.rank < trumpRank ? card.rank - 2 : card.rank - 3;
  }
  if (trumpSuit === "NT") {
    if (card.rank === 16) return 2;
    if (card.rank === 15) return 1;
    return 0;
  }
  if (card.rank === 16) return 15;
  if (card.rank === 15) return 14;
  if (card.rank === trumpRank) {
    return card.suit === trumpSuit ? 13 : 12;
  }
  return card.rank < trumpRank ? card.rank - 2 : card.rank - 3;
}

export function isIdenticalCard(a, b) {
  return a.suit === b.suit && a.rank === b.rank;
}

export function sortHand(hand, trumpSuit, trumpRank) {
  const suitPriority = { T: 0, S: 1, H: 2, C: 3, D: 4 };
  const effSuit = trumpSuit ?? "NT";
  return [...hand].sort((a, b) => {
    const ea = effectiveSuit(a, trumpSuit, trumpRank);
    const eb = effectiveSuit(b, trumpSuit, trumpRank);
    if (suitPriority[ea] !== suitPriority[eb]) {
      return suitPriority[ea] - suitPriority[eb];
    }
    const oa = cardOrder(a, effSuit, trumpRank);
    const ob = cardOrder(b, effSuit, trumpRank);
    if (oa !== ob) return ob - oa;
    if (a.suit !== b.suit) return a.suit.localeCompare(b.suit);
    return a.id - b.id;
  });
}

// Extract all disjoint identical pairs (supports 3..6 decks where 4 identical cards = 2 pairs, 6 = 3 pairs)
export function extractPairs(cards, trumpSuit, trumpRank) {
  const map = new Map();
  for (const c of cards) {
    const key = `${c.suit}-${c.rank}`;
    const arr = map.get(key);
    if (arr) arr.push(c);
    else map.set(key, [c]);
  }
  const pairs = [];
  for (const group of map.values()) {
    const count = Math.floor(group.length / 2);
    const ord = cardOrder(group[0], trumpSuit, trumpRank);
    for (let i = 0; i < count; i++) {
      pairs.push({
        pair: [group[i * 2], group[i * 2 + 1]],
        order: ord,
      });
    }
  }
  pairs.sort((a, b) => a.order - b.order);
  return pairs;
}

export function analyzePlay(cards, trumpSuit, trumpRank) {
  if (!cards || cards.length === 0) return null;
  const eff = effectiveSuit(cards[0], trumpSuit, trumpRank);
  for (let i = 1; i < cards.length; i++) {
    if (effectiveSuit(cards[i], trumpSuit, trumpRank) !== eff) return null;
  }

  if (cards.length === 1) {
    return {
      type: "single",
      suit: eff,
      topOrder: cardOrder(cards[0], trumpSuit, trumpRank),
      pairCount: 0,
    };
  }

  if (cards.length === 2) {
    if (isIdenticalCard(cards[0], cards[1])) {
      return {
        type: "pair",
        suit: eff,
        topOrder: cardOrder(cards[0], trumpSuit, trumpRank),
        pairCount: 1,
      };
    }
    return null;
  }

  // Tractor: even length >= 4, composed of distinct consecutive pairs (each identical pair appears once)
  if (cards.length % 2 !== 0) return null;
  const pairMap = new Map();
  for (const c of cards) {
    const key = `${c.suit}-${c.rank}`;
    const arr = pairMap.get(key);
    if (arr) arr.push(c);
    else pairMap.set(key, [c]);
  }
  const orders = [];
  for (const group of pairMap.values()) {
    if (group.length !== 2) return null;
    orders.push(cardOrder(group[0], trumpSuit, trumpRank));
  }
  orders.sort((a, b) => a - b);
  for (let i = 1; i < orders.length; i++) {
    if (orders[i] !== orders[i - 1] + 1) return null;
  }
  return {
    type: "tractor",
    suit: eff,
    topOrder: orders[orders.length - 1],
    pairCount: orders.length,
  };
}

export function maxTractorPairs(cards, trumpSuit, trumpRank) {
  const pairs = extractPairs(cards, trumpSuit, trumpRank);
  if (pairs.length < 2) return 0;
  const uniqueOrders = Array.from(new Set(pairs.map((p) => p.order))).sort((a, b) => a - b);
  let best = 1;
  let cur = 1;
  for (let i = 1; i < uniqueOrders.length; i++) {
    if (uniqueOrders[i] === uniqueOrders[i - 1] + 1) {
      cur++;
      if (cur > best) best = cur;
    } else {
      cur = 1;
    }
  }
  return best >= 2 ? best : 0;
}

export function suitDisplayName(s) {
  if (s === "T") return "Trump";
  return `${SUIT_SYMBOLS[s]} ${SUIT_NAMES[s]}`;
}

export function patternDescription(pat) {
  const s = suitDisplayName(pat.suit);
  if (pat.type === "single") return `${s} Single`;
  if (pat.type === "pair") return `${s} Pair`;
  return `${s} ${pat.pairCount}-Pair Tractor`;
}

export function validatePlay(selected, hand, leadPattern, trumpSuit, trumpRank) {
  if (!selected || selected.length === 0) {
    return { valid: false, reason: "Select cards to play." };
  }
  const handIds = new Set(hand.map((c) => c.id));
  const seen = new Set();
  for (const c of selected) {
    if (!handIds.has(c.id)) return { valid: false, reason: "Selected card is not in your hand." };
    if (seen.has(c.id)) return { valid: false, reason: "Duplicate card in selection." };
    seen.add(c.id);
  }

  if (!leadPattern) {
    const pat = analyzePlay(selected, trumpSuit, trumpRank);
    if (!pat) {
      return {
        valid: false,
        reason:
          "Lead must be a single card, an identical pair, or a tractor (consecutive pairs in the same suit).",
      };
    }
    return { valid: true, pattern: pat };
  }

  const reqCount = leadPattern.type === "single" ? 1 : leadPattern.pairCount * 2;
  if (selected.length !== reqCount) {
    return {
      valid: false,
      reason: `Play exactly ${reqCount} card${reqCount > 1 ? "s" : ""} to follow ${patternDescription(leadPattern)}.`,
    };
  }

  const leadSuit = leadPattern.suit;
  const handInSuit = hand.filter((c) => effectiveSuit(c, trumpSuit, trumpRank) === leadSuit);
  const selInSuit = selected.filter((c) => effectiveSuit(c, trumpSuit, trumpRank) === leadSuit);

  if (handInSuit.length < reqCount) {
    if (selInSuit.length < handInSuit.length) {
      return {
        valid: false,
        reason: `Play all ${handInSuit.length} of your ${suitDisplayName(leadSuit)} card${handInSuit.length > 1 ? "s" : ""} first.`,
      };
    }
    return { valid: true, pattern: analyzePlay(selected, trumpSuit, trumpRank) ?? undefined };
  }

  if (selInSuit.length < reqCount) {
    return {
      valid: false,
      reason: `Follow suit with ${reqCount} ${suitDisplayName(leadSuit)} card${reqCount > 1 ? "s" : ""}.`,
    };
  }

  if (leadPattern.type === "single") {
    return { valid: true, pattern: analyzePlay(selected, trumpSuit, trumpRank) ?? undefined };
  }

  const handPairs = extractPairs(handInSuit, trumpSuit, trumpRank);
  const selPairs = extractPairs(selected, trumpSuit, trumpRank);

  if (leadPattern.type === "pair") {
    if (handPairs.length >= 1 && selPairs.length < 1) {
      return {
        valid: false,
        reason: `You hold a pair in ${suitDisplayName(leadSuit)} and must play a pair.`,
      };
    }
    return { valid: true, pattern: analyzePlay(selected, trumpSuit, trumpRank) ?? undefined };
  }

  const k = leadPattern.pairCount;
  const handMaxT = maxTractorPairs(handInSuit, trumpSuit, trumpRank);
  const selMaxT = maxTractorPairs(selected, trumpSuit, trumpRank);

  if (handMaxT >= k && selMaxT < k) {
    return {
      valid: false,
      reason: `You hold a ${k}-pair tractor in ${suitDisplayName(leadSuit)} and must play it.`,
    };
  }

  const reqPairs = Math.min(handPairs.length, k);
  if (selPairs.length < reqPairs) {
    return {
      valid: false,
      reason: `Include at least ${reqPairs} pair${reqPairs > 1 ? "s" : ""} in ${suitDisplayName(leadSuit)}.`,
    };
  }

  if (handMaxT >= 2 && handMaxT < k && selMaxT < handMaxT) {
    return {
      valid: false,
      reason: `Include your ${handMaxT}-pair tractor in ${suitDisplayName(leadSuit)}.`,
    };
  }

  return { valid: true, pattern: analyzePlay(selected, trumpSuit, trumpRank) ?? undefined };
}

export function resolveTrickWinner(plays, trumpSuit, trumpRank) {
  const lead = plays[0];
  const leadPattern = analyzePlay(lead.cards, trumpSuit, trumpRank);
  let winner = lead.seat;
  let winningPattern = leadPattern;

  for (let i = 1; i < plays.length; i++) {
    const p = plays[i];
    const pat = analyzePlay(p.cards, trumpSuit, trumpRank);
    if (!pat) continue;
    if (pat.type !== leadPattern.type || pat.pairCount !== leadPattern.pairCount) continue;

    if (winningPattern.suit === "T") {
      if (pat.suit === "T" && pat.topOrder > winningPattern.topOrder) {
        winner = p.seat;
        winningPattern = pat;
      }
    } else {
      if (pat.suit === "T") {
        winner = p.seat;
        winningPattern = pat;
      } else if (pat.suit === leadPattern.suit && pat.topOrder > winningPattern.topOrder) {
        winner = p.seat;
        winningPattern = pat;
      }
    }
  }
  return { winner, winningPattern };
}

export function scoreHand(
  trickAttackerPoints,
  lastTrickWinner,
  lastWinningCardsCount,
  kitty,
  declarerTeam,
  dealer,
  levels,
  playerCount = 4
) {
  const cfg = getGameConfig(playerCount);
  const kittyPoints = sumPoints(kitty);
  const attackerWonLast = seatTeam(lastTrickWinner) !== declarerTeam;
  const kittyMultiplier = attackerWonLast ? 2 * lastWinningCardsCount : 0;
  const kittyBonus = kittyPoints * kittyMultiplier;
  const finalAttackerPoints = trickAttackerPoints + kittyBonus;

  const newLevels = [levels[0], levels[1]];
  if (finalAttackerPoints < cfg.takeOverThreshold) {
    let delta = 1;
    if (finalAttackerPoints === 0) delta = 3;
    else if (finalAttackerPoints < cfg.levelStep) delta = 2;
    newLevels[declarerTeam] += delta;
    const matchWinner = newLevels[declarerTeam] > 14 ? declarerTeam : null;
    return {
      kitty,
      kittyPoints,
      kittyMultiplier,
      kittyBonus,
      trickAttackerPoints,
      finalAttackerPoints,
      takeOverThreshold: cfg.takeOverThreshold,
      declarerDefended: true,
      levelDelta: delta,
      prevLevels: [levels[0], levels[1]],
      newLevels,
      newDeclarerTeam: declarerTeam,
      newDealer: (dealer + 2) % playerCount,
      lastTrickWinner,
      matchWinner,
    };
  } else {
    const newDeclarerTeam = declarerTeam === 0 ? 1 : 0;
    const delta = Math.floor((finalAttackerPoints - cfg.takeOverThreshold) / cfg.levelStep);
    newLevels[newDeclarerTeam] += delta;
    const matchWinner = newLevels[newDeclarerTeam] > 14 ? newDeclarerTeam : null;
    return {
      kitty,
      kittyPoints,
      kittyMultiplier,
      kittyBonus,
      trickAttackerPoints,
      finalAttackerPoints,
      takeOverThreshold: cfg.takeOverThreshold,
      declarerDefended: false,
      levelDelta: delta,
      prevLevels: [levels[0], levels[1]],
      newLevels,
      newDeclarerTeam,
      newDealer: (dealer + 1) % playerCount,
      lastTrickWinner,
      matchWinner,
    };
  }
}

export function getLegalDeclarations(hand, seat, trumpRank, current) {
  const options = [];
  const counts = { S: 0, H: 0, C: 0, D: 0 };
  let sjCount = 0;
  let bjCount = 0;
  for (const c of hand) {
    if (c.rank === trumpRank && c.suit !== "J") counts[c.suit]++;
    if (c.rank === 15) sjCount++;
    if (c.rank === 16) bjCount++;
  }

  for (const suit of NON_JOKER_SUITS) {
    if (counts[suit] >= 1 && !current) {
      options.push({
        seat,
        suit,
        strength: 1,
        label: `${SUIT_SYMBOLS[suit]}${rankLabel(trumpRank)} (Single)`,
      });
    }
    if (counts[suit] >= 2 && (!current || current.strength < 2)) {
      options.push({
        seat,
        suit,
        strength: 2,
        label: `${SUIT_SYMBOLS[suit]}${rankLabel(trumpRank)} Pair`,
      });
    }
  }
  if (sjCount >= 2 && (!current || current.strength < 3)) {
    options.push({
      seat,
      suit: "NT",
      strength: 3,
      label: "Small Joker Pair (No-Trump)",
    });
  }
  if (bjCount >= 2 && (!current || current.strength < 4)) {
    options.push({
      seat,
      suit: "NT",
      strength: 4,
      label: "Big Joker Pair (No-Trump)",
    });
  }
  return options;
}

export function chooseAiDeclaration(hand, seat, trumpRank, current) {
  const opts = getLegalDeclarations(hand, seat, trumpRank, current);
  if (opts.length === 0) return null;

  const suitLen = { S: 0, H: 0, C: 0, D: 0 };
  for (const c of hand) {
    if (c.suit !== "J" && c.rank !== trumpRank) suitLen[c.suit]++;
  }

  const pairOpts = opts.filter((o) => o.strength === 2 && o.suit !== "NT");
  if (pairOpts.length > 0) {
    pairOpts.sort((a, b) => suitLen[b.suit] - suitLen[a.suit]);
    const best = pairOpts[0];
    if (!current || suitLen[best.suit] >= 4) return best;
  }

  const bjOpt = opts.find((o) => o.strength === 4);
  if (bjOpt) {
    const highCount = hand.filter((c) => c.rank >= 13 && c.suit !== "J").length;
    if (highCount >= 6) return bjOpt;
  }

  if (!current) {
    const singleOpts = opts.filter((o) => o.strength === 1);
    if (singleOpts.length > 0) {
      singleOpts.sort((a, b) => suitLen[b.suit] - suitLen[a.suit]);
      if (suitLen[singleOpts[0].suit] >= 4) return singleOpts[0];
    }
  }
  return null;
}

export function findTractorsOfLength(cards, k, trumpSuit, trumpRank) {
  const pairs = extractPairs(cards, trumpSuit, trumpRank);
  if (pairs.length < k) return [];
  const byOrder = new Map();
  for (const p of pairs) {
    const list = byOrder.get(p.order);
    if (list) list.push(p.pair);
    else byOrder.set(p.order, [p.pair]);
  }
  const orders = Array.from(byOrder.keys()).sort((a, b) => a - b);
  const results = [];
  for (let i = 0; i <= orders.length - k; i++) {
    let ok = true;
    for (let j = 1; j < k; j++) {
      if (orders[i + j] !== orders[i] + j) {
        ok = false;
        break;
      }
    }
    if (ok) {
      const combo = [];
      for (let j = 0; j < k; j++) {
        combo.push(...byOrder.get(orders[i] + j)[0]);
      }
      results.push(combo);
    }
  }
  return results;
}

export function chooseAiBury(hand, kittySize, trumpSuit, trumpRank) {
  const suitCounts = new Map();
  for (const c of hand) {
    const s = effectiveSuit(c, trumpSuit, trumpRank);
    suitCounts.set(s, (suitCounts.get(s) ?? 0) + 1);
  }
  const pairIds = new Set();
  for (const p of extractPairs(hand, trumpSuit, trumpRank)) {
    pairIds.add(p.pair[0].id);
    pairIds.add(p.pair[1].id);
  }

  const scored = hand.map((c) => {
    const s = effectiveSuit(c, trumpSuit, trumpRank);
    const ord = cardOrder(c, trumpSuit, trumpRank);
    let keep = 0;
    if (s === "T") {
      keep += 100 + ord * 4;
    } else {
      keep += ord * 3;
      if (c.rank === 14) keep += 25;
      const cnt = suitCounts.get(s) ?? 0;
      if (cnt <= 3 && c.rank !== 14) keep -= 18;
    }
    if (pairIds.has(c.id)) keep += 14;
    keep += cardPoints(c) * 2.5;
    return { card: c, keep };
  });

  scored.sort((a, b) => a.keep - b.keep);
  return scored.slice(0, kittySize).map((x) => x.card);
}

function pickFillCards(pool, count, mode, trumpSuit, trumpRank) {
  if (count <= 0) return [];
  const scored = pool.map((c) => {
    const eff = effectiveSuit(c, trumpSuit, trumpRank);
    const ord = cardOrder(c, trumpSuit, trumpRank);
    const pts = cardPoints(c);
    if (mode === "dumpPoints") {
      return { card: c, score: pts * 10 - (eff === "T" ? 40 : 0) - ord };
    }
    return { card: c, score: -(pts * 10 + (eff === "T" ? 50 : 0) + ord * 2) };
  });
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, count).map((x) => x.card);
}

export function generateAiFollowCandidates(hand, leadPattern, trumpSuit, trumpRank) {
  const reqCount = leadPattern.type === "single" ? 1 : leadPattern.pairCount * 2;
  const leadSuit = leadPattern.suit;
  const inSuit = hand.filter((c) => effectiveSuit(c, trumpSuit, trumpRank) === leadSuit);
  const outSuit = hand.filter((c) => effectiveSuit(c, trumpSuit, trumpRank) !== leadSuit);

  const candidates = [];

  if (inSuit.length < reqCount) {
    const needed = reqCount - inSuit.length;
    candidates.push([...inSuit, ...pickFillCards(outSuit, needed, "low", trumpSuit, trumpRank)]);
    candidates.push([...inSuit, ...pickFillCards(outSuit, needed, "dumpPoints", trumpSuit, trumpRank)]);

    if (inSuit.length === 0 && leadSuit !== "T") {
      const trumps = outSuit.filter((c) => effectiveSuit(c, trumpSuit, trumpRank) === "T");
      if (leadPattern.type === "single") {
        for (const t of trumps) candidates.push([t]);
      } else if (leadPattern.type === "pair") {
        for (const p of extractPairs(trumps, trumpSuit, trumpRank)) {
          candidates.push([p.pair[0], p.pair[1]]);
        }
      } else {
        for (const tr of findTractorsOfLength(trumps, leadPattern.pairCount, trumpSuit, trumpRank)) {
          candidates.push(tr);
        }
      }
    }
    return candidates;
  }

  if (leadPattern.type === "single") {
    return inSuit.map((c) => [c]);
  }

  const inPairs = extractPairs(inSuit, trumpSuit, trumpRank);
  if (leadPattern.type === "pair") {
    if (inPairs.length > 0) {
      return inPairs.map((p) => [p.pair[0], p.pair[1]]);
    }
    candidates.push(pickFillCards(inSuit, 2, "low", trumpSuit, trumpRank));
    candidates.push(pickFillCards(inSuit, 2, "dumpPoints", trumpSuit, trumpRank));
    return candidates;
  }

  const k = leadPattern.pairCount;
  const tractorsK = findTractorsOfLength(inSuit, k, trumpSuit, trumpRank);
  if (tractorsK.length > 0) return tractorsK;

  const maxT = maxTractorPairs(inSuit, trumpSuit, trumpRank);
  const baseTractors =
    maxT >= 2 && maxT < k ? findTractorsOfLength(inSuit, maxT, trumpSuit, trumpRank) : [[]];

  for (const base of baseTractors.slice(0, 6)) {
    const usedIds = new Set(base.map((c) => c.id));
    const remCards = inSuit.filter((c) => !usedIds.has(c.id));
    const remPairs = extractPairs(remCards, trumpSuit, trumpRank);
    const pairsNeeded = Math.min(remPairs.length, k - base.length / 2);

    const pairOrders = [
      remPairs.slice(0, pairsNeeded),
      remPairs.slice(remPairs.length - pairsNeeded),
    ];
    for (const chosenPairs of pairOrders) {
      const picked = [...base];
      const pIds = new Set(picked.map((c) => c.id));
      for (const p of chosenPairs) {
        picked.push(p.pair[0], p.pair[1]);
        pIds.add(p.pair[0].id);
        pIds.add(p.pair[1].id);
      }
      const leftover = inSuit.filter((c) => !pIds.has(c.id));
      const fillNeed = reqCount - picked.length;
      if (fillNeed === 0) {
        candidates.push(picked);
      } else {
        candidates.push([...picked, ...pickFillCards(leftover, fillNeed, "low", trumpSuit, trumpRank)]);
        candidates.push([...picked, ...pickFillCards(leftover, fillNeed, "dumpPoints", trumpSuit, trumpRank)]);
      }
    }
  }
  return candidates;
}

export function chooseAiPlay(seat, hand, trickPlays, trumpSuit, trumpRank, playerCount = 4) {
  if (trickPlays.length === 0) {
    const suits = ["S", "H", "C", "D", "T"];
    for (const s of suits) {
      const cards = hand.filter((c) => effectiveSuit(c, trumpSuit, trumpRank) === s);
      if (cards.length < 4) continue;
      for (let k = Math.min(4, Math.floor(cards.length / 2)); k >= 2; k--) {
        const trs = findTractorsOfLength(cards, k, trumpSuit, trumpRank);
        if (trs.length > 0) return trs[trs.length - 1];
      }
    }
    for (const s of ["S", "H", "C", "D"]) {
      const cards = hand.filter((c) => effectiveSuit(c, trumpSuit, trumpRank) === s);
      const pairs = extractPairs(cards, trumpSuit, trumpRank);
      if (pairs.length > 0) return [...pairs[pairs.length - 1].pair];
    }
    const nonTrumpAces = hand.filter(
      (c) => effectiveSuit(c, trumpSuit, trumpRank) !== "T" && c.rank === 14
    );
    if (nonTrumpAces.length > 0) return [nonTrumpAces[0]];

    const nonTrumps = hand.filter((c) => effectiveSuit(c, trumpSuit, trumpRank) !== "T");
    if (nonTrumps.length > 0) {
      nonTrumps.sort(
        (a, b) =>
          cardPoints(a) * 20 +
          cardOrder(a, trumpSuit, trumpRank) -
          (cardPoints(b) * 20 + cardOrder(b, trumpSuit, trumpRank))
      );
      return [nonTrumps[0]];
    }
    const tPairs = extractPairs(hand, trumpSuit, trumpRank);
    if (tPairs.length > 0) return [...tPairs[0].pair];
    const sorted = [...hand].sort(
      (a, b) => cardOrder(a, trumpSuit, trumpRank) - cardOrder(b, trumpSuit, trumpRank)
    );
    return [sorted[0]];
  }

  const leadPattern = analyzePlay(trickPlays[0].cards, trumpSuit, trumpRank);
  const rawCandidates = generateAiFollowCandidates(hand, leadPattern, trumpSuit, trumpRank);
  const legal = rawCandidates.filter(
    (c) => validatePlay(c, hand, leadPattern, trumpSuit, trumpRank).valid
  );

  if (legal.length === 0) {
    throw new Error(`AI found no legal follow play for seat ${seat}`);
  }

  const currentRes = resolveTrickWinner(trickPlays, trumpSuit, trumpRank);
  const partnerWinning = seatTeam(currentRes.winner) === seatTeam(seat);
  const pointsInTrick = trickPlays.reduce((acc, p) => acc + sumPoints(p.cards), 0);
  const isLastSeat = trickPlays.length === playerCount - 1;

  const beatsCurrent = (cards) => {
    const res = resolveTrickWinner([...trickPlays, { seat, cards }], trumpSuit, trumpRank);
    return res.winner === seat;
  };

  const playCost = (cards) =>
    cards.reduce((acc, c) => {
      const isT = effectiveSuit(c, trumpSuit, trumpRank) === "T";
      return acc + (isT ? 40 : 0) + cardOrder(c, trumpSuit, trumpRank) * 2;
    }, 0);

  if (
    partnerWinning &&
    (isLastSeat ||
      currentRes.winningPattern.suit === "T" ||
      currentRes.winningPattern.topOrder >= 10)
  ) {
    legal.sort((a, b) => {
      const scoreA = sumPoints(a) * 15 - playCost(a) * 0.5;
      const scoreB = sumPoints(b) * 15 - playCost(b) * 0.5;
      return scoreB - scoreA;
    });
    return legal[0];
  }

  const winners = legal.filter(beatsCurrent);
  const shouldTryWin =
    !partnerWinning &&
    (pointsInTrick > 0 ||
      isLastSeat ||
      hand.length <= 4 ||
      winners.some((w) => effectiveSuit(w[0], trumpSuit, trumpRank) !== "T"));

  if (winners.length > 0 && shouldTryWin) {
    winners.sort((a, b) => {
      const costA = playCost(a) - (isLastSeat ? sumPoints(a) * 4 : 0);
      const costB = playCost(b) - (isLastSeat ? sumPoints(b) * 4 : 0);
      return costA - costB;
    });
    const bestWin = winners[0];
    const isTrumpRuff =
      leadPattern.suit !== "T" && effectiveSuit(bestWin[0], trumpSuit, trumpRank) === "T";
    if (!isTrumpRuff || pointsInTrick >= 5 || hand.length <= 4) {
      return bestWin;
    }
  }

  legal.sort((a, b) => {
    const penA = sumPoints(a) * 25 + playCost(a);
    const penB = sumPoints(b) * 25 + playCost(b);
    return penA - penB;
  });
  return legal[0];
}
