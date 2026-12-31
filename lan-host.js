#!/usr/bin/env node
// Zero-dependency Node.js HTTP + WebSocket server for Tractor Online
// Works both as an offline LAN host (node lan-host.js) and as a public Render web service (PORT env var).

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const VERSION = JSON.parse(fs.readFileSync(path.join(__dirname, "package.json"), "utf8")).version;

const PORT = Number(process.env.PORT || 8080);
const HOST = "0.0.0.0";

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

// ==================== MINIMAL RFC 6455 WEBSOCKET ====================
const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

function encodeWsFrame(opcode, payloadBuf) {
  const len = payloadBuf.length;
  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x80 | opcode;
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payloadBuf]);
}

function attachWebSocket(socket, head) {
  let buffer = head && head.length ? Buffer.from(head) : Buffer.alloc(0);
  let closed = false;
  let closeEmitted = false;
  const listeners = { message: [], close: [] };

  const emitClose = () => {
    if (closeEmitted) return;
    closeEmitted = true;
    closed = true;
    for (const fn of listeners.close) fn();
  };

  const ws = {
    sendJson(obj) {
      if (closed || socket.destroyed) return;
      try {
        const buf = Buffer.from(JSON.stringify(obj), "utf8");
        socket.write(encodeWsFrame(0x1, buf));
      } catch {
        // Ignore broken pipe
      }
    },
    ping() {
      if (closed || socket.destroyed) return;
      try {
        socket.write(encodeWsFrame(0x9, Buffer.alloc(0)));
      } catch {
        // Ignore
      }
    },
    terminate() {
      closed = true;
      try { socket.destroy(); } catch {}
      emitClose();
    },
    close() {
      if (!closed) {
        closed = true;
        try {
          socket.write(encodeWsFrame(0x8, Buffer.alloc(0)));
        } catch {
          // Ignore
        }
        socket.end();
      }
      emitClose();
    },
    on(event, fn) {
      if (listeners[event]) listeners[event].push(fn);
    },
  };

  const processBuffer = () => {
    while (buffer.length >= 2) {
      const firstByte = buffer[0];
      const secondByte = buffer[1];
      const opcode = firstByte & 0x0f;
      const masked = (secondByte & 0x80) !== 0;
      let payloadLen = secondByte & 0x7f;
      let offset = 2;

      if (payloadLen === 126) {
        if (buffer.length < 4) return;
        payloadLen = buffer.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (buffer.length < 10) return;
        payloadLen = Number(buffer.readBigUInt64BE(2));
        offset = 10;
      }

      const maskLen = masked ? 4 : 0;
      if (buffer.length < offset + maskLen + payloadLen) return;

      const maskKey = masked ? buffer.subarray(offset, offset + 4) : null;
      offset += maskLen;
      const payload = Buffer.from(buffer.subarray(offset, offset + payloadLen));
      buffer = buffer.subarray(offset + payloadLen);

      if (masked && maskKey) {
        for (let i = 0; i < payload.length; i++) {
          payload[i] ^= maskKey[i % 4];
        }
      }

      if (opcode === 0x8) {
        ws.close();
        return;
      } else if (opcode === 0x9) {
        // Ping -> Pong
        try {
          socket.write(encodeWsFrame(0xa, payload));
        } catch {
          // Ignore
        }
      } else if (opcode === 0xa) {
        ws.alive = true;
      } else if (opcode === 0x1) {
        const text = payload.toString("utf8");
        for (const fn of listeners.message) fn(text);
      }
    }
  };

  socket.on("data", (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    processBuffer();
  });
  if (buffer.length > 0) queueMicrotask(processBuffer);
  socket.on("close", emitClose);
  socket.on("error", emitClose);
  socket.on("end", emitClose);
  ws.alive = true;
  return ws;
}

// ==================== ROOM RELAY ====================
// rooms: Map<roomCode, { hostWs, guests: Map<clientId, ws> }>
const rooms = new Map();

function handleWsConnection(ws) {
  let role = null; // "host" | "guest"
  let myRoomCode = null;
  let myClientId = null;

  ws.on("message", (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }

    if (msg.type === "ws-ping") {
      ws.sendJson({ type: "ws-pong", t: msg.t || Date.now() });
      return;
    }

    if (msg.type === "ws-register-host") {
      const code = String(msg.roomCode || "").trim().toUpperCase();
      if (!code) return;
      const existing = rooms.get(code);
      role = "host";
      myRoomCode = code;
      if (existing) {
        if (existing.graceTimer) {
          clearTimeout(existing.graceTimer);
          existing.graceTimer = null;
        }
        const previous = existing.hostWs;
        existing.hostWs = ws;
        existing.hostMissing = false;
        ws.sendJson({ type: "ws-host-ready", roomCode: code, resumed: true });
        for (const id of existing.guests.keys()) {
          ws.sendJson({ type: "ws-guest-connected", clientId: id });
        }
        for (const gws of existing.guests.values()) {
          gws.sendJson({ type: "ws-host-reconnected" });
        }
        if (previous && previous !== ws) {
          try { previous.close(); } catch {}
        }
        return;
      }
      rooms.set(code, { hostWs: ws, guests: new Map(), hostMissing: false, graceTimer: null });
      ws.sendJson({ type: "ws-host-ready", roomCode: code });
      return;
    }

    if (msg.type === "ws-join-room") {
      const code = String(msg.roomCode || "").trim().toUpperCase();
      const clientId = String(msg.clientId || crypto.randomUUID());
      const room = rooms.get(code);
      if (!room) {
        ws.sendJson({ type: "ws-error", message: `Room "${code}" not found.` });
        return;
      }
      role = "guest";
      myRoomCode = code;
      myClientId = clientId;
      const previousGuest = room.guests.get(clientId);
      room.guests.set(clientId, ws);
      if (previousGuest && previousGuest !== ws) {
        try { previousGuest.close(); } catch {}
      }
      ws.sendJson({ type: "ws-joined", roomCode: code, clientId });
      room.hostWs.sendJson({ type: "ws-guest-connected", clientId });
      return;
    }

    if (msg.type === "ws-to-guest" && role === "host" && myRoomCode) {
      const room = rooms.get(myRoomCode);
      if (!room) return;
      const gws = room.guests.get(msg.clientId);
      if (gws) {
        gws.sendJson({ type: "ws-from-host", payload: msg.payload });
      }
      return;
    }

    if (msg.type === "ws-to-host" && role === "guest" && myRoomCode) {
      const room = rooms.get(myRoomCode);
      if (!room) return;
      room.hostWs.sendJson({
        type: "ws-from-guest",
        clientId: myClientId,
        payload: msg.payload,
      });
    }
  });

  ws.on("close", () => {
    if (!myRoomCode) return;
    const room = rooms.get(myRoomCode);
    if (!room) return;

    if (role === "host" && room.hostWs === ws) {
      room.hostMissing = true;
      for (const gws of room.guests.values()) {
        gws.sendJson({ type: "ws-host-reconnecting" });
      }
      if (room.graceTimer) clearTimeout(room.graceTimer);
      const code = myRoomCode;
      room.graceTimer = setTimeout(() => {
        const current = rooms.get(code);
        if (!current || !current.hostMissing) return;
        for (const gws of current.guests.values()) {
          gws.sendJson({ type: "ws-host-disconnected" });
        }
        rooms.delete(code);
      }, 45000);
      if (room.graceTimer.unref) room.graceTimer.unref();
    } else if (role === "guest" && myClientId) {
      if (room.guests.get(myClientId) === ws) {
        room.guests.delete(myClientId);
        room.hostWs.sendJson({ type: "ws-guest-disconnected", clientId: myClientId });
      }
    }
  });
}

// ==================== HTTP SERVER ====================
const server = http.createServer((req, res) => {
  const urlObj = new URL(req.url || "/", "http://localhost");
  const pathname = urlObj.pathname;

  if (pathname === "/healthz" || pathname === "/health") {
    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
    res.end(JSON.stringify({ status: "ok", version: VERSION, rooms: rooms.size }));
    return;
  }

  if (pathname === "/__lan_mode" || pathname === "/__ws_mode") {
    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
    res.end(JSON.stringify({ lan: true, ws: true }));
    return;
  }

  // Static files
  let relPath = pathname === "/" ? "/index.html" : pathname;
  try {
    relPath = decodeURIComponent(relPath);
  } catch {
    res.writeHead(400);
    res.end("Bad Request");
    return;
  }
  const publicFiles = ["index.html", "styles.css", "app.js", "engine.js", "seats.js", "transport.js", "ice-config.js", "ai.js", "ai-worker.js", "vendor/peerjs.min.js"];
  const requested = relPath.startsWith("/") ? relPath.slice(1) : "";
  if (!publicFiles.includes(requested)) {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Not Found");
    return;
  }
  const filePath = path.join(__dirname, requested);

  fs.stat(filePath, (err, stats) => {
    if (err || !stats.isFile()) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Not Found");
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    const mime = MIME_TYPES[ext] || "application/octet-stream";
    res.writeHead(200, { "Content-Type": mime, "Cache-Control": "no-cache" });
    fs.createReadStream(filePath).pipe(res);
  });
});

server.on("upgrade", (req, socket, head) => {
  const key = req.headers["sec-websocket-key"];
  if (!key) {
    socket.destroy();
    return;
  }
  const accept = crypto.createHash("sha1").update(key + WS_GUID).digest("base64");
  socket.write(
    [
      "HTTP/1.1 101 Switching Protocols",
      "Upgrade: websocket",
      "Connection: Upgrade",
      `Sec-WebSocket-Accept: ${accept}`,
      "",
      "",
    ].join("\r\n")
  );
  const ws = attachWebSocket(socket, head);
  handleWsConnection(ws);
});

function getLocalUrls(port) {
  const urls = [`http://localhost:${port}`];
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if (net.family === "IPv4" && !net.internal) {
        urls.push(`http://${net.address}:${port}`);
      }
    }
  }
  return urls;
}

const heartbeat = setInterval(() => {
  for (const room of rooms.values()) {
    const sockets = [room.hostWs, ...room.guests.values()];
    for (const sock of sockets) {
      if (!sock) continue;
      if (sock.alive === false) {
        sock.terminate();
        continue;
      }
      sock.alive = false;
      sock.ping();
    }
  }
}, 25000);
if (heartbeat.unref) heartbeat.unref();

server.listen(PORT, HOST, () => {
  console.log("Tractor Online / LAN Host running!");
  for (const u of getLocalUrls(PORT)) {
    console.log(`  -> ${u}`);
  }
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    server.close(() => process.exit(0));
    server.closeAllConnections();
    setTimeout(() => process.exit(0), 1000).unref();
  });
}
