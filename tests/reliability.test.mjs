import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import fs from "node:fs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(__dirname, "..");
const TEST_PORT = 18941;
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

const app = fs.readFileSync(path.join(root, "app.js"), "utf8");
assert.ok(app.includes("stateVersion"), "state snapshots carry a version");
assert.ok(app.includes("btn-resync"), "Resync button is present");
assert.ok(app.includes("HUMAN_TURN_MS"), "human turn watchdog is configured");
assert.ok(app.includes("new Worker"), "host watchdog uses a worker so background tabs keep ticking");
const transport = fs.readFileSync(path.join(root, "transport.js"), "utf8");
assert.ok(transport.includes("HEARTBEAT_MS = 25000"), "heartbeat interval is 25s");
assert.ok(transport.includes("ice-config.js"), "PeerJS config comes from ice-config.js");
const ice = fs.readFileSync(path.join(root, "ice-config.js"), "utf8");
assert.ok(ice.includes("ICE_SERVERS"), "ice-config.js exports ICE servers");
assert.ok(ice.includes("ICE_SERVERS = []"), "TURN is not configured yet");

const proc = spawn(process.execPath, [path.join(root, "lan-host.js")], {
  env: { ...process.env, PORT: String(TEST_PORT) },
  stdio: ["ignore", "pipe", "pipe"],
});

try {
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

  const health = await (await fetch(`${BASE_URL}/healthz`)).json();
  assert.equal(health.version, "1.0.1", "/healthz reports 1.0.1");

  const iceRes = await fetch(`${BASE_URL}/ice-config.js`);
  assert.equal(iceRes.status, 200, "ice-config.js is served");

  const host = await openWs(WS_URL);
  host.send(JSON.stringify({ type: "ws-register-host", roomCode: "REL1" }));
  await waitForMsg(host, (m) => m.type === "ws-host-ready");

  host.send(JSON.stringify({ type: "ws-ping", t: 1 }));
  const pong = await waitForMsg(host, (m) => m.type === "ws-pong");
  assert.equal(pong.t, 1, "application ping is answered");

  const guest = await openWs(WS_URL);
  guest.send(JSON.stringify({ type: "ws-join-room", roomCode: "REL1", clientId: "guest-stable" }));
  await waitForMsg(guest, (m) => m.type === "ws-joined");
  await waitForMsg(host, (m) => m.type === "ws-guest-connected" && m.clientId === "guest-stable");

  // Host drops. Guest should be told the host is reconnecting, not that the room ended.
  const reconnecting = waitForMsg(guest, (m) => m.type === "ws-host-reconnecting");
  host.close();
  await reconnecting;

  const host2 = await openWs(WS_URL);
  const resumed = waitForMsg(host2, (m) => m.type === "ws-host-ready" && m.resumed);
  const guestBack = waitForMsg(guest, (m) => m.type === "ws-host-reconnected");
  host2.send(JSON.stringify({ type: "ws-register-host", roomCode: "REL1" }));
  await resumed;
  await guestBack;

  // Guest can still talk to the resumed host.
  const fromGuest = waitForMsg(host2, (m) => m.type === "ws-from-guest" && m.payload?.type === "resync");
  guest.send(JSON.stringify({ type: "ws-to-host", payload: { type: "resync" } }));
  await fromGuest;

  // Guest reconnects with the same id mid-session. The old socket closing must not mark them gone.
  let spuriousDisconnect = false;
  host2.addEventListener("message", (ev) => {
    const m = JSON.parse(ev.data);
    if (m.type === "ws-guest-disconnected" && m.clientId === "guest-stable") spuriousDisconnect = true;
  });
  const guest2 = await openWs(WS_URL);
  guest2.send(JSON.stringify({ type: "ws-join-room", roomCode: "REL1", clientId: "guest-stable" }));
  await waitForMsg(guest2, (m) => m.type === "ws-joined");
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(spuriousDisconnect, false, "replacing a guest socket does not report a disconnect");

  const again = waitForMsg(host2, (m) => m.type === "ws-from-guest" && m.payload?.n === 2);
  guest2.send(JSON.stringify({ type: "ws-to-host", payload: { n: 2 } }));
  await again;

  guest.close();
  guest2.close();
  host2.close();
  console.log("reliability tests passed");
} finally {
  proc.kill("SIGTERM");
}
