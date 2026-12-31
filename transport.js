// Transport abstraction for Tractor Online:
// Automatically uses WebSocket relay (LAN host / Render server) when /__lan_mode is present,
// and falls back to PeerJS (WebRTC P2P) on static hosts like GitHub Pages.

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
    // Static host (e.g., GitHub Pages) -> use PeerJS
  }
  return "peerjs";
}

function getWsUrl() {
  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${proto}//${window.location.host}/ws`;
}

export function createHostTransport(mode, roomCode, handlers) {
  if (mode === "ws") {
    const ws = new WebSocket(getWsUrl());
    ws.addEventListener("open", () => {
      ws.send(JSON.stringify({ type: "ws-register-host", roomCode }));
    });
    ws.addEventListener("message", (ev) => {
      let msg;
      try {
        msg = JSON.parse(ev.data);
      } catch {
        return;
      }
      if (msg.type === "ws-host-ready") {
        handlers.onReady?.(msg.roomCode);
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
    ws.addEventListener("error", () => {
      handlers.onError?.("WebSocket connection error.");
    });
    ws.addEventListener("close", () => {
      handlers.onError?.("Disconnected from server.");
    });
    return {
      sendToGuest(clientId, payload) {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: "ws-to-guest", clientId, payload }));
        }
      },
      close() {
        try {
          ws.close();
        } catch {
          // Ignore
        }
      },
    };
  }

  // PeerJS P2P mode
  const PeerCtor = window.Peer;
  if (!PeerCtor) {
    handlers.onError?.("PeerJS library failed to load.");
    return { sendToGuest() {}, close() {} };
  }
  const peerId = `tractor-room-${roomCode}`;
  const peer = new PeerCtor(peerId, { debug: 0 });
  const conns = new Map();

  peer.on("open", () => {
    handlers.onReady?.(roomCode);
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
    conn.on("close", () => {
      if (conns.get(clientId) === conn) {
        conns.delete(clientId);
        handlers.onGuestDisconnect?.(clientId);
      }
    });
    conn.on("error", () => {
      if (conns.get(clientId) === conn) {
        conns.delete(clientId);
        handlers.onGuestDisconnect?.(clientId);
      }
    });
  });

  peer.on("error", (err) => {
    if (err.type === "unavailable-id") {
      handlers.onError?.("Room code is already in use. Please try creating a new room.");
    } else {
      handlers.onError?.(`P2P error: ${err.message || err.type || "connection failed"}`);
    }
  });

  return {
    sendToGuest(clientId, payload) {
      const conn = conns.get(clientId);
      if (conn && conn.open) {
        conn.send(payload);
      }
    },
    close() {
      for (const c of conns.values()) {
        try {
          c.close();
        } catch {
          // Ignore
        }
      }
      conns.clear();
      try {
        peer.destroy();
      } catch {
        // Ignore
      }
    },
  };
}

export function createGuestTransport(mode, roomCode, handlers) {
  if (mode === "ws") {
    const ws = new WebSocket(getWsUrl());
    const clientId = `guest-${Math.random().toString(36).slice(2, 10)}`;
    let joined = false;

    ws.addEventListener("open", () => {
      ws.send(JSON.stringify({ type: "ws-join-room", roomCode, clientId }));
    });
    ws.addEventListener("message", (ev) => {
      let msg;
      try {
        msg = JSON.parse(ev.data);
      } catch {
        return;
      }
      if (msg.type === "ws-joined") {
        joined = true;
        handlers.onConnected?.();
      } else if (msg.type === "ws-from-host") {
        handlers.onHostMessage?.(msg.payload);
      } else if (msg.type === "ws-host-disconnected") {
        handlers.onHostDisconnect?.();
      } else if (msg.type === "ws-error") {
        handlers.onError?.(msg.message || "Could not join room.");
      }
    });
    ws.addEventListener("error", () => {
      handlers.onError?.("Could not connect to server.");
    });
    ws.addEventListener("close", () => {
      if (joined) handlers.onHostDisconnect?.();
    });
    return {
      sendToHost(payload) {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: "ws-to-host", payload }));
        }
      },
      close() {
        try {
          ws.close();
        } catch {
          // Ignore
        }
      },
    };
  }

  // PeerJS P2P mode
  const PeerCtor = window.Peer;
  if (!PeerCtor) {
    handlers.onError?.("PeerJS library failed to load.");
    return { sendToHost() {}, close() {} };
  }
  const peer = new PeerCtor({ debug: 0 });
  let conn = null;
  let connected = false;

  peer.on("open", () => {
    conn = peer.connect(`tractor-room-${roomCode}`, { reliable: true });
    conn.on("open", () => {
      connected = true;
      handlers.onConnected?.();
    });
    conn.on("data", (data) => {
      handlers.onHostMessage?.(data);
    });
    conn.on("close", () => {
      if (connected) handlers.onHostDisconnect?.();
      else handlers.onError?.("Could not connect to room.");
    });
    conn.on("error", () => {
      handlers.onError?.("Connection to host failed. Strict firewalls/NATs may block P2P.");
    });
  });

  peer.on("error", (err) => {
    if (err.type === "peer-unavailable") {
      handlers.onError?.(`Room "${roomCode}" not found. Check the code and try again.`);
    } else {
      handlers.onError?.(`P2P error: ${err.message || err.type || "connection failed"}`);
    }
  });

  return {
    sendToHost(payload) {
      if (conn && conn.open) {
        conn.send(payload);
      }
    },
    close() {
      try {
        conn?.close();
      } catch {
        // Ignore
      }
      try {
        peer.destroy();
      } catch {
        // Ignore
      }
    },
  };
}
