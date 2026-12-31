import assert from "node:assert/strict";
import {
  VALID_PLAYER_COUNTS,
  getGameConfig,
  createDeck,
  shuffleDeck,
  sumPoints,
  effectiveSuit,
  cardOrder,
  extractPairs,
  analyzePlay,
  validatePlay,
  resolveTrickWinner,
  scoreHand,
  chooseAiBury,
  chooseAiPlay,
} from "../engine.js";

let passed = 0;
function check(cond, msg) {
  assert.ok(cond, msg);
  passed++;
}

const mk = (id, suit, rank, deck = 0) => ({ id, deck, suit, rank });

// 1. Multi-deck configs (4..12 players, 2..6 decks)
for (const pc of VALID_PLAYER_COUNTS) {
  const cfg = getGameConfig(pc);
  const deck = createDeck(cfg.decks);
  check(deck.length === cfg.totalCards, `${pc}p deck length = ${cfg.totalCards}`);
  check(sumPoints(deck) === cfg.totalPoints, `${pc}p deck points = ${cfg.totalPoints}`);
  check(cfg.handSize * pc + cfg.kittySize === cfg.totalCards, `${pc}p hand+kitty = totalCards`);
}

// 2. Multi-copy pair extraction (3-6 decks)
const fourAces = [mk(1,"S",14,0), mk(2,"S",14,1), mk(3,"S",14,2), mk(4,"S",14,3)];
check(extractPairs(fourAces, "H", 2).length === 2, "4 identical Aces = 2 disjoint pairs");

const fiveAces = [...fourAces, mk(5,"S",14,4)];
check(extractPairs(fiveAces, "H", 2).length === 2, "5 identical Aces = 2 disjoint pairs");

const sixAces = [...fiveAces, mk(6,"S",14,5)];
check(extractPairs(sixAces, "H", 2).length === 3, "6 identical Aces = 3 disjoint pairs");

// 4 identical cards is NOT a tractor (must be consecutive ranks!)
check(analyzePlay(fourAces, "H", 2) === null, "4 identical Aces is not a tractor");

// 3. Following a 3-pair tractor when holding 4 Aces + 2 Kings (3 disjoint pairs + 2-tractor K-K-A-A)
const lead3T = analyzePlay([
  mk(10,"S",6,0), mk(11,"S",6,1),
  mk(12,"S",7,0), mk(13,"S",7,1),
  mk(14,"S",8,0), mk(15,"S",8,1),
], "H", 2);
check(lead3T && lead3T.type === "tractor" && lead3T.pairCount === 3, "3-pair tractor recognized");

const handMultiCopy = [
  mk(20,"S",13,0), mk(21,"S",13,1),
  mk(22,"S",14,0), mk(23,"S",14,1), mk(24,"S",14,2), mk(25,"S",14,3),
  mk(26,"S",3,0), mk(27,"S",4,0),
];
// Playing K-K-A-A + 3 + 4 only has 2 pairs when 3 pairs are available -> invalid!
check(
  !validatePlay(
    [handMultiCopy[0], handMultiCopy[1], handMultiCopy[2], handMultiCopy[3], handMultiCopy[6], handMultiCopy[7]],
    handMultiCopy,
    lead3T,
    "H",
    2
  ).valid,
  "Must play 3rd pair (2nd pair of Aces) against 3-tractor"
);
// Playing K-K + A-A + A-A (3 pairs including 2-tractor K-K-A-A) -> valid!
check(
  validatePlay(
    [handMultiCopy[0], handMultiCopy[1], handMultiCopy[2], handMultiCopy[3], handMultiCopy[4], handMultiCopy[5]],
    handMultiCopy,
    lead3T,
    "H",
    2
  ).valid,
  "Playing K-K + A-A + A-A against 3-tractor is valid"
);

// 4. Trump ordering & tractor gap bridging
check(
  cardOrder(mk(1,"J",16), "S", 5) > cardOrder(mk(2,"J",15), "S", 5) &&
  cardOrder(mk(2,"J",15), "S", 5) > cardOrder(mk(3,"S",5), "S", 5) &&
  cardOrder(mk(3,"S",5), "S", 5) > cardOrder(mk(4,"H",5), "S", 5) &&
  cardOrder(mk(4,"H",5), "S", 5) > cardOrder(mk(5,"S",14), "S", 5),
  "Full trump hierarchy holds"
);

const gapT = analyzePlay([mk(1,"D",4,0), mk(2,"D",4,1), mk(3,"D",6,0), mk(4,"D",6,1)], "S", 5);
check(gapT && gapT.type === "tractor" && gapT.pairCount === 2, "4D-6D tractor bridges trumpRank=5");

// 5. Scoring for 12 players (6 decks, 600 pts, 240 threshold, 120 step)
const kitty12 = Array.from({ length: 12 }, (_, i) => mk(i, "H", i < 4 ? 10 : 3)); // 40 pts in kitty
const sc12 = scoreHand(200, 1, 2, kitty12, 0, 0, [2, 2], 12);
// 40 * (2*2) = 160 bonus -> 200 + 160 = 360 pts >= 240 -> Attackers take over + (360-240)/120 = +1 level!
check(sc12.kittyBonus === 160 && sc12.finalAttackerPoints === 360 && !sc12.declarerDefended && sc12.levelDelta === 1, "12p scoring & kitty bonus");

// 6. Full simulated games for EVERY player count (4, 6, 8, 10, 12) including 5 full 12-player games!
const trumpSuits = ["S", "H", "C", "D", "NT"];
let totalSimulatedHands = 0;
let totalSimulatedTricks = 0;

for (const pc of VALID_PLAYER_COUNTS) {
  const runs = pc === 12 ? 5 : 3;
  const cfg = getGameConfig(pc);
  for (let r = 0; r < runs; r++) {
    const deck = shuffleDeck(createDeck(cfg.decks));
    const hands = [];
    for (let s = 0; s < pc; s++) {
      hands.push(deck.slice(s * cfg.handSize, (s + 1) * cfg.handSize));
    }
    let kitty = deck.slice(pc * cfg.handSize);
    check(kitty.length === cfg.kittySize, `${pc}p kitty length`);

    const trumpSuit = trumpSuits[(pc + r) % trumpSuits.length];
    const trumpRank = 2 + ((pc + r) % 13);
    const dealer = r % pc;

    hands[dealer] = [...hands[dealer], ...kitty];
    const buried = chooseAiBury(hands[dealer], cfg.kittySize, trumpSuit, trumpRank);
    check(buried.length === cfg.kittySize, `${pc}p AI buried exact kittySize`);
    const bIds = new Set(buried.map((c) => c.id));
    hands[dealer] = hands[dealer].filter((c) => !bIds.has(c.id));
    kitty = buried;

    let leader = dealer;
    let ptsPlayed = 0;
    while (hands[0].length > 0) {
      const trickPlays = [];
      for (let step = 0; step < pc; step++) {
        const seat = (leader + step) % pc;
        const leadPat = trickPlays.length === 0 ? null : analyzePlay(trickPlays[0].cards, trumpSuit, trumpRank);
        const play = chooseAiPlay(seat, hands[seat], trickPlays, trumpSuit, trumpRank, pc);
        const val = validatePlay(play, hands[seat], leadPat, trumpSuit, trumpRank);
        assert.ok(val.valid, `${pc}p run ${r} seat ${seat} illegal play: ${val.reason}`);
        const pIds = new Set(play.map((c) => c.id));
        hands[seat] = hands[seat].filter((c) => !pIds.has(c.id));
        trickPlays.push({ seat, cards: play });
        ptsPlayed += sumPoints(play);
      }
      const { winner } = resolveTrickWinner(trickPlays, trumpSuit, trumpRank);
      leader = winner;
      totalSimulatedTricks++;
    }
    check(ptsPlayed + sumPoints(kitty) === cfg.totalPoints, `${pc}p all ${cfg.totalPoints} pts accounted for`);
    totalSimulatedHands++;
  }
}

console.log(`ENGINE TESTS PASSED: ${passed} assertions, ${totalSimulatedHands} full hands (4p–12p), ${totalSimulatedTricks} tricks, 0 illegal plays!`);
