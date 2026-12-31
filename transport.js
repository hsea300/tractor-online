// Transport abstraction for Tractor Online.
// WebSocket relay (LAN host / Render) when /__lan_mode is present,
// PeerJS (WebRTC) on static hosts such as GitHub Pages.
//
// Both modes send full state snapshots. Connections send an application
// heartbeat and reconnect automatically. A dropped socket is not treated
// as the end of the room unless reconnection keeps failing.

import { ICE_SERVERS } from "./ice-config.js";

const HEARTBEAT_MS = 25000;
const PONG_TIMEOUT_MS = 60000;
const RECONNECT_BASE_MS = 800;
const RECONNECT_MAX_MS = 8000;
const HOST_GRACE_MS = 50000;

export async function detectTransportMode() {
  if (window.location.protocol === "file:") return "peerjs";
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 1400);
    const res = await fetch("/__lan_mode", { cache: "no-store", signal: ctrl.signal });
    clearTimeout(timer);
    if (res.ok) {
      const data = await res.json();
      if (data && (data.lan || data.ws)) return "ws";
    }
  } catch {
    // Static host -> PeerJS
  }
  return "peerjs";
}

function getWsUrl() {
  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${proto}//${window.location.host}/ws`;
}

function peerOptions() {
  const opts = { debug: 0 };
  if (Array.isArray(ICE_SERVERS) && ICE_SERVERS.length > 0) {
    opts.config = { iceServers: ICE_SERVERS };
  }
  return opts;
}

function stableGuestId(roomCode) {
  const key = "tractor_guest_id_" + roomCode;
  try {
    let id = sessionStorage.getItem(key);
    if (!id) {
      id = "guest-" + Math.random().toString(36).slice(2, 10) + Math.random().toString(36).slice(2, 6);
      sessionStorage.setItem(key, id);
    }
    return id;
  } catch {
    return "guest-" + Math.random().toString(36).slice(2, 12);
  }
}

function backoff(attempt) {
  return Math.min(RECONNECT_MAX_MS, RECONNECT_BASE_MS * Math.pow(1.6, attempt));
}

export function createHostTransport(mode, roomCode, handlers) {
  if (mode === "ws") return createWsHost(roomCode, handlers);
  return createPeerHost(roomCode, handlers);
}

export function createGuestTransport(mode, roomCode, handlers) {
  if (mode === "ws") return createWsGuest(roomCode, handlers);
  return createPeerGuest(roomCode, handlers);
}

function createWsHost(roomCode, handlers) {
  let ws = null;
  let closed = false;
  let attempt = 0;
  let readyOnce = false;
  let heartbeat = null;
  let lastPong = Date.now();
  let reconnectTimer = null;

  const stopHeartbeat = () => {
    if (heartbeat) clearInterval(heartbeat);
    heartbeat = null;
  };

  const startHeartbeat = () => {
    stopHeartbeat();
    lastPong = Date.now();
    heartbeat = setInterval(() => {
      if (!ws || ws.readyState !== WebSocket.OPEN) return;
      if (Date.now() - lastPong > PONG_TIMEOUT_MS) {
        try { ws.close(); } catch {}
        return;
      }
      try { ws.send(JSON.stringify({ type: "ws-ping", t: Date.now() })); } catch {}
    }, HEARTBEAT_MS);
  };

  const connect = () => {
    if (closed) return;
    ws = new WebSocket(getWsUrl());
    ws.addEventListener("open", () => {
      attempt = 0;
      ws.send(JSON.stringify({ type: "ws-register-host", roomCode }));
      startHeartbeat();
    });
    ws.addEventListener("message", (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }
      if (msg.type === "ws-pong") {
        lastPong = Date.now();
        return;
      }
      if (msg.type === "ws-host-ready") {
        if (!readyOnce) {
          readyOnce = true;
          handlers.onReady?.(msg.roomCode);
        } else {
          handlers.onReconnected?.();
        }
      } else if (msg.type === "ws-guest-connected") {
        handlers.onGuestConnect?.(msg.clientId);
      } else if (msg.type === "ws-from-guest") {
        handlers.onGuestMessage?.(msg.clientId, msg.payload);
      } else if (msg.type === "ws-guest-disconnected") {
        handlers.onGuestDisconnect?.(msg.clientId);
      } else if (msg.type === "ws-error") {
        handlers.onError?.(msg.message || "Server error");
      }
    });
    ws.addEventListener("close", () => {
      stopHeartbeat();
      if (closed) return;
      handlers.onReconnecting?.();
      const wait = backoff(attempt++);
      reconnectTimer = setTimeout(connect, wait);
    });
    ws.addEventListener("error", () => {
      // close handler schedules reconnect
    });
  };

  connect();

  return {
    sendToGuest(clientId, payload) {
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: "ws-to-guest", clientId, payload }));
      }
    },
    close() {
      closed = true;
      stopHeartbeat();
      if (reconnectTimer) clearTimeout(reconnectTimer);
      try { ws?.close(); } catch {}
    },
  };
}

function createWsGuest(roomCode, handlers) {
  let ws = null;
  let closed = false;
  let attempt = 0;
  let joinedOnce = false;
  let heartbeat = null;
  let lastPong = Date.now();
  let reconnectTimer = null;
  let hostGraceTimer = null;
  const clientId = stableGuestId(roomCode);

  const stopHeartbeat = () => {
    if (heartbeat) clearInterval(heartbeat);
    heartbeat = null;
  };

  const startHeartbeat = () => {
    stopHeartbeat();
    lastPong = Date.now();
    heartbeat = setInterval(() => {
      if (!ws || ws.readyState !== WebSocket.OPEN) return;
      if (Date.now() - lastPong > PONG_TIMEOUT_MS) {
        try { ws.close(); } catch {}
        return;
      }
      try { ws.send(JSON.stringify({ type: "ws-ping", t: Date.now() })); } catch {}
    }, HEARTBEAT_MS);
  };

  const connect = () => {
    if (closed) return;
    ws = new WebSocket(getWsUrl());
    ws.addEventListener("open", () => {
      ws.send(JSON.stringify({ type: "ws-join-room", roomCode, clientId }));
      startHeartbeat();
    });
    ws.addEventListener("message", (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }
      if (msg.type === "ws-pong") {
        lastPong = Date.now();
        return;
      }
      if (msg.type === "ws-joined") {
        attempt = 0;
        if (hostGraceTimer) {
          clearTimeout(hostGraceTimer);
          hostGraceTimer = null;
        }
        const rejoined = joinedOnce;
        joinedOnce = true;
        handlers.onConnected?.(rejoined);
      } else if (msg.type === "ws-from-host") {
        handlers.onHostMessage?.(msg.payload);
      } else if (msg.type === "ws-host-reconnecting") {
        handlers.onHostReconnecting?.();
        if (hostGraceTimer) clearTimeout(hostGraceTimer);
        hostGraceTimer = setTimeout(() => handlers.onHostDisconnect?.(), HOST_GRACE_MS);
      } else if (msg.type === "ws-host-reconnected") {
        if (hostGraceTimer) {
          clearTimeout(hostGraceTimer);
          hostGraceTimer = null;
        }
        handlers.onHostReconnected?.();
      } else if (msg.type === "ws-host-disconnected") {
        handlers.onHostDisconnect?.();
      } else if (msg.type === "ws-error") {
        // After a server restart the room is gone until the host reconnects.
        // Keep retrying instead of dropping a guest who was already in the game.
        if (joinedOnce) {
          handlers.onReconnecting?.();
          try { ws.close(); } catch {}
          return;
        }
        handlers.onError?.(msg.message || "Could not join room.");
      }
    });
    ws.addEventListener("close", () => {
      stopHeartbeat();
      if (closed) return;
      if (!joinedOnce) {
        if (attempt < 8) {
          handlers.onReconnecting?.();
          const wait = backoff(attempt++);
          reconnectTimer = setTimeout(connect, wait);
          return;
        }
        handlers.onError?.("Could not connect to server.");
        return;
      }
      handlers.onReconnecting?.();
      const wait = backoff(attempt++);
      reconnectTimer = setTimeout(connect, wait);
    });
  };

  connect();

  return {
    sendToHost(payload) {
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: "ws-to-host", payload }));
      }
    },
    close() {
      closed = true;
      stopHeartbeat();
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (hostGraceTimer) clearTimeout(hostGraceTimer);
      try { ws?.close(); } catch {}
    },
  };
}

function createPeerHost(roomCode, handlers) {
  const PeerCtor = window.Peer;
  if (!PeerCtor) {
    handlers.onError?.("PeerJS library failed to load.");
    return { sendToGuest() {}, close() {} };
  }
  const peerId = `tractor-room-${roomCode}`;
  let peer = null;
  let closed = false;
  let readyOnce = false;
  let attempt = 0;
  const conns = new Map();

  const bindPeer = () => {
    if (closed) return;
    peer = new PeerCtor(peerId, peerOptions());
    peer.on("open", () => {
      attempt = 0;
      if (!readyOnce) {
        readyOnce = true;
        handlers.onReady?.(roomCode);
      } else {
        handlers.onReconnected?.();
      }
    });
    peer.on("connection", (conn) => {
      const clientId = conn.peer;
      conn.on("open", () => {
        conns.set(clientId, conn);
        handlers.onGuestConnect?.(clientId);
      });
      conn.on("data", (data) => {
        handlers.onGuestMessage?.(clientId, data);
      });
      const drop = () => {
        if (conns.get(clientId) === conn) {
          conns.delete(clientId);
          handlers.onGuestDisconnect?.(clientId);
        }
      };
      conn.on("close", drop);
      conn.on("error", drop);
    });
    peer.on("disconnected", () => {
      if (closed) return;
      handlers.onReconnecting?.();
      try { peer.reconnect(); } catch {}
    });
    peer.on("close", () => {
      if (closed) return;
      handlers.onReconnecting?.();
      setTimeout(bindPeer, backoff(attempt++));
    });
    peer.on("error", (err) => {
      if (err.type === "unavailable-id" && !readyOnce) {
        handlers.onError?.("Room code is already in use. Please try creating a new room.");
      } else if (err.type === "unavailable-id" && readyOnce) {
        setTimeout(bindPeer, backoff(attempt++));
      }
    });
  };

  bindPeer();

  return {
    sendToGuest(clientId, payload) {
      const conn = conns.get(clientId);
      if (conn && conn.open) conn.send(payload);
    },
    close() {
      closed = true;
      for (const c of conns.values()) {
        try { c.close(); } catch {}
      }
      conns.clear();
      try { peer?.destroy(); } catch {}
    },
  };
}

function createPeerGuest(roomCode, handlers) {
  const PeerCtor = window.Peer;
  if (!PeerCtor) {
    handlers.onError?.("PeerJS library failed to load.");
    return { sendToHost() {}, close() {} };
  }
  let peer = null;
  let conn = null;
  let closed = false;
  let connectedOnce = false;
  let attempt = 0;
  let retryTimer = null;

  const scheduleRetry = () => {
    if (closed || retryTimer) return;
    handlers.onReconnecting?.();
    retryTimer = setTimeout(() => {
      retryTimer = null;
      start();
    }, backoff(attempt++));
  };

  const start = () => {
    if (closed) return;
    try { peer?.destroy(); } catch {}
    peer = new PeerCtor(peerOptions());
    peer.on("open", () => {
      conn = peer.connect(`tractor-room-${roomCode}`, { reliable: true });
      conn.on("open", () => {
        attempt = 0;
        const rejoined = connectedOnce;
        connectedOnce = true;
        handlers.onConnected?.(rejoined);
      });
      conn.on("data", (data) => {
        handlers.onHostMessage?.(data);
      });
      conn.on("close", () => {
        if (closed) return;
        if (!connectedOnce) {
          handlers.onError?.("Could not connect to room.");
          return;
        }
        scheduleRetry();
      });
      conn.on("error", () => {
        if (!connectedOnce) {
          handlers.onError?.("Connection to host failed. Strict firewalls/NATs may block P2P.");
        }
      });
    });
    peer.on("error", (err) => {
      if (err.type === "peer-unavailable") {
        if (!connectedOnce) handlers.onError?.(`Room "${roomCode}" not found. Check the code and try again.`);
        else scheduleRetry();
      }
    });
    peer.on("disconnected", () => {
      if (!closed && connectedOnce) {
        try { peer.reconnect(); } catch {}
      }
    });
  };

  start();

  return {
    sendToHost(payload) {
      if (conn && conn.open) conn.send(payload);
    },
    close() {
      closed = true;
      if (retryTimer) clearTimeout(retryTimer);
      try { conn?.close(); } catch {}
      try { peer?.destroy(); } catch {}
    },
  };
}
