import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const serverPath = path.join(__dirname, "..", "lan-host.js");
const TEST_PORT = 18923;
const BASE_URL = `http://127.0.0.1:${TEST_PORT}`;
const WS_URL = `ws://127.0.0.1:${TEST_PORT}/ws`;

function waitForMsg(ws, predicate, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error("Timed out waiting for WebSocket message"));
    }, timeoutMs);
    const onMsg = (ev) => {
      const data = JSON.parse(ev.data);
      if (predicate(data)) {
        cleanup();
        resolve(data);
      }
    };
    const cleanup = () => {
      clearTimeout(timer);
      ws.removeEventListener("message", onMsg);
    };
    ws.addEventListener("message", onMsg);
  });
}

function openWs(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    ws.addEventListener("open", () => resolve(ws), { once: true });
    ws.addEventListener("error", (err) => reject(err), { once: true });
  });
}

const proc = spawn(process.execPath, [serverPath], {
  env: { ...process.env, PORT: String(TEST_PORT) },
  stdio: ["ignore", "pipe", "pipe"],
});

try {
  // Wait for server startup line
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Server failed to start")), 5000);
    proc.stdout.on("data", (chunk) => {
      if (chunk.toString().includes(`:${TEST_PORT}`)) {
        clearTimeout(timer);
        resolve();
      }
    });
    proc.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`Server exited early with code ${code}`));
    });
  });

  // 1. Check HTTP routes (/healthz, /__lan_mode, /, /vendor/peerjs.min.js)
  const healthRes = await fetch(`${BASE_URL}/healthz`);
  assert.equal(healthRes.status, 200, "/healthz returns 200");
  const healthJson = await healthRes.json();
  assert.equal(healthJson.status, "ok", "/healthz status is ok");

  const lanRes = await fetch(`${BASE_URL}/__lan_mode`);
  assert.equal(lanRes.status, 200, "/__lan_mode returns 200");
  const lanJson = await lanRes.json();
  assert.equal(lanJson.lan, true, "/__lan_mode lan=true");

  const indexRes = await fetch(`${BASE_URL}/`);
  assert.equal(indexRes.status, 200, "/ serves index.html");
  const indexText = await indexRes.text();
  assert.ok(indexText.includes("Tractor Online"), "index.html contains title");

  const peerRes = await fetch(`${BASE_URL}/vendor/peerjs.min.js`);
  assert.equal(peerRes.status, 200, "vendored peerjs.min.js served locally");

  // 2. Two WebSocket clients: Host registers room, Guest joins, bidirectional messages, disconnect + rejoin, host disconnect
  const hostWs = await openWs(WS_URL);
  const hostReadyP = waitForMsg(hostWs, (m) => m.type === "ws-host-ready");
  hostWs.send(JSON.stringify({ type: "ws-register-host", roomCode: "LAN123" }));
  const hostReady = await hostReadyP;
  assert.equal(hostReady.roomCode, "LAN123", "Host registered LAN123");

  const guestWs = await openWs(WS_URL);
  const guestJoinedP = waitForMsg(guestWs, (m) => m.type === "ws-joined");
  const hostSawGuestP = waitForMsg(hostWs, (m) => m.type === "ws-guest-connected");
  guestWs.send(JSON.stringify({ type: "ws-join-room", roomCode: "LAN123", clientId: "alice-1" }));
  await Promise.all([guestJoinedP, hostSawGuestP]);

  // Guest -> Host intent
  const hostGotMsgP = waitForMsg(hostWs, (m) => m.type === "ws-from-guest");
  guestWs.send(JSON.stringify({ type: "ws-to-host", payload: { type: "join", name: "Alice" } }));
  const hostGotMsg = await hostGotMsgP;
  assert.equal(hostGotMsg.clientId, "alice-1");
  assert.equal(hostGotMsg.payload.name, "Alice");

  // Host -> Guest state
  const guestGotMsgP = waitForMsg(guestWs, (m) => m.type === "ws-from-host");
  hostWs.send(JSON.stringify({ type: "ws-to-guest", clientId: "alice-1", payload: { type: "state", state: { mySeat: 1 } } }));
  const guestGotMsg = await guestGotMsgP;
  assert.equal(guestGotMsg.payload.state.mySeat, 1);

  // Guest disconnect -> Host notified
  const hostSawDiscP = waitForMsg(hostWs, (m) => m.type === "ws-guest-disconnected");
  guestWs.close();
  const disc = await hostSawDiscP;
  assert.equal(disc.clientId, "alice-1", "Host notified on guest disconnect");

  // Guest rejoins -> Host notified
  const guestWs2 = await openWs(WS_URL);
  const hostSawRejoinP = waitForMsg(hostWs, (m) => m.type === "ws-guest-connected" && m.clientId === "alice-2");
  guestWs2.send(JSON.stringify({ type: "ws-join-room", roomCode: "LAN123", clientId: "alice-2" }));
  await hostSawRejoinP;

  // Host disconnects -> Guest notified
  const guestSawHostDropP = waitForMsg(guestWs2, (m) => m.type === "ws-host-reconnecting");
  hostWs.close();
  await guestSawHostDropP;
  guestWs2.close();

  console.log("LAN/RENDER WEBSOCKET E2E TESTS PASSED: HTTP routes, PORT env, healthz, 2-client relay, disconnect, rejoin, host-drop!");
} finally {
  proc.kill("SIGTERM");
}
