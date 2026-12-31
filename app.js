import {
  VALID_PLAYER_COUNTS,
  SUIT_SYMBOLS,
  getGameConfig,
  seatTeam,
  rankLabel,
  formatCardShort,
  formatTrumpLabel,
  cardPoints,
  sumPoints,
  createDeck,
  shuffleDeck,
  effectiveSuit,
  sortHand,
  analyzePlay,
  patternDescription,
  validatePlay,
  resolveTrickWinner,
  scoreHand,
  getLegalDeclarations,
  chooseAiDeclaration,
  chooseAiBury,
  chooseAiPlay,
} from "./engine.js";
import {
  AI_LEVELS,
  AI_LEVEL_LABELS,
  normalizeAiLevel,
  effectiveAiLevel,
  choosePlayByLevel,
  chooseBuryByLevel,
  chooseDeclarationByLevel,
} from "./ai.js";
import { SEAT_INTENTS, applySeatIntent, hostSeatIndex, canArrangeSeats, bumpSeatVersion } from "./seats.js";
import {
  detectTransportMode,
  createHostTransport,
  createGuestTransport,
} from "./transport.js";

// ==================== UTILITIES ====================
function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function generateRoomCode() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code = "";
  for (let i = 0; i < 6; i++) {
    code += chars[Math.floor(Math.random() * chars.length)];
  }
  return code;
}

function getShareUrl(roomCode) {
  const url = new URL(window.location.href);
  url.searchParams.set("room", roomCode);
  return url.toString();
}

// ==================== CLIENT STATE ====================
const appEl = document.getElementById("app");
const urlParams = new URLSearchParams(window.location.search);

let transportMode = "peerjs"; // "ws" or "peerjs"
let role = null; // "host" | "guest" | null
let transport = null;

// UI local state
let ui = {
  screen: "home", // "home" | "room"
  playerName: localStorage.getItem("tractor_player_name") || "",
  selectedPlayerCount: 4,
  joinCode: (urlParams.get("room") || "").toUpperCase(),
  connectingMsg: "",
  homeError: "",
  hostDisconnected: false,
  copiedLink: false,
  showRules: false,
  showHistory: false,
  selectedCardIds: [],
  localError: "",
  viewState: null, // Public state + myHand + mySeat received from Host
  connectionNote: "",
  lastStateVersion: 0,
};

// ==================== HOST AUTHORITATIVE STATE ====================
let hostState = null;
let aiTimer = null;
let trickEndTimer = null;
let automationKey = "";
let actionDeadline = 0;
let actionKind = "";
let watchdogStarted = false;
const HUMAN_TURN_MS = 60000;
const DECLARE_CONFIRM_MS = 45000;
const AI_DELAY_MS = 480;
const TRICK_END_MS = 1250;


function clearHostTimers() {
  if (aiTimer) {
    clearTimeout(aiTimer);
    aiTimer = null;
  }
  if (trickEndTimer) {
    clearTimeout(trickEndTimer);
    trickEndTimer = null;
  }
}

function initHostRoom(roomCode, hostName, playerCount) {
  const seats = [];
  for (let i = 0; i < playerCount; i++) {
    if (i === 0) {
      seats.push({
        seat: 0,
        name: hostName,
        isHuman: true,
        connected: true,
        isHost: true,
        clientId: "HOST",
      });
    } else {
      seats.push({
        seat: i,
        name: `AI ${i + 1}`,
        isHuman: false,
        connected: false,
        isHost: false,
        clientId: null,
      });
    }
  }

  hostState = {
    roomCode,
    playerCount,
    phase: "lobby", // lobby | declare | bury | play | trickEnd | handEnd | matchEnd
    seats,
    handNumber: 1,
    levels: [2, 2],
    aiDifficulty: "normal",
    declarerTeam: 0,
    dealer: 0,
    isFirstHand: true,
    hands: Array.from({ length: playerCount }, () => []),
    kitty: [],
    declaration: null,
    declareLog: [],
    trumpSuit: null,
    turn: 0,
    trickPlays: [],
    trickWinner: null,
    trickHistory: [],
    attackerPoints: 0,
    handSummary: null,
    statusMessage: "Waiting for players to join...",
    toast: "",
    seatsLocked: false,
    seatVersion: 0,
    stateVersion: 0,
  };
}

function stampDeadline(state) {
  if (!state) return state;
  state._deadlineLocal = state.actionRemainingMs ? Date.now() + state.actionRemainingMs : 0;
  return state;
}

function applyIncomingState(state) {
  if (!state) return false;
  const version = state.stateVersion || 0;
  if (ui.lastStateVersion && version && version < ui.lastStateVersion) return false;
  ui.lastStateVersion = version || ui.lastStateVersion;
  ui.viewState = stampDeadline(state);
  const handIds = new Set((state.myHand || []).map((c) => c.id));
  ui.selectedCardIds = ui.selectedCardIds.filter((id) => handIds.has(id));
  return true;
}

function requestResync() {
  if (role === "host") {
    if (hostState) broadcastHostState();
    return;
  }
  if (role === "guest") transport?.sendToHost({ type: "resync" });
}

function buildViewStateForSeat(hs, seatIdx) {
  const cfg = getGameConfig(hs.playerCount);
  const trumpRank = hs.levels[hs.declarerTeam];
  return {
    roomCode: hs.roomCode,
    playerCount: hs.playerCount,
    config: cfg,
    phase: hs.phase,
    mySeat: seatIdx,
    isHost: !!hs.seats[seatIdx]?.isHost,
    seatsLocked: !!hs.seatsLocked,
    aiDifficulty: hs.aiDifficulty || "normal",
    seatVersion: hs.seatVersion || 0,
    stateVersion: hs.stateVersion || 0,
    actionRemainingMs: actionDeadline ? Math.max(0, actionDeadline - Date.now()) : 0,
    actionKind,
    myHand: hs.hands[seatIdx] || [],
    seats: hs.seats.map((s) => ({
      seat: s.seat,
      name: s.name,
      isHuman: s.isHuman,
      connected: s.connected,
      isHost: s.isHost,
      aiLevel: s.aiLevel || null,
      aiEffectiveLevel: s.isHuman ? (hs.aiDifficulty || "normal") : (s.aiLevel || hs.aiDifficulty || "normal"),
      cardCount: (hs.hands[s.seat] || []).length,
    })),
    handNumber: hs.handNumber,
    levels: [...hs.levels],
    declarerTeam: hs.declarerTeam,
    dealer: hs.dealer,
    trumpRank,
    trumpSuit: hs.trumpSuit,
    declaration: hs.declaration,
    declareLog: hs.declareLog.slice(-5),
    turn: hs.turn,
    trickPlays: hs.trickPlays,
    trickWinner: hs.trickWinner,
    trickHistory: hs.trickHistory,
    attackerPoints: hs.attackerPoints,
    handSummary: hs.handSummary,
    statusMessage: hs.statusMessage,
    toast: hs.toast,
  };
}

function broadcastHostState() {
  if (!hostState) return;
  hostState.stateVersion = (hostState.stateVersion || 0) + 1;
  armAutomation();
  // Update host UI directly
  ui.viewState = stampDeadline(buildViewStateForSeat(hostState, hostSeatIndex(hostState)));
  ui.lastStateVersion = hostState.stateVersion || 0;
  // Send tailored state (only their own hand!) to each connected human guest
  for (const s of hostState.seats) {
    if (s.isHuman && !s.isHost && s.connected && s.clientId) {
      transport?.sendToGuest(s.clientId, {
        type: "state",
        state: buildViewStateForSeat(hostState, s.seat),
      });
    }
  }
  render();
  scheduleHostAutomation();
}

function startHandOnHost(nextHandNum, nextLevels, nextDeclarerTeam, nextDealer, firstHandFlag) {
  clearHostTimers();
  const cfg = getGameConfig(hostState.playerCount);
  const rank = nextLevels[nextDeclarerTeam];
  const shuffled = shuffleDeck(createDeck(cfg.decks));
  const hands = [];
  for (let i = 0; i < hostState.playerCount; i++) {
    hands.push(shuffled.slice(i * cfg.handSize, (i + 1) * cfg.handSize));
  }
  const kitty = shuffled.slice(hostState.playerCount * cfg.handSize);

  // Let AI seats consider initial declaration
  let decl = null;
  const log = [];
  for (const s of hostState.seats) {
    if (!s.isHuman || !s.connected) {
      const choice = chooseDeclarationByLevel(effectiveAiLevel(s, hostState.aiDifficulty), hands[s.seat], s.seat, rank, decl, { hands });
      if (choice) {
        decl = choice;
        log.push(`${s.name} declared ${choice.label}`);
      }
    }
  }

  hostState.handNumber = nextHandNum;
  hostState.levels = [...nextLevels];
  hostState.declarerTeam = nextDeclarerTeam;
  hostState.dealer = nextDealer;
  hostState.isFirstHand = firstHandFlag;
  hostState.hands = hands;
  hostState.kitty = kitty;
  hostState.declaration = decl;
  hostState.declareLog = log;
  hostState.trumpSuit = decl ? decl.suit : null;
  hostState.phase = "declare";
  hostState.turn = nextDealer;
  hostState.trickPlays = [];
  hostState.trickWinner = null;
  hostState.trickHistory = [];
  hostState.attackerPoints = 0;
  hostState.handSummary = null;
  hostState.statusMessage = decl
    ? `${hostState.seats[decl.seat].name} declared ${decl.label}. Humans may overcall, or host can confirm trump.`
    : `No declaration yet for rank ${rankLabel(rank)}. Declare a trump suit or host can pass to flip kitty.`;

  ui.selectedCardIds = [];
  ui.localError = "";
  broadcastHostState();
}

function hostConfirmTrump() {
  if (!hostState || hostState.phase !== "declare") return;
  const cfg = getGameConfig(hostState.playerCount);
  const rank = hostState.levels[hostState.declarerTeam];
  let resolvedSuit;
  let resolvedDealer = hostState.dealer;
  let resolvedDeclarerTeam = hostState.declarerTeam;
  let note = "";

  if (hostState.declaration) {
    resolvedSuit = hostState.declaration.suit;
    if (hostState.isFirstHand) {
      resolvedDealer = hostState.declaration.seat;
      resolvedDeclarerTeam = seatTeam(hostState.declaration.seat);
    }
    note = `Trump is ${formatTrumpLabel(resolvedSuit, rank)} (by ${hostState.seats[hostState.declaration.seat].name}).`;
  } else {
    const flip = hostState.kitty.find((c) => c.suit !== "J");
    resolvedSuit = flip ? flip.suit : "NT";
    if (hostState.isFirstHand) {
      resolvedDealer = hostSeatIndex(hostState);
      resolvedDeclarerTeam = seatTeam(resolvedDealer);
    }
    note = `No one declared — flipped ${flip ? formatCardShort(flip) : "Joker"} from kitty! Trump is ${formatTrumpLabel(resolvedSuit, rank)}.`;
  }

  hostState.trumpSuit = resolvedSuit;
  hostState.dealer = resolvedDealer;
  hostState.declarerTeam = resolvedDeclarerTeam;
  hostState.hands[resolvedDealer] = [...hostState.hands[resolvedDealer], ...hostState.kitty];
  hostState.kitty = [];

  const dealerSeat = hostState.seats[resolvedDealer];
  if (dealerSeat.isHuman && dealerSeat.connected) {
    hostState.phase = "bury";
    hostState.statusMessage = `${note} ${dealerSeat.name} is selecting ${cfg.kittySize} cards to bury.`;
  } else {
    const buried = chooseBuryByLevel(effectiveAiLevel(dealerSeat, hostState.aiDifficulty), hostState.hands[resolvedDealer], cfg.kittySize, resolvedSuit, rank);
    const bIds = new Set(buried.map((c) => c.id));
    hostState.hands[resolvedDealer] = hostState.hands[resolvedDealer].filter((c) => !bIds.has(c.id));
    hostState.kitty = buried;
    hostState.turn = resolvedDealer;
    hostState.phase = "play";
    hostState.statusMessage = `${note} ${dealerSeat.name} buried ${cfg.kittySize} cards and leads Trick 1.`;
  }
  broadcastHostState();
}

function hostExecutePlay(seat, cards) {
  const rank = hostState.levels[hostState.declarerTeam];
  const pIds = new Set(cards.map((c) => c.id));
  hostState.hands[seat] = hostState.hands[seat].filter((c) => !pIds.has(c.id));
  hostState.trickPlays = [...hostState.trickPlays, { seat, cards }];

  if (hostState.trickPlays.length < hostState.playerCount) {
    const nextSeat = (seat + 1) % hostState.playerCount;
    hostState.turn = nextSeat;
    const leadPat = analyzePlay(hostState.trickPlays[0].cards, hostState.trumpSuit, rank);
    hostState.statusMessage = `${hostState.seats[nextSeat].name}'s turn — follow ${patternDescription(leadPat)}.`;
  } else {
    const res = resolveTrickWinner(hostState.trickPlays, hostState.trumpSuit, rank);
    const pts = hostState.trickPlays.reduce((acc, p) => acc + sumPoints(p.cards), 0);
    const attackerWon = seatTeam(res.winner) !== hostState.declarerTeam;
    if (attackerWon) hostState.attackerPoints += pts;

    const leadPat = analyzePlay(hostState.trickPlays[0].cards, hostState.trumpSuit, rank);
    hostState.trickHistory = [
      {
        trickNumber: hostState.trickHistory.length + 1,
        leader: hostState.trickPlays[0].seat,
        plays: hostState.trickPlays,
        winner: res.winner,
        points: pts,
        leadDesc: patternDescription(leadPat),
      },
      ...hostState.trickHistory,
    ];
    hostState.trickWinner = res.winner;
    hostState.phase = "trickEnd";
    hostState.statusMessage = `${hostState.seats[res.winner].name} won the trick${pts > 0 ? ` (+${pts} pts${attackerWon ? " to Attackers" : ""})` : ""}.`;
  }
  broadcastHostState();
}

function hostAdvanceAfterTrick() {
  if (!hostState || hostState.phase !== "trickEnd") return;
  clearHostTimers();
  if ((hostState.hands[hostState.dealer] || hostState.hands[0] || []).length === 0) {
    const lastWinningCardsCount = hostState.trickPlays[0]?.cards.length ?? 1;
    const summary = scoreHand(
      hostState.attackerPoints,
      hostState.trickWinner,
      lastWinningCardsCount,
      hostState.kitty,
      hostState.declarerTeam,
      hostState.dealer,
      hostState.levels,
      hostState.playerCount
    );
    hostState.handSummary = summary;
    hostState.phase = summary.matchWinner !== null ? "matchEnd" : "handEnd";
    hostState.statusMessage = summary.declarerDefended
      ? `Declarers defended (${summary.finalAttackerPoints} pts)! +${summary.levelDelta} level${summary.levelDelta > 1 ? "s" : ""}.`
      : `Attackers took over with ${summary.finalAttackerPoints} pts!`;
    broadcastHostState();
    return;
  }

  const nextLeader = hostState.trickWinner;
  hostState.trickPlays = [];
  hostState.trickWinner = null;
  hostState.turn = nextLeader;
  hostState.phase = "play";
  hostState.statusMessage = `${hostState.seats[nextLeader].name} leads the next trick.`;
  broadcastHostState();
}

function automationSignature() {
  if (!hostState) return "";
  return [
    hostState.phase,
    hostState.turn,
    hostState.dealer,
    hostState.trickPlays.length,
    hostState.trickHistory.length,
    hostState.handNumber,
    hostState.seats.map((s) => (s.isHuman && s.connected ? "1" : "0")).join(""),
  ].join(":");
}

function armAutomation() {
  if (!hostState) return;
  const key = automationSignature();
  if (key === automationKey && actionDeadline) return;
  automationKey = key;
  const now = Date.now();
  const hidden = typeof document !== "undefined" && document.hidden;
  actionKind = "";
  actionDeadline = 0;

  if (hostState.phase === "trickEnd") {
    actionKind = "trick";
    actionDeadline = now + (hidden ? 200 : TRICK_END_MS);
    return;
  }
  if (hostState.phase === "declare") {
    actionKind = "declare";
    actionDeadline = now + DECLARE_CONFIRM_MS;
    return;
  }
  if (hostState.phase === "bury") {
    const dealerSeat = hostState.seats[hostState.dealer];
    const ai = !dealerSeat.isHuman || !dealerSeat.connected;
    actionKind = ai ? "ai" : "human";
    actionDeadline = now + (ai ? (hidden ? 0 : 450) : HUMAN_TURN_MS);
    return;
  }
  if (hostState.phase === "play") {
    const seatObj = hostState.seats[hostState.turn];
    const ai = !seatObj || !seatObj.isHuman || !seatObj.connected;
    actionKind = ai ? "ai" : "human";
    actionDeadline = now + (ai ? (hidden ? 0 : AI_DELAY_MS) : HUMAN_TURN_MS);
  }
}

function scheduleHostAutomation() {
  armAutomation();
  startWatchdog();
}

function aiBuryDealer() {
  const cfg = getGameConfig(hostState.playerCount);
  const rank = hostState.levels[hostState.declarerTeam];
  const dealerSeat = hostState.seats[hostState.dealer];
  const buried = chooseBuryByLevel(effectiveAiLevel(dealerSeat, hostState.aiDifficulty), hostState.hands[hostState.dealer], cfg.kittySize, hostState.trumpSuit, rank);
  const bIds = new Set(buried.map((c) => c.id));
  hostState.hands[hostState.dealer] = hostState.hands[hostState.dealer].filter((c) => !bIds.has(c.id));
  hostState.kitty = buried;
  hostState.turn = hostState.dealer;
  hostState.phase = "play";
  hostState.statusMessage = dealerSeat.name + " buried " + cfg.kittySize + " cards and leads Trick 1.";
  broadcastHostState();
}

let aiThinkPending = false;
let aiWorker = null;
let aiWorkerSeq = 0;

function aiContextForHost() {
  return {
    hands: hostState.hands,
    kitty: hostState.kitty,
    declarerTeam: hostState.declarerTeam,
    dealer: hostState.dealer,
    attackerPoints: hostState.attackerPoints,
    trickHistory: hostState.trickHistory,
    levels: hostState.levels,
    playerCount: hostState.playerCount,
    timeBudgetMs: 280,
  };
}

function fallbackAiCards(rank) {
  const leadPat = hostState.trickPlays.length
    ? analyzePlay(hostState.trickPlays[0].cards, hostState.trumpSuit, rank)
    : null;
  const need = !leadPat ? 1 : leadPat.type === "single" ? 1 : leadPat.pairCount * 2;
  return hostState.hands[hostState.turn].slice(0, need);
}

function computeAiCardsSync(level, seat, rank) {
  try {
    return choosePlayByLevel(
      level,
      seat,
      hostState.hands[seat],
      hostState.trickPlays,
      hostState.trumpSuit,
      rank,
      hostState.playerCount,
      aiContextForHost()
    );
  } catch (err) {
    return fallbackAiCards(rank);
  }
}

function runImpossibleInWorker(payload) {
  return new Promise((resolve, reject) => {
    try {
      if (!aiWorker) aiWorker = new Worker("./ai-worker.js", { type: "module" });
    } catch (err) {
      reject(err);
      return;
    }
    const id = ++aiWorkerSeq;
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error("AI worker timed out"));
    }, 1500);
    const onMsg = (ev) => {
      if (!ev.data || ev.data.id !== id) return;
      cleanup();
      if (ev.data.error) reject(new Error(ev.data.error));
      else resolve(ev.data.cards);
    };
    const cleanup = () => {
      clearTimeout(timer);
      aiWorker.removeEventListener("message", onMsg);
    };
    aiWorker.addEventListener("message", onMsg);
    aiWorker.postMessage({ id, ...payload });
  });
}

function aiPlayTurn() {
  if (!hostState || hostState.phase !== "play") return;
  if (aiThinkPending) return;
  const rank = hostState.levels[hostState.declarerTeam];
  const seat = hostState.turn;
  const level = effectiveAiLevel(hostState.seats[seat], hostState.aiDifficulty);
  if (level !== "impossible" || typeof Worker === "undefined") {
    hostExecutePlay(seat, computeAiCardsSync(level, seat, rank));
    return;
  }
  aiThinkPending = true;
  const token = hostState.stateVersion;
  const payload = {
    seat,
    hand: hostState.hands[seat],
    trickPlays: hostState.trickPlays,
    trumpSuit: hostState.trumpSuit,
    trumpRank: rank,
    playerCount: hostState.playerCount,
    ctx: aiContextForHost(),
  };
  runImpossibleInWorker(payload).then((cards) => {
    aiThinkPending = false;
    if (!hostState || hostState.phase !== "play" || hostState.turn !== seat) return;
    if (!cards || !cards.length) cards = computeAiCardsSync("normal", seat, rank);
    hostExecutePlay(seat, cards);
  }).catch(() => {
    aiThinkPending = false;
    if (!hostState || hostState.phase !== "play" || hostState.turn !== seat) return;
    hostExecutePlay(seat, computeAiCardsSync("impossible", seat, rank));
  });
}

function tickAutomation() {
  if (!hostState || !actionDeadline) {
    updateCountdown();
    return;
  }
  if (Date.now() < actionDeadline) {
    updateCountdown();
    return;
  }
  const kind = actionKind;
  actionDeadline = 0;
  automationKey = "";
  if (hostState.phase === "trickEnd" && kind === "trick") {
    hostAdvanceAfterTrick();
    return;
  }
  if (hostState.phase === "declare" && kind === "declare") {
    hostState.toast = "Trump was confirmed automatically after waiting.";
    hostConfirmTrump();
    return;
  }
  if (hostState.phase === "bury" && (kind === "ai" || kind === "human")) {
    if (kind === "human") hostState.toast = hostState.seats[hostState.dealer].name + " took too long to bury - AI buried the kitty.";
    aiBuryDealer();
    return;
  }
  if (hostState.phase === "play" && (kind === "ai" || kind === "human")) {
    if (kind === "human") {
      const seatObj = hostState.seats[hostState.turn];
      hostState.toast = seatObj.name + " took too long - AI played this turn.";
    }
    aiPlayTurn();
  }
}

function updateCountdown() {
  const el = document.getElementById("turn-countdown");
  if (!el) return;
  const st = ui.viewState;
  if (!st || !st._deadlineLocal || st.actionKind === "ai" || st.actionKind === "trick") {
    el.textContent = "";
    return;
  }
  const left = Math.max(0, Math.ceil((st._deadlineLocal - Date.now()) / 1000));
  if (st.actionKind === "human") el.textContent = "Auto-play in " + left + "s";
  else if (st.actionKind === "declare") el.textContent = "Trump confirms in " + left + "s";
  else el.textContent = "";
}

function startWatchdog() {
  if (watchdogStarted) return;
  if (typeof setInterval !== "function" || typeof document === "undefined") return;
  watchdogStarted = true;
  try {
    const blob = new Blob(["setInterval(() => postMessage(1), 400);"], { type: "text/javascript" });
    const worker = new Worker(URL.createObjectURL(blob));
    worker.onmessage = () => tickAutomation();
  } catch (e) {
    setInterval(() => tickAutomation(), 400);
  }
  setInterval(() => tickAutomation(), 1000);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden && hostState && actionKind === "ai") actionDeadline = Date.now();
    tickAutomation();
  });
}

function sendErrorToSeat(seatIdx, message) {
  if (hostState.seats[seatIdx]?.isHost) {
    ui.localError = message;
    render();
  } else {
    const s = hostState.seats[seatIdx];
    if (s && s.clientId) {
      transport?.sendToGuest(s.clientId, { type: "error", message });
    }
  }
}

function handleSeatIntent(seatIdx, intent) {
  if (!hostState || !intent || !hostState.seats[seatIdx]) return;
  if (intent.type === "setAiDifficulty" || intent.type === "setSeatAiLevel") {
    if (!hostState.seats[seatIdx]?.isHost) {
      sendErrorToSeat(seatIdx, "Only the host can change AI difficulty.");
      return;
    }
    if (!canArrangeSeats(hostState.phase)) {
      sendErrorToSeat(seatIdx, "AI difficulty can be changed in the lobby or between hands.");
      return;
    }
    if (intent.type === "setAiDifficulty") {
      if (!AI_LEVELS.includes(intent.level)) {
        sendErrorToSeat(seatIdx, "Unknown AI difficulty.");
        return;
      }
      hostState.aiDifficulty = intent.level;
      hostState.toast = "Default AI difficulty: " + AI_LEVEL_LABELS[intent.level] + ".";
    } else {
      const target = hostState.seats[intent.seat];
      if (!target) {
        sendErrorToSeat(seatIdx, "Invalid seat.");
        return;
      }
      if (intent.level && !AI_LEVELS.includes(intent.level)) {
        sendErrorToSeat(seatIdx, "Unknown AI difficulty.");
        return;
      }
      target.aiLevel = intent.level || null;
      hostState.toast = target.name + " AI level: " + (target.aiLevel ? AI_LEVEL_LABELS[target.aiLevel] : "room default") + ".";
    }
    broadcastHostState();
    return;
  }
  if (intent.type === "resync") {
    broadcastHostState();
    return;
  }
  if (SEAT_INTENTS.has(intent.type)) {
    const result = applySeatIntent(hostState, seatIdx, intent);
    if (!result.ok) {
      sendErrorToSeat(seatIdx, result.error);
      return;
    }
    ui.selectedSeat = null;
    broadcastHostState();
    return;
  }
  const rank = hostState.levels[hostState.declarerTeam];
  const cfg = getGameConfig(hostState.playerCount);

  if (intent.type === "declare" && hostState.phase === "declare") {
    const opts = getLegalDeclarations(
      hostState.hands[seatIdx],
      seatIdx,
      rank,
      hostState.declaration
    );
    const match = opts.find(
      (o) => o.suit === intent.suit && o.strength === intent.strength
    );
    if (!match) {
      sendErrorToSeat(seatIdx, "That declaration is no longer legal.");
      return;
    }
    hostState.declaration = match;
    hostState.trumpSuit = match.suit;
    hostState.declareLog.push(`${hostState.seats[seatIdx].name} declared ${match.label}`);
    // Let AI seats check for stronger overcall
    for (const s of hostState.seats) {
      if (!s.isHuman || !s.connected) {
        const aiOver = chooseDeclarationByLevel(effectiveAiLevel(s, hostState.aiDifficulty), hostState.hands[s.seat], s.seat, rank, hostState.declaration, { hands: hostState.hands });
        if (aiOver && aiOver.strength > hostState.declaration.strength) {
          hostState.declaration = aiOver;
          hostState.trumpSuit = aiOver.suit;
          hostState.declareLog.push(`${s.name} overcalled with ${aiOver.label}`);
        }
      }
    }
    hostState.statusMessage = `${hostState.seats[hostState.declaration.seat].name} holds trump (${hostState.declaration.label}).`;
    broadcastHostState();
    return;
  }

  if (intent.type === "confirmTrump" && hostState.seats[seatIdx]?.isHost && hostState.phase === "declare") {
    hostConfirmTrump();
    return;
  }

  if (intent.type === "bury" && hostState.phase === "bury" && seatIdx === hostState.dealer) {
    const ids = new Set(intent.cardIds || []);
    const selected = hostState.hands[seatIdx].filter((c) => ids.has(c.id));
    if (selected.length !== cfg.kittySize) {
      sendErrorToSeat(seatIdx, `Select exactly ${cfg.kittySize} cards to bury.`);
      return;
    }
    hostState.hands[seatIdx] = hostState.hands[seatIdx].filter((c) => !ids.has(c.id));
    hostState.kitty = selected;
    hostState.turn = seatIdx;
    hostState.phase = "play";
    hostState.statusMessage = `${hostState.seats[seatIdx].name} buried ${cfg.kittySize} cards and leads Trick 1.`;
    if (hostState.seats[seatIdx]?.isHost) ui.selectedCardIds = [];
    broadcastHostState();
    return;
  }

  if (intent.type === "play" && hostState.phase === "play" && seatIdx === hostState.turn) {
    const ids = new Set(intent.cardIds || []);
    const selected = hostState.hands[seatIdx].filter((c) => ids.has(c.id));
    const leadPat =
      hostState.trickPlays.length === 0
        ? null
        : analyzePlay(hostState.trickPlays[0].cards, hostState.trumpSuit, rank);
    const val = validatePlay(selected, hostState.hands[seatIdx], leadPat, hostState.trumpSuit, rank);
    if (!val.valid) {
      sendErrorToSeat(seatIdx, val.reason || "Illegal play.");
      return;
    }
    if (hostState.seats[seatIdx]?.isHost) {
      ui.selectedCardIds = [];
      ui.localError = "";
    }
    hostExecutePlay(seatIdx, selected);
    return;
  }

  if (intent.type === "nextTrick" && hostState.phase === "trickEnd") {
    hostAdvanceAfterTrick();
    return;
  }

  if (intent.type === "startGame" && hostState.seats[seatIdx]?.isHost && hostState.phase === "lobby") {
    startHandOnHost(1, [2, 2], seatTeam(hostSeatIndex(hostState)), hostSeatIndex(hostState), true);
    return;
  }

  if (intent.type === "nextHand" && hostState.seats[seatIdx]?.isHost && hostState.phase === "handEnd" && hostState.handSummary) {
    const s = hostState.handSummary;
    startHandOnHost(hostState.handNumber + 1, s.newLevels, s.newDeclarerTeam, s.newDealer, false);
    return;
  }

  if (intent.type === "newMatch" && hostState.seats[seatIdx]?.isHost) {
    startHandOnHost(1, [2, 2], seatTeam(hostSeatIndex(hostState)), hostSeatIndex(hostState), true);
  }
}

function handleGuestJoinOnHost(clientId, nameRaw) {
  if (!hostState) return;
  const cleanName = String(nameRaw || "Player").trim().slice(0, 20) || "Player";
  const lower = cleanName.toLowerCase();

  // 1. Check if rejoining an existing human seat with the same name!
  const existing = hostState.seats.find(
    (s) => s.isHuman && !s.isHost && s.name.toLowerCase() === lower
  );
  if (existing) {
    existing.connected = true;
    existing.clientId = clientId;
    bumpSeatVersion(hostState);
    hostState.toast = `${existing.name} rejoined seat ${existing.seat + 1}!`;
    broadcastHostState();
    return;
  }

  // 2. Otherwise, assign first empty (non-human) seat
  const openSeat = hostState.seats.find((s) => !s.isHuman);
  if (!openSeat) {
    transport?.sendToGuest(clientId, {
      type: "error",
      message: "Room is full. (If you were disconnected, rejoin with your exact previous name.)",
    });
    return;
  }

  openSeat.isHuman = true;
  openSeat.connected = true;
  openSeat.name = cleanName;
  openSeat.clientId = clientId;
  bumpSeatVersion(hostState);
  hostState.toast = `${cleanName} joined seat ${openSeat.seat + 1}!`;
  broadcastHostState();
}

function handleGuestDisconnectOnHost(clientId) {
  if (!hostState) return;
  const seat = hostState.seats.find((s) => s.clientId === clientId);
  if (!seat) return;
  seat.connected = false;
  seat.clientId = null;
  bumpSeatVersion(hostState);
  if (hostState.phase === "lobby") {
    // In lobby, free the seat back to AI
    seat.isHuman = false;
    seat.name = `AI ${seat.seat + 1}`;
    hostState.toast = `Player left seat ${seat.seat + 1}.`;
  } else {
    hostState.toast = `${seat.name} disconnected — AI is playing their seat until they rejoin.`;
  }
  broadcastHostState();
}

// ==================== ROOM ACTIONS ====================
function sendIntent(intent) {
  ui.localError = "";
  if (role === "host") {
    handleSeatIntent(hostSeatIndex(hostState), intent);
  } else if (role === "guest") {
    transport?.sendToHost({ type: "intent", intent });
  }
}

function createRoom() {
  const name = ui.playerName.trim();
  if (!name) {
    ui.homeError = "Enter your name first.";
    render();
    return;
  }
  localStorage.setItem("tractor_player_name", name);
  const code = generateRoomCode();
  ui.homeError = "";
  ui.connectingMsg = `Creating room ${code}...`;
  ui.hostDisconnected = false;
  render();

  role = "host";
  initHostRoom(code, name, ui.selectedPlayerCount);

  transport = createHostTransport(transportMode, code, {
    onReady() {
      ui.connectingMsg = "";
      ui.screen = "room";
      ui.connectionNote = "";
      broadcastHostState();
    },
    onReconnecting() {
      ui.connectionNote = "Reconnecting to the server...";
      render();
    },
    onReconnected() {
      ui.connectionNote = "";
      broadcastHostState();
    },
    onGuestConnect() {
      // Wait for guest's "join" hello with their name
    },
    onGuestMessage(clientId, msg) {
      if (!msg || typeof msg !== "object") return;
      if (msg.type === "join") {
        handleGuestJoinOnHost(clientId, msg.name);
      } else if (msg.type === "intent") {
        const seat = hostState?.seats.find((s) => s.clientId === clientId);
        if (seat) handleSeatIntent(seat.seat, msg.intent);
      } else if (msg.type === "resync") {
        const seat = hostState?.seats.find((s) => s.clientId === clientId);
        if (seat) {
          transport?.sendToGuest(clientId, { type: "state", state: buildViewStateForSeat(hostState, seat.seat) });
        }
      }
    },
    onGuestDisconnect(clientId) {
      handleGuestDisconnectOnHost(clientId);
    },
    onError(errMsg) {
      ui.connectingMsg = "";
      ui.homeError = errMsg;
      if (ui.screen !== "room") {
        leaveRoom(false);
      } else {
        ui.localError = errMsg;
        render();
      }
    },
  });
}

function joinRoom() {
  const name = ui.playerName.trim();
  const code = ui.joinCode.trim().toUpperCase();
  if (!name) {
    ui.homeError = "Enter your name first.";
    render();
    return;
  }
  if (!code) {
    ui.homeError = "Enter a room code.";
    render();
    return;
  }
  localStorage.setItem("tractor_player_name", name);
  ui.homeError = "";
  ui.connectingMsg = `Joining room ${code}...`;
  ui.hostDisconnected = false;
  render();

  role = "guest";
  transport = createGuestTransport(transportMode, code, {
    onConnected(rejoined) {
      transport.sendToHost({ type: "join", name });
      if (rejoined) transport.sendToHost({ type: "resync" });
      ui.connectionNote = "";
      ui.hostDisconnected = false;
    },
    onReconnecting() {
      ui.connectionNote = "Connection lost. Reconnecting...";
      render();
    },
    onHostReconnecting() {
      ui.connectionNote = "Host connection dropped. Waiting for the host to reconnect...";
      render();
    },
    onHostReconnected() {
      ui.connectionNote = "";
      ui.hostDisconnected = false;
      transport.sendToHost({ type: "resync" });
      render();
    },
    onHostMessage(msg) {
      if (!msg || typeof msg !== "object") return;
      if (msg.type === "state") {
        ui.connectingMsg = "";
        ui.screen = "room";
        ui.connectionNote = "";
        if (!applyIncomingState(msg.state)) return;
        render();
      } else if (msg.type === "error") {
        if (ui.screen !== "room") {
          ui.connectingMsg = "";
          ui.homeError = msg.message;
          leaveRoom(false);
        } else {
          ui.localError = msg.message;
          render();
        }
      }
    },
    onHostDisconnect() {
      ui.hostDisconnected = true;
      ui.connectingMsg = "";
      render();
    },
    onError(errMsg) {
      ui.connectingMsg = "";
      ui.homeError = errMsg;
      if (ui.screen !== "room") {
        leaveRoom(false);
      } else {
        ui.localError = errMsg;
        render();
      }
    },
  });
}

function leaveRoom(clearErrors = true) {
  clearHostTimers();
  transport?.close();
  transport = null;
  role = null;
  hostState = null;
  ui.screen = "home";
  ui.viewState = null;
  ui.selectedCardIds = [];
  ui.connectionNote = "";
  ui.lastStateVersion = 0;
  ui.selectedSeat = null;
  ui.hostDisconnected = false;
  if (clearErrors) {
    ui.homeError = "";
    ui.localError = "";
  }
  render();
}

// ==================== CARD & UI RENDERERS ====================
function renderCardHtml(card, isTrump, { compact = false, selected = false, interactive = false } = {}) {
  const isRed = card.suit === "H" || card.suit === "D" || card.rank === 16;
  const isBlue = card.rank === 15;
  const inkCls = isRed ? "card-ink-red" : isBlue ? "card-ink-blue" : "card-ink-black";
  const suitSym = card.suit === "J" ? (card.rank === 16 ? "★" : "☆") : SUIT_SYMBOLS[card.suit];
  const rText = rankLabel(card.rank);
  const pts = cardPoints(card);
  const classes = [
    "card",
    inkCls,
    compact ? "compact" : "",
    isTrump ? "trump" : "",
    selected ? "selected" : "",
    interactive ? "interactive" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return `
    <div class="${classes}" ${interactive ? `data-card-id="${card.id}"` : ""}>
      <div class="card-top">
        <div class="card-rank-col">
          <span class="card-rank">${rText}</span>
          <span class="card-suit-sm">${suitSym}</span>
        </div>
        ${isTrump ? '<span class="card-trump-t">T</span>' : ""}
      </div>
      <div class="card-center">${suitSym}</div>
      <div class="card-bottom">
        ${pts > 0 ? `<span class="card-pts">+${pts}</span>` : "<span></span>"}
        <span style="font-size:${compact ? 9 : 10}px;font-weight:600;opacity:0.7">${rText}</span>
      </div>
    </div>
  `;
}


// ==================== SEAT ARRANGEMENT UI ====================

function aiLevelOptions(selected, includeDefault) {
  const opts = [];
  if (includeDefault) opts.push('<option value=""' + (!selected ? ' selected' : '') + '>Room default</option>');
  for (const lv of AI_LEVELS) {
    opts.push('<option value="' + lv + '"' + (selected === lv ? ' selected' : '') + '>' + AI_LEVEL_LABELS[lv] + '</option>');
  }
  return opts.join("");
}

function renderAiDifficultyControls(st) {
  const def = normalizeAiLevel(st.aiDifficulty, "normal");
  const rows = st.seats.filter((s) => !s.isHuman).map((s) => {
    const current = s.aiLevel || "";
    const control = st.isHost
      ? '<select data-ai-seat="' + s.seat + '" aria-label="AI level for seat ' + (s.seat + 1) + '">' + aiLevelOptions(current, true) + '</select>'
      : '<span class="mini-pill pill-ai">' + AI_LEVEL_LABELS[s.aiEffectiveLevel || def] + '</span>';
    return '<label class="ai-level-row"><span>Seat ' + (s.seat + 1) + ' · ' + escapeHtml(s.name) + '</span>' + control + '</label>';
  }).join("");
  const defaultControl = st.isHost
    ? '<select id="ai-default-level" aria-label="Default AI difficulty">' + aiLevelOptions(def, false) + '</select>'
    : '<strong>' + AI_LEVEL_LABELS[def] + '</strong>';
  return '<div class="ai-difficulty" id="ai-difficulty">' +
    '<div class="ai-level-row"><span><strong>Default AI difficulty</strong></span>' + defaultControl + '</div>' +
    (rows || '<div class="muted">No AI seats right now. A disconnected human is played by the default level.</div>') +
    '<div class="muted">Impossible (sees all cards) looks at every hand and the kitty.</div>' +
    '</div>';
}

function renderSeatEditor(st, lobby = false) {
  const version = st.seatVersion || 0;
  const selected = ui.selectedSeat != null && ui.selectedSeatVersion === version ? ui.selectedSeat : null;
  const between = st.phase !== "lobby";
  const levels = between && st.handSummary ? st.handSummary.newLevels : st.levels;
  const levelText = (n) => n > 14 ? "Win" : rankLabel(n);
  let instructions;
  if (st.isHost) {
    instructions = selected !== null
      ? "Selected " + escapeHtml(st.seats[selected].name) + " (seat " + (selected + 1) + "). Tap another seat to swap, or tap it again to cancel."
      : "Drag a player onto another seat, or tap a player and then another seat to swap them.";
  } else {
    instructions = st.seatsLocked
      ? "The host has locked the seats. Only the host can move players."
      : "Tap an available AI seat to move there.";
  }

  const cards = st.seats.map((s) => {
    const guestCanMove = !st.isHost && !st.seatsLocked && !s.isHuman;
    const enabled = (st.isHost || guestCanMove) && !ui.hostDisconnected;
    const status = s.isHuman
      ? (s.connected ? "Human" : "Disconnected · AI playing")
      : (lobby ? "Open seat · AI if unfilled" : "AI");
    const team = seatTeam(s.seat) === 0 ? "A" : "B";
    return '<button type="button" class="seat-choice seat-choice-' + team.toLowerCase() +
      (selected === s.seat ? ' seat-selected' : '') +
      (!s.isHuman ? ' seat-available' : '') +
      '" data-seat="' + s.seat + '" draggable="' + (st.isHost && !ui.hostDisconnected ? 'true' : 'false') +
      '" aria-pressed="' + (selected === s.seat) + '"' + (enabled ? '' : ' aria-disabled="true"') + '>' +
      '<span class="seat-choice-top"><span>Seat ' + (s.seat + 1) + '</span><span class="team-tag team-' + team.toLowerCase() + '">Team ' + team + '</span></span>' +
      '<strong class="seat-choice-name">' + escapeHtml(s.name) + (s.seat === st.mySeat ? ' (You)' : '') + '</strong>' +
      '<span class="muted">' + (s.isHost ? '★ Host · ' : '') + status + (guestCanMove ? ' · Tap to move here' : '') + '</span>' +
      '</button>';
  }).join("");

  return '<div class="panel seat-editor" id="seat-editor">' +
    '<div class="seat-editor-head"><div><strong>' + (lobby ? 'Arrange seats and teams' : 'Arrange seats for the next hand') + '</strong>' +
    '<div class="muted">' + instructions + '</div></div>' +
    (st.isHost ? '<div class="seat-editor-actions">' +
      '<button class="btn-quiet" id="btn-shuffle-seats">Shuffle seats</button>' +
      '<button class="btn-quiet" id="btn-lock-seats" aria-pressed="' + !!st.seatsLocked + '">' + (st.seatsLocked ? 'Unlock seats' : 'Lock seats') + '</button>' +
      '</div>' : '') +
    '</div>' +
    '<div class="seat-team-legend">' +
      '<span class="team-tag team-a">Team A · Odd seats (1, 3, 5…)' + (between ? ' · Next level ' + levelText(levels[0]) : '') + '</span>' +
      '<span class="team-tag team-b">Team B · Even seats (2, 4, 6…)' + (between ? ' · Next level ' + levelText(levels[1]) : '') + '</span>' +
    '</div>' +
    '<div class="seat-arrangement">' + cards + '</div>' +
    renderAiDifficultyControls(st) +
    (between ? '<div class="muted" style="margin-top:10px">Levels and the next dealer stay with their seats. Players who move to the other team take on that team’s level.</div>' : '') +
    (lobby && ui.localError ? '<div class="error-text" style="margin-top:8px">' + escapeHtml(ui.localError) + '</div>' : '') +
    '</div>';
}

let draggedSeat = null;

function bindSeatEditor(st) {
  if (!document.getElementById("seat-editor")) return;
  const version = st.seatVersion || 0;
  document.getElementById("ai-default-level")?.addEventListener("change", (e) => {
    sendIntent({ type: "setAiDifficulty", level: e.target.value });
  });
  document.querySelectorAll("[data-ai-seat]").forEach((el) => {
    el.addEventListener("change", () => {
      sendIntent({ type: "setSeatAiLevel", seat: Number(el.getAttribute("data-ai-seat")), level: el.value || null });
    });
  });
  document.getElementById("btn-shuffle-seats")?.addEventListener("click", () => {
    ui.selectedSeat = null;
    sendIntent({ type: "shuffleSeats", seatVersion: version });
  });
  document.getElementById("btn-lock-seats")?.addEventListener("click", () => {
    ui.selectedSeat = null;
    sendIntent({ type: "lockSeats", locked: !st.seatsLocked, seatVersion: version });
  });

  document.querySelectorAll("[data-seat]").forEach((el) => {
    const seat = Number(el.getAttribute("data-seat"));
    el.addEventListener("click", () => {
      if (ui.hostDisconnected) return;
      if (st.isHost) {
        const selected = ui.selectedSeat != null && ui.selectedSeatVersion === version ? ui.selectedSeat : null;
        ui.localError = "";
        if (selected === null) {
          ui.selectedSeat = seat;
          ui.selectedSeatVersion = version;
        } else if (selected === seat) {
          ui.selectedSeat = null;
        } else {
          ui.selectedSeat = null;
          sendIntent({ type: "swapSeats", from: selected, to: seat, seatVersion: version });
          return;
        }
        render();
      } else if (!st.seatsLocked && !st.seats[seat].isHuman) {
        sendIntent({ type: "requestSeat", to: seat, seatVersion: version });
      }
    });

    if (st.isHost) {
      el.addEventListener("dragstart", (e) => {
        draggedSeat = { from: seat, version };
        if (e.dataTransfer) {
          e.dataTransfer.effectAllowed = "move";
          e.dataTransfer.setData("text/plain", String(seat));
        }
      });
      el.addEventListener("dragover", (e) => {
        if (!draggedSeat) return;
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
        el.classList.add("seat-drag-over");
      });
      el.addEventListener("dragleave", () => el.classList.remove("seat-drag-over"));
      el.addEventListener("drop", (e) => {
        e.preventDefault();
        el.classList.remove("seat-drag-over");
        const d = draggedSeat;
        draggedSeat = null;
        ui.selectedSeat = null;
        if (d && d.from !== seat && !ui.hostDisconnected) {
          sendIntent({ type: "swapSeats", from: d.from, to: seat, seatVersion: d.version });
        }
      });
      el.addEventListener("dragend", () => {
        draggedSeat = null;
        document.querySelectorAll(".seat-drag-over").forEach((x) => x.classList.remove("seat-drag-over"));
      });
    }
  });
}

function renderRulesPanel() {
  return `
    <div class="panel">
      <div style="font-weight:700;margin-bottom:8px">How to Play Tractor (拖拉机 · Sheng Ji)</div>
      <div class="rules-grid">
        <div>
          <strong>Players & Decks:</strong> Supports 4, 6, 8, 10, or 12 players (two alternating teams,
          decks = players / 2):<br/>
          • 4p (2 decks): 25/hand, 8 kitty, 80 pts to take over<br/>
          • 6p (3 decks): 26/hand, 6 kitty, 120 pts to take over<br/>
          • 8p (4 decks): 26/hand, 8 kitty, 160 pts to take over<br/>
          • 10p (5 decks): 26/hand, 10 kitty, 200 pts to take over<br/>
          • 12p (6 decks): 26/hand, 12 kitty, 240 pts to take over
        </div>
        <div>
          <strong>Trump Hierarchy:</strong> Current declarer level is the trump rank. Highest to lowest:
          Big Joker &gt; Small Joker &gt; Trump-suit rank &gt; Off-suit rank cards (tie goes to first
          played) &gt; Trump suit A down to 3. Off-suit trump-rank cards count as trumps.
        </div>
        <div>
          <strong>Plays & Following:</strong> Lead a Single, identical Pair (2 identical cards), or
          Tractor (2+ consecutive pairs in the same suit; gaps left by the trump rank are bridged).
          Must follow suit and match pairs/tractors if held. When void, ruff with trumps of the exact
          same format. <em>Simplification:</em> Multi-unit Throws (甩牌) are omitted.
        </div>
        <div>
          <strong>Points & Levelling:</strong> 5 = 5 pts, 10 = 10 pts, K = 10 pts. Attackers collect
          points. If attackers win the final trick, buried kitty points are added × (2 × winning card
          count: Single ×2, Pair ×4, 2-Tractor ×8). Below threshold declarers advance (+3 at 0 pts, +2
          below half-threshold, +1 otherwise); at/above threshold attackers take over and advance +1
          level per 20% of deck points above threshold.
        </div>
        <div>
          <strong>AI difficulty:</strong> The host picks a default in the lobby or between hands, and can override each AI seat.
          Easy plays legal but weak cards, buries poorly, and rarely declares trump.
          Normal is the standard AI. Hard counts played cards, infers voids, leads more carefully, and manages points.
          Impossible (sees all cards) searches with knowledge of every hand and the kitty.
          If a human disconnects, the AI that takes over uses the room default.<br/>
          <strong>Seats & Teams:</strong> Team A always occupies odd-numbered seats (1, 3, 5…) and
          Team B even-numbered seats (2, 4, 6…). The host can rearrange or shuffle seats in the lobby
          or between hands. Guests may move to an open or AI seat unless the host locks seats.
          <strong>Levels belong to seat-teams:</strong> when players move between hands, each team
          keeps its level, and the next dealer remains the same seat. A player who changes teams
          plays at their new team's level. Disconnected players rejoin the seat they were moved to.
        </div>
      </div>
    </div>
  `;
}

function renderHome() {
  const cfg = getGameConfig(ui.selectedPlayerCount);
  const modeLabel =
    transportMode === "ws" ? "LAN / WebSocket Server" : "Online P2P (PeerJS)";

  appEl.innerHTML = `
    <div class="container">
      <div class="panel header-bar">
        <div class="title-row">
          <h1>Tractor Online (拖拉机 · Sheng Ji)</h1>
          <span class="mode-pill"><span class="mode-dot"></span>${modeLabel}</span>
        </div>
        <button class="btn-quiet" id="btn-toggle-rules">${ui.showRules ? "Hide Rules" : "Rules"}</button>
      </div>

      ${ui.showRules ? renderRulesPanel() : ""}

      <div class="panel">
        <label class="field-label" for="input-name">Your Name</label>
        <input type="text" id="input-name" placeholder="Enter your name (e.g. Hugo)" value="${escapeHtml(ui.playerName)}" maxlength="20" />
      </div>

      ${ui.homeError ? `<div class="banner-alert"><span>${escapeHtml(ui.homeError)}</span></div>` : ""}
      ${ui.connectingMsg ? `<div class="panel"><strong>${escapeHtml(ui.connectingMsg)}</strong></div>` : ""}

      <div class="lobby-grid">
        <div class="panel lobby-card">
          <h2>Create a Room</h2>
          <div>
            <label class="field-label" for="select-players">Player Count</label>
            <select id="select-players">
              ${VALID_PLAYER_COUNTS.map((n) => `<option value="${n}" ${n === ui.selectedPlayerCount ? "selected" : ""}>${n} Players (${n / 2} Decks)</option>`).join("")}
            </select>
            <div class="muted" style="margin-top:6px">
              ${cfg.decks} decks (${cfg.totalCards} cards) · ${cfg.handSize} cards/player · ${cfg.kittySize}-card kitty · ${cfg.takeOverThreshold}/${cfg.totalPoints} pts to take over
            </div>
          </div>
          <button class="btn-primary" id="btn-create" ${ui.connectingMsg ? "disabled" : ""}>Create Room</button>
        </div>

        <div class="panel lobby-card">
          <h2>Join a Room</h2>
          <div>
            <label class="field-label" for="input-code">Room Code</label>
            <input type="text" id="input-code" placeholder="e.g. ABCD23" value="${escapeHtml(ui.joinCode)}" maxlength="10" style="text-transform:uppercase;font-family:var(--font-mono)" />
            <div class="muted" style="margin-top:6px">
              Paste a 6-character code or open a friend's invite link. Rejoin a dropped seat using your same name.
            </div>
          </div>
          <button class="btn-primary" id="btn-join" ${ui.connectingMsg ? "disabled" : ""}>Join Room</button>
        </div>
      </div>
    </div>
  `;

  document.getElementById("btn-toggle-rules")?.addEventListener("click", () => {
    ui.showRules = !ui.showRules;
    render();
  });
  document.getElementById("input-name")?.addEventListener("input", (e) => {
    ui.playerName = e.target.value;
  });
  document.getElementById("select-players")?.addEventListener("change", (e) => {
    ui.selectedPlayerCount = Number(e.target.value);
    render();
  });
  document.getElementById("input-code")?.addEventListener("input", (e) => {
    ui.joinCode = e.target.value.toUpperCase();
  });
  document.getElementById("btn-create")?.addEventListener("click", createRoom);
  document.getElementById("btn-join")?.addEventListener("click", joinRoom);
}

function renderRoomLobby(st) {
  const shareUrl = getShareUrl(st.roomCode);
  const modeLabel =
    transportMode === "ws" ? "LAN / WebSocket Server" : "Online P2P (PeerJS)";

  appEl.innerHTML = `
    <div class="container">
      <div class="panel header-bar">
        <div class="title-row">
          <h1>Room <span class="mono">${escapeHtml(st.roomCode)}</span></h1>
          <span class="mode-pill"><span class="mode-dot"></span>${modeLabel}</span>
          <span class="muted">${st.playerCount} Players · ${st.config.decks} Decks</span>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <button class="btn-quiet" id="btn-copy-link">${ui.copiedLink ? "Copied Invite Link!" : "Copy Invite Link"}</button>
          <button class="btn-quiet" id="btn-toggle-rules">${ui.showRules ? "Hide Rules" : "Rules"}</button>
          <button class="btn-quiet" id="btn-resync">Resync</button>
          <button class="btn-danger" id="btn-leave">Leave</button>
        </div>
      </div>

      ${ui.connectionNote ? `<div class="panel" id="connection-note">${ui.connectionNote}</div>` : ""}
      ${ui.hostDisconnected ? `
        <div class="banner-alert">
          <span>Host disconnected — this room has ended.</span>
          <button class="btn-quiet" id="btn-back-home">Back to Lobby</button>
        </div>
      ` : ""}

      ${ui.showRules ? renderRulesPanel() : ""}

      <div class="panel">
        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:10px">
          <div>
            <strong>Seats (Alternating Teams)</strong>
            <div class="muted">Share link: <span class="mono">${escapeHtml(shareUrl)}</span></div>
          </div>
          ${st.isHost ? `<button class="btn-primary" id="btn-start-game">Start Game (Fill Empty with AI)</button>` : `<span class="muted">Waiting for host to start...</span>`}
        </div>
      </div>
      ${renderSeatEditor(st, true)}
    </div>
  `;

  document.getElementById("btn-copy-link")?.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(shareUrl);
      ui.copiedLink = true;
      render();
      setTimeout(() => {
        ui.copiedLink = false;
        render();
      }, 2000);
    } catch {
      window.prompt("Copy invite link:", shareUrl);
    }
  });
  document.getElementById("btn-toggle-rules")?.addEventListener("click", () => {
    ui.showRules = !ui.showRules;
    render();
  });
  document.getElementById("btn-resync")?.addEventListener("click", () => requestResync());
  document.getElementById("btn-leave")?.addEventListener("click", () => leaveRoom(true));
  document.getElementById("btn-back-home")?.addEventListener("click", () => leaveRoom(true));
  document.getElementById("btn-start-game")?.addEventListener("click", () => {
    sendIntent({ type: "startGame" });
  });
  bindSeatEditor(st);
}

function renderGame(st) {
  const myTeam = seatTeam(st.mySeat);
  const sortedHand = sortHand(st.myHand || [], st.trumpSuit, st.trumpRank);
  const currentLeadPat =
    st.trickPlays.length > 0 && st.trumpSuit
      ? analyzePlay(st.trickPlays[0].cards, st.trumpSuit, st.trumpRank)
      : null;
  const currentWinner =
    st.trickPlays.length > 0 && st.trumpSuit
      ? resolveTrickWinner(st.trickPlays, st.trumpSuit, st.trumpRank).winner
      : null;
  const activeWinner = st.phase === "trickEnd" ? st.trickWinner : currentWinner;

  const myDeclOptions =
    st.phase === "declare"
      ? getLegalDeclarations(st.myHand || [], st.mySeat, st.trumpRank, st.declaration)
      : [];

  const playMap = new Map();
  for (const p of st.trickPlays) playMap.set(p.seat, p.cards);

  // Order other seats starting from (mySeat + 1) % playerCount
  const otherSeats = [];
  for (let i = 1; i < st.playerCount; i++) {
    otherSeats.push(st.seats[(st.mySeat + i) % st.playerCount]);
  }
  const mySeatObj = st.seats[st.mySeat];

  const renderSeatBlock = (s) => {
    const isAct = st.phase === "play" && st.turn === s.seat;
    const isWin = activeWinner === s.seat;
    const played = playMap.get(s.seat) || [];
    const tLabel = seatTeam(s.seat) === 0 ? "A" : "B";
    return `
      <div class="table-seat">
        <div class="seat-badge ${isWin ? "winner" : isAct ? "active" : ""}">
          <div class="seat-name">${escapeHtml(s.name)}${s.seat === st.mySeat ? " (You)" : ""}</div>
          <div class="seat-meta">
            <span>Seat ${s.seat + 1} · Team ${tLabel} · ${s.cardCount} cards</span>
            ${st.dealer === s.seat ? '<span class="mini-pill pill-dealer">Dealer</span>' : ""}
            ${st.dealer !== s.seat && seatTeam(s.seat) === st.declarerTeam ? '<span class="mini-pill pill-declarer">Decl</span>' : ""}
            ${!s.isHuman ? '<span class="mini-pill pill-ai">AI · ' + AI_LEVEL_LABELS[s.aiEffectiveLevel || st.aiDifficulty || "normal"] + '</span>' : ""}
            ${s.isHuman && !s.connected ? '<span class="mini-pill pill-offline">AI (Off) · ' + AI_LEVEL_LABELS[st.aiDifficulty || "normal"] + '</span>' : ""}
          </div>
        </div>
        ${st.phase === "play" || st.phase === "trickEnd" ? `
          <div class="played-cards-wrap ${isWin && played.length ? "winner-glow" : ""}">
            ${played.map((c, idx) => `<div style="margin-left:${idx === 0 ? 0 : -14}px">${renderCardHtml(c, effectiveSuit(c, st.trumpSuit, st.trumpRank) === "T", { compact: true })}</div>`).join("")}
          </div>
        ` : ""}
      </div>
    `;
  };

  const progressPct = Math.min(100, (st.attackerPoints / st.config.takeOverThreshold) * 100);
  const selectedPts =
    st.phase === "bury"
      ? sumPoints((st.myHand || []).filter((c) => ui.selectedCardIds.includes(c.id)))
      : 0;
  const trickPts = st.trickPlays.reduce((acc, p) => acc + sumPoints(p.cards), 0);
  const canInteractHand =
    (st.phase === "bury" && st.dealer === st.mySeat) ||
    (st.phase === "play" && st.turn === st.mySeat);

  appEl.innerHTML = `
    <div class="container">
      <!-- HEADER & SCOREBOARD -->
      <div class="panel header-bar">
        <div class="title-row">
          <h1>Tractor · <span class="mono">${escapeHtml(st.roomCode)}</span></h1>
          <span class="muted">Hand ${st.handNumber} · Trick ${Math.min(st.trickHistory.length + (st.phase === "play" ? 1 : 0), st.config.handSize)}</span>
        </div>

        <div class="scoreboard">
          <div class="score-item">
            <span class="score-label">Team A ${myTeam === 0 ? "(You)" : ""} · ${st.declarerTeam === 0 ? "Declarer" : "Attacker"}</span>
            <span class="score-val mono">Level ${st.levels[0] > 14 ? "WIN" : rankLabel(st.levels[0])}</span>
          </div>
          <div class="divider-v"></div>
          <div class="score-item">
            <span class="score-label">Team B ${myTeam === 1 ? "(You)" : ""} · ${st.declarerTeam === 1 ? "Declarer" : "Attacker"}</span>
            <span class="score-val mono">Level ${st.levels[1] > 14 ? "WIN" : rankLabel(st.levels[1])}</span>
          </div>
          <div class="divider-v"></div>
          <div class="score-item">
            <span class="score-label">Trump</span>
            <span class="score-val" style="color:${st.trumpSuit === "H" || st.trumpSuit === "D" ? "var(--danger)" : "var(--text-primary)"}">
              ${formatTrumpLabel(st.trumpSuit, st.trumpRank)}
            </span>
          </div>
          <div class="divider-v"></div>
          <div class="score-item">
            <div style="display:flex;justify-content:space-between;font-size:11px;gap:8px">
              <span class="score-label">Attacker Pts</span>
              <span class="mono" style="font-weight:700">${st.attackerPoints} / ${st.config.takeOverThreshold}</span>
            </div>
            <div class="progress-track">
              <div class="progress-fill ${st.attackerPoints >= st.config.takeOverThreshold ? "warn" : ""}" style="width:${progressPct}%"></div>
            </div>
          </div>
        </div>

        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <button class="btn-quiet" id="btn-toggle-rules">${ui.showRules ? "Hide Rules" : "Rules"}</button>
          <button class="btn-quiet" id="btn-toggle-history">${ui.showHistory ? "Hide History" : `History (${st.trickHistory.length})`}</button>
          ${st.isHost ? '<button class="btn-quiet" id="btn-new-match">New Match</button>' : ""}
          <button class="btn-quiet" id="btn-resync">Resync</button>
          <button class="btn-danger" id="btn-leave">Leave</button>
        </div>
      </div>

      ${ui.connectionNote ? `<div class="panel" id="connection-note">${ui.connectionNote}</div>` : ""}
      ${ui.hostDisconnected ? `
        <div class="banner-alert">
          <span>Host disconnected — this room has ended.</span>
          <button class="btn-quiet" id="btn-back-home">Back to Lobby</button>
        </div>
      ` : ""}

      ${st.toast ? `<div class="panel" style="padding:8px 14px;font-size:12px;color:var(--text-secondary)">${escapeHtml(st.toast)}</div>` : ""}

      ${ui.showRules ? renderRulesPanel() : ""}

      ${ui.showHistory ? `
        <div class="panel">
          <div style="font-weight:700;font-size:13px;margin-bottom:8px">Trick History</div>
          ${st.trickHistory.length === 0 ? '<div class="muted">No completed tricks yet.</div>' : `
            <div class="history-list">
              ${st.trickHistory.map((rec) => `
                <div class="history-row">
                  <strong>#${rec.trickNumber} · ${escapeHtml(rec.leadDesc)}</strong>
                  <div class="mono" style="display:flex;flex-wrap:wrap;gap:8px;color:var(--text-secondary)">
                    ${rec.plays.map((p) => `<span style="${p.seat === rec.winner ? "font-weight:700;color:var(--text-primary)" : ""}">${escapeHtml(st.seats[p.seat].name)}: ${p.cards.map(formatCardShort).join(" ")}</span>`).join("")}
                  </div>
                  <span>Won by <strong>${escapeHtml(st.seats[rec.winner].name)}</strong> ${rec.points > 0 ? `(+${rec.points})` : ""}</span>
                </div>
              `).join("")}
            </div>
          `}
        </div>
      ` : ""}

      ${canArrangeSeats(st.phase) ? renderSeatEditor(st, false) : ""}

      <!-- FELT TABLE -->
      <div class="felt-table">
        <div class="other-seats-grid">
          ${otherSeats.map(renderSeatBlock).join("")}
        </div>

        <div class="center-zone">
          ${st.phase === "declare" ? `
            <div class="overlay-box">
              <div style="font-size:15px;font-weight:700">Declare Trump · Rank ${rankLabel(st.trumpRank)}</div>
              <div style="font-size:12px;opacity:0.85">
                ${st.declaration ? `Current: ${escapeHtml(st.seats[st.declaration.seat].name)} declared ${escapeHtml(st.declaration.label)}` : "No declaration yet."}
              </div>
              ${st.declareLog.length > 0 ? `<div style="font-size:11px;color:#fde68a">${st.declareLog.map(escapeHtml).join(" · ")}</div>` : ""}
              <div style="display:flex;flex-wrap:wrap;justify-content:center;gap:8px;margin-top:4px">
                ${myDeclOptions.map((o, i) => `
                  <button class="btn-gold" data-decl-idx="${i}">
                    ${st.declaration ? "Overcall" : "Declare"} ${escapeHtml(o.label)}
                  </button>
                `).join("")}
                ${st.isHost ? `
                  <button class="btn-primary" id="btn-confirm-trump">
                    ${st.declaration ? "Confirm Trump & Deal Kitty" : "Pass (Flip Kitty)"}
                  </button>
                ` : '<span style="font-size:12px;opacity:0.8">Waiting for host to confirm trump...</span>'}
              </div>
            </div>
          ` : ""}

          ${st.phase === "bury" ? `
            <div class="overlay-box">
              <div style="font-size:15px;font-weight:700">
                ${st.dealer === st.mySeat ? `Bury ${st.config.kittySize} Cards in the Kitty` : `${escapeHtml(st.seats[st.dealer].name)} is burying ${st.config.kittySize} cards...`}
              </div>
              ${st.dealer === st.mySeat ? `
                <div style="font-size:12px;opacity:0.85">
                  Selected: <strong style="color:#fde68a">${ui.selectedCardIds.length} / ${st.config.kittySize}</strong> (${selectedPts} pts)
                </div>
                <div style="display:flex;gap:8px;flex-wrap:wrap;justify-content:center">
                  <button class="btn-gold" id="btn-confirm-bury" ${ui.selectedCardIds.length !== st.config.kittySize ? "disabled" : ""}>
                    Bury ${st.config.kittySize} Cards
                  </button>
                  <button class="btn-quiet" id="btn-auto-bury">Auto-Pick ${st.config.kittySize}</button>
                </div>
              ` : ""}
            </div>
          ` : ""}

          ${st.phase === "play" || st.phase === "trickEnd" ? `
            ${currentLeadPat ? `
              <div class="lead-pill">
                Lead: <strong>${escapeHtml(patternDescription(currentLeadPat))}</strong>
                ${trickPts > 0 ? `<span style="color:#86efac;margin-left:8px;font-weight:700">+${trickPts} pts on table</span>` : ""}
              </div>
            ` : `<div style="font-size:12px;opacity:0.8">Waiting for ${escapeHtml(st.seats[st.turn].name)} to lead...</div>`}
            ${st.phase === "trickEnd" && st.trickWinner !== null ? `
              <button class="btn-gold" id="btn-next-trick">${escapeHtml(st.seats[st.trickWinner].name)} wins trick → Next</button>
            ` : ""}
          ` : ""}

          ${(st.phase === "handEnd" || st.phase === "matchEnd") && st.handSummary ? `
            <div class="overlay-box">
              <div style="font-size:16px;font-weight:700">
                ${st.handSummary.matchWinner !== null
                  ? `Match Over! Team ${st.handSummary.matchWinner === 0 ? "A" : "B"} Passed Ace!`
                  : st.handSummary.declarerDefended
                  ? `Declarers Defended! (+${st.handSummary.levelDelta} Level${st.handSummary.levelDelta > 1 ? "s" : ""})`
                  : `Attackers Took Over!${st.handSummary.levelDelta > 0 ? ` (+${st.handSummary.levelDelta} Level${st.handSummary.levelDelta > 1 ? "s" : ""})` : ""}`}
              </div>
              <div style="font-size:12px;opacity:0.9">
                Trick Pts: <strong>${st.handSummary.trickAttackerPoints}</strong> ·
                Kitty: <strong>${st.handSummary.kittyPoints} pts</strong>
                ${st.handSummary.kittyMultiplier > 0 ? ` × ${st.handSummary.kittyMultiplier} = +${st.handSummary.kittyBonus}` : " (defended)"} ·
                Total: <strong style="color:#fde68a">${st.handSummary.finalAttackerPoints} / ${st.handSummary.takeOverThreshold}</strong>
              </div>
              <div style="display:flex;flex-wrap:wrap;justify-content:center;gap:4px;margin:4px 0">
                ${st.handSummary.kitty.map((c) => renderCardHtml(c, effectiveSuit(c, st.trumpSuit, st.trumpRank) === "T", { compact: true })).join("")}
              </div>
              ${st.isHost ? `
                <button class="btn-gold" id="btn-next-hand">
                  ${st.phase === "handEnd" ? `Deal Hand ${st.handNumber + 1}` : "Start New Match"}
                </button>
              ` : '<span style="font-size:12px;opacity:0.8">Waiting for host to deal next hand...</span>'}
            </div>
          ` : ""}
        </div>

        <div style="display:flex;justify-content:center">
          ${renderSeatBlock(mySeatObj)}
        </div>
      </div>

      <!-- ACTION BAR -->
      <div class="panel action-bar" style="${ui.localError ? "border-color:var(--danger)" : ""}">
        <div>
          <div class="${ui.localError ? "error-text" : "status-text"}">
            ${escapeHtml(ui.localError || st.statusMessage)}
          </div>
          ${canInteractHand && ui.selectedCardIds.length > 0 ? `<div class="muted">${ui.selectedCardIds.length} card${ui.selectedCardIds.length > 1 ? "s" : ""} selected</div>` : ""}
          <div class="muted" id="turn-countdown"></div>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          ${st.phase === "play" && st.turn === st.mySeat ? `
            <button class="btn-quiet" id="btn-hint">Hint</button>
            <button class="btn-quiet" id="btn-clear" ${ui.selectedCardIds.length === 0 ? "disabled" : ""}>Clear</button>
            <button class="btn-primary" id="btn-play" ${ui.selectedCardIds.length === 0 ? "disabled" : ""}>
              Play${ui.selectedCardIds.length > 0 ? ` (${ui.selectedCardIds.length})` : ""}
            </button>
          ` : ""}
          ${st.phase === "bury" && st.dealer === st.mySeat ? `
            <button class="btn-quiet" id="btn-clear" ${ui.selectedCardIds.length === 0 ? "disabled" : ""}>Clear (${ui.selectedCardIds.length}/${st.config.kittySize})</button>
          ` : ""}
        </div>
      </div>

      <!-- MY HAND -->
      <div class="panel hand-tray">
        <div class="hand-row" style="justify-content:${sortedHand.length <= 14 ? "center" : "flex-start"}">
          ${sortedHand.map((card, idx) => {
            const eff = effectiveSuit(card, st.trumpSuit, st.trumpRank);
            const prevEff = idx > 0 ? effectiveSuit(sortedHand[idx - 1], st.trumpSuit, st.trumpRank) : eff;
            const isNewGroup = idx > 0 && eff !== prevEff;
            const overlap = sortedHand.length > 26 ? -28 : sortedHand.length > 18 ? -20 : -12;
            const selected = ui.selectedCardIds.includes(card.id);
            return `
              <div style="margin-left:${idx === 0 ? 0 : isNewGroup ? 10 : overlap}px;z-index:${selected ? 50 + idx : idx}">
                ${renderCardHtml(card, eff === "T", { selected, interactive: canInteractHand })}
              </div>
            `;
          }).join("")}
        </div>
      </div>
    </div>
  `;

  // Wire up events
  document.getElementById("btn-toggle-rules")?.addEventListener("click", () => {
    ui.showRules = !ui.showRules;
    render();
  });
  document.getElementById("btn-toggle-history")?.addEventListener("click", () => {
    ui.showHistory = !ui.showHistory;
    render();
  });
  document.getElementById("btn-resync")?.addEventListener("click", () => requestResync());
  document.getElementById("btn-leave")?.addEventListener("click", () => leaveRoom(true));
  document.getElementById("btn-back-home")?.addEventListener("click", () => leaveRoom(true));
  document.getElementById("btn-new-match")?.addEventListener("click", () => sendIntent({ type: "newMatch" }));
  document.getElementById("btn-confirm-trump")?.addEventListener("click", () => sendIntent({ type: "confirmTrump" }));
  document.getElementById("btn-next-trick")?.addEventListener("click", () => sendIntent({ type: "nextTrick" }));
  document.getElementById("btn-next-hand")?.addEventListener("click", () => {
    sendIntent({ type: st.phase === "handEnd" ? "nextHand" : "newMatch" });
  });

  document.querySelectorAll("[data-decl-idx]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const opt = myDeclOptions[Number(btn.getAttribute("data-decl-idx"))];
      if (opt) sendIntent({ type: "declare", suit: opt.suit, strength: opt.strength });
    });
  });

  document.getElementById("btn-confirm-bury")?.addEventListener("click", () => {
    sendIntent({ type: "bury", cardIds: [...ui.selectedCardIds] });
  });
  document.getElementById("btn-auto-bury")?.addEventListener("click", () => {
    if (!st.trumpSuit) return;
    const pick = chooseAiBury(st.myHand || [], st.config.kittySize, st.trumpSuit, st.trumpRank);
    ui.selectedCardIds = pick.map((c) => c.id);
    ui.localError = "";
    render();
  });

  document.getElementById("btn-hint")?.addEventListener("click", () => {
    if (!st.trumpSuit) return;
    const pick = chooseAiPlay(
      st.mySeat,
      st.myHand || [],
      st.trickPlays,
      st.trumpSuit,
      st.trumpRank,
      st.playerCount
    );
    ui.selectedCardIds = pick.map((c) => c.id);
    ui.localError = "";
    render();
  });

  document.getElementById("btn-clear")?.addEventListener("click", () => {
    ui.selectedCardIds = [];
    ui.localError = "";
    render();
  });

  document.getElementById("btn-play")?.addEventListener("click", () => {
    sendIntent({ type: "play", cardIds: [...ui.selectedCardIds] });
  });

  if (canInteractHand) {
    document.querySelectorAll("[data-card-id]").forEach((el) => {
      el.addEventListener("click", () => {
        const id = Number(el.getAttribute("data-card-id"));
        ui.localError = "";
        if (ui.selectedCardIds.includes(id)) {
          ui.selectedCardIds = ui.selectedCardIds.filter((x) => x !== id);
        } else {
          ui.selectedCardIds = [...ui.selectedCardIds, id];
        }
        render();
      });
    });
  }
}

function render() {
  if (ui.screen === "home" || !ui.viewState) {
    renderHome();
  } else if (ui.viewState.phase === "lobby") {
    renderRoomLobby(ui.viewState);
  } else {
    renderGame(ui.viewState);
    bindSeatEditor(ui.viewState);
  }
}

// ==================== BOOT ====================
(async function boot() {
  transportMode = await detectTransportMode();
  render();
  setInterval(() => {
    if (role === "guest" && ui.screen === "room" && !ui.hostDisconnected) requestResync();
  }, 12000);
})();
