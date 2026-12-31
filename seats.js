// Authoritative seat arrangement shared by P2P and WebSocket rooms.
// Levels and the next dealer belong to seat-teams, not to individual players.
export const SEAT_INTENTS = new Set(["swapSeats", "shuffleSeats", "requestSeat", "lockSeats"]);

export function hostSeatIndex(hs) {
  return hs.seats.findIndex((s) => s.isHost);
}

export function canArrangeSeats(phase) {
  return phase === "lobby" || phase === "handEnd" || phase === "matchEnd";
}

export function bumpSeatVersion(hs) {
  hs.seatVersion = (hs.seatVersion || 0) + 1;
}

export function applySeatIntent(hs, actor, intent, random = Math.random) {
  const fail = (error) => ({ ok: false, error });
  if (!intent || !SEAT_INTENTS.has(intent.type)) return fail("Unknown seat action.");
  if (!Number.isInteger(actor) || !hs.seats[actor]) return fail("Invalid seat.");
  if (!canArrangeSeats(hs.phase)) {
    return fail("Seats can only be changed in the lobby or between hands.");
  }
  const isHost = !!hs.seats[actor].isHost;
  if (!isHost && intent.type !== "requestSeat") {
    return fail("Only the host can rearrange seats.");
  }
  if (intent.seatVersion !== undefined && intent.seatVersion !== (hs.seatVersion || 0)) {
    return fail("The seats just changed. Please choose the seats again.");
  }
  const valid = (i) => Number.isInteger(i) && i >= 0 && i < hs.seats.length;
  const swap = (a, b) => {
    const first = hs.seats[a];
    const second = hs.seats[b];
    hs.seats[a] = { ...second, seat: a };
    hs.seats[b] = { ...first, seat: b };
  };

  if (intent.type === "lockSeats") {
    if (typeof intent.locked !== "boolean") return fail("Invalid seat lock setting.");
    hs.seatsLocked = intent.locked;
    hs.toast = intent.locked ? "Seats locked — only the host can move players." : "Seats unlocked — players can move to AI seats.";
    bumpSeatVersion(hs);
    return { ok: true };
  }

  if (intent.type === "shuffleSeats") {
    const order = hs.seats.map((_, i) => i);
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }
    const original = hs.seats;
    let arranged = order.map((idx, i) => ({ ...original[idx], seat: i }));
    const humanMoved = arranged.some((s, i) => s.isHuman && (
      !original[i].isHuman || s.name !== original[i].name || s.clientId !== original[i].clientId || s.isHost !== original[i].isHost
    ));
    if (!humanMoved && arranged.length > 1) {
      const h = Math.max(0, arranged.findIndex((s) => s.isHuman));
      const t = (h + 1) % arranged.length;
      const tmp = arranged[h];
      arranged[h] = { ...arranged[t], seat: h };
      arranged[t] = { ...tmp, seat: t };
    }
    hs.seats = arranged;
    bumpSeatVersion(hs);
    hs.toast = "The host shuffled the seats.";
    return { ok: true };
  }

  let from, to;
  if (intent.type === "requestSeat") {
    if (!isHost && hs.seatsLocked) return fail("The host has locked the seats.");
    from = actor;
    to = intent.to;
    if (!valid(to)) return fail("Invalid target seat.");
    if (to === from) return fail("You are already in that seat.");
    if (hs.seats[to].isHuman) return fail("That seat is occupied by another player.");
  } else {
    from = intent.from;
    to = intent.to;
    if (!valid(from) || !valid(to)) return fail("Invalid seat selection.");
    if (from === to) return fail("Choose two different seats.");
  }

  const a = hs.seats[from];
  const b = hs.seats[to];
  swap(from, to);
  bumpSeatVersion(hs);
  hs.toast = intent.type === "requestSeat"
    ? `${a.name} moved to seat ${to + 1} (Team ${to % 2 === 0 ? "A" : "B"}).`
    : `Swapped ${a.name} (seat ${from + 1}) and ${b.name} (seat ${to + 1}).`;
  return { ok: true };
}
