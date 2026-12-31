// Runs Impossible AI search off the UI thread.
import { choosePlayByLevel } from "./ai.js";

self.onmessage = (ev) => {
  const msg = ev.data || {};
  try {
    const cards = choosePlayByLevel(
      "impossible",
      msg.seat,
      msg.hand,
      msg.trickPlays,
      msg.trumpSuit,
      msg.trumpRank,
      msg.playerCount,
      msg.ctx || {}
    );
    self.postMessage({ id: msg.id, cards });
  } catch (err) {
    self.postMessage({ id: msg.id, error: String(err && err.message || err) });
  }
};
