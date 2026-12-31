import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import * as engine from "../engine.js";
import * as seats from "../seats.js";
import * as ai from "../ai.js";

let checks = 0;
function eq(a, b, msg) { assert.deepEqual(a, b, msg); checks++; }
function ok(a, msg) { assert.ok(a, msg); checks++; }

const source = fs.readFileSync(new URL("../app.js", import.meta.url), "utf8");
const start = source.indexOf("// ==================== HOST AUTHORITATIVE STATE");
const end = source.indexOf("function createRoom()");
assert.ok(start >= 0 && end > start);

const received = {};
const ctx = vm.createContext({
  ...engine, ...seats, ...ai, console, setTimeout, clearTimeout,
  ui: { selectedCardIds: [], localError: "", viewState: null },
  role: "host",
  render() {},
  transport: {
    sendToGuest(id, msg) { (received[id] ||= []).push(JSON.parse(JSON.stringify(msg))); },
    sendToHost() {},
  },
});
vm.runInContext(source.slice(start, end) + "\n;globalThis.api = { initHostRoom, broadcastHostState, handleSeatIntent, handleGuestJoinOnHost, handleGuestDisconnectOnHost, startHandOnHost, sendIntent, hostConfirmTrump, get state() { return hostState; }, clearHostTimers };", ctx);
const api = ctx.api;
const names = () => Array.from(api.state.seats, (s) => s.name);
const last = (id) => [...received[id]].reverse().find((m) => m.type === "state").state;
const hostIntent = (intent) => api.sendIntent(intent);
const guestIntent = (id, intent) => {
  const s = api.state.seats.find((x) => x.clientId === id);
  api.handleSeatIntent(s.seat, intent);
};

try {
  api.initHostRoom("TEST01", "Host", 6);
  api.handleGuestJoinOnHost("alice", "Alice");
  api.handleGuestJoinOnHost("bob", "Bob");
  eq(names(), ["Host", "Alice", "Bob", "AI 4", "AI 5", "AI 6"]);

  hostIntent({ type: "swapSeats", from: 1, to: 2 });
  eq(names().slice(0, 3), ["Host", "Bob", "Alice"], "human-human swap");
  eq(last("alice").mySeat, 2);
  eq(last("bob").mySeat, 1);

  hostIntent({ type: "swapSeats", from: 0, to: 1 });
  eq(names().slice(0, 3), ["Bob", "Host", "Alice"], "host can move");
  eq(ctx.ui.viewState.mySeat, 1);
  ok(ctx.ui.viewState.isHost);
  eq(last("bob").isHost, false, "guest at seat 0 is not host");

  hostIntent({ type: "swapSeats", from: 1, to: 5 });
  eq(names()[5], "Host", "human to open/AI seat");
  eq(names()[1], "AI 6");
  eq(ctx.ui.viewState.mySeat, 5);

  hostIntent({ type: "swapSeats", from: 1, to: 3 });
  eq(names()[1], "AI 4");
  eq(names()[3], "AI 6");

  const before = names();
  guestIntent("bob", { type: "swapSeats", from: 0, to: 5 });
  guestIntent("bob", { type: "shuffleSeats" });
  guestIntent("bob", { type: "lockSeats", locked: true });
  guestIntent("bob", { type: "startGame" });
  guestIntent("bob", { type: "requestSeat", to: 2 });
  eq(names(), before, "guests cannot perform host actions or displace humans");
  eq(api.state.phase, "lobby");

  guestIntent("alice", { type: "requestSeat", to: 4 });
  eq(names()[4], "Alice");
  eq(last("alice").mySeat, 4);

  hostIntent({ type: "lockSeats", locked: true });
  guestIntent("alice", { type: "requestSeat", to: 1 });
  eq(names()[4], "Alice", "locked seats prevent guest moves");
  ok(last("alice").seatsLocked);
  hostIntent({ type: "swapSeats", from: 4, to: 3 });
  eq(names()[3], "Alice", "host can override locked seats");
  hostIntent({ type: "lockSeats", locked: false });
  guestIntent("alice", { type: "requestSeat", to: 4 });
  eq(names()[4], "Alice");

  const stale = api.state.seatVersion - 1;
  const beforeStale = names();
  hostIntent({ type: "swapSeats", from: 0, to: 1, seatVersion: stale });
  hostIntent({ type: "swapSeats", from: -1, to: 1 });
  hostIntent({ type: "swapSeats", from: 0, to: 99 });
  hostIntent({ type: "swapSeats", from: "0", to: 1 });
  eq(names(), beforeStale, "invalid and stale moves rejected");

  for (const identityShuffle of [false, true]) {
    const prior = [...api.state.seats];
    const r = seats.applySeatIntent(api.state, seats.hostSeatIndex(api.state), { type: "shuffleSeats" },
      identityShuffle ? () => 0.999999 : Math.random);
    ok(r.ok);
    eq(names().slice().sort(), prior.map((s) => s.name).sort(), "shuffle preserves all occupants");
    ok(api.state.seats.some((s, i) => s.name !== prior[i].name));
    eq(Array.from(api.state.seats, (s) => s.seat), [0, 1, 2, 3, 4, 5]);
    eq(api.state.seats.filter((s) => s.isHost).length, 1);
  }

  hostIntent({ type: "startGame" });
  eq(api.state.phase, "declare");
  for (const id of ["alice", "bob"]) {
    const v = last(id);
    eq(v.seats[v.mySeat].name.toLowerCase(), id);
    eq(v.myHand, JSON.parse(JSON.stringify(api.state.hands[v.mySeat])));
    ok(!("hands" in v));
    ok(v.seats.every((s) => !("clientId" in s)));
  }

  for (const phase of ["declare", "bury", "play", "trickEnd"]) {
    api.state.phase = phase;
    const b = names();
    hostIntent({ type: "shuffleSeats" });
    hostIntent({ type: "swapSeats", from: 0, to: 1 });
    guestIntent("alice", { type: "requestSeat", to: api.state.seats.findIndex((s) => !s.isHuman) });
    eq(names(), b, "no seat changes during " + phase);
  }

  api.state.levels = [4, 6];
  api.state.declarerTeam = 0;
  api.state.dealer = 0;
  api.state.trumpSuit = "S";
  api.state.trickPlays = [{ seat: 0, cards: [] }];
  api.state.hands = api.state.hands.map(() => []);
  // Use a synthetic summary to enter the between-hands state.
  api.state.handSummary = {
    newLevels: [5, 6], newDeclarerTeam: 0, newDealer: 2,
    kitty: [], trickAttackerPoints: 0, finalAttackerPoints: 0,
  };
  api.state.phase = "handEnd";
  const aliceSeat = api.state.seats.findIndex((s) => s.clientId === "alice");
  hostIntent({ type: "swapSeats", from: aliceSeat, to: (aliceSeat + 1) % 6 });
  eq(Array.from(api.state.levels), [4, 6]);
  eq(api.state.handSummary.newLevels, [5, 6], "team levels unchanged by moving players");
  eq(api.state.handSummary.newDealer, 2);

  api.handleGuestDisconnectOnHost("alice");
  const disconnected = api.state.seats.findIndex((s) => s.name === "Alice");
  const target = (disconnected + 2) % 6;
  const targetName = api.state.seats[target].name;
  hostIntent({ type: "swapSeats", from: disconnected, to: target });
  eq(api.state.seats[target].name, "Alice");
  eq(api.state.seats[target].connected, false);
  eq(api.state.seats[disconnected].name, targetName);
  api.handleGuestJoinOnHost("alice-new", "Alice");
  eq(last("alice-new").mySeat, target, "rejoin moved seat");
  ok(last("alice-new").seats[target].connected);

  hostIntent({ type: "nextHand" });
  eq(api.state.phase, "declare");
  eq(api.state.handNumber, 2);
  eq(Array.from(api.state.levels), [5, 6]);
  eq(api.state.dealer, 2);
  eq(api.state.declarerTeam, 0);

  for (let i = 0; i < 20; i++) {
    const pc = [4, 6, 8, 10, 12][i % 5];
    const hs = {
      phase: "lobby",
      seats: Array.from({ length: pc }, (_, j) => ({
        seat: j, name: "P" + j, isHuman: j === 0, isHost: j === 0, clientId: j === 0 ? "HOST" : null,
      })),
    };
    ok(seats.applySeatIntent(hs, 0, { type: "shuffleSeats" }).ok);
    eq(hs.seats.map((s) => s.name).sort(), Array.from({ length: pc }, (_, j) => "P" + j).sort());
    ok(hs.seats.every((s, j) => s.seat === j));
  }
  console.log("SEAT TESTS PASSED: " + checks + " assertions (swaps, permissions, locking, shuffle, host movement, broadcasts, private hands, levels, reconnect).");
} finally {
  api.clearHostTimers();
}
