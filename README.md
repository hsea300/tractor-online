# Tractor Online (拖拉机 · Sheng Ji / 升级)

Play **Tractor (Sheng Ji)** online or completely offline on a local network with **4, 6, 8, 10, or 12 players** (2 to 6 decks) and AI bots to fill any empty or disconnected seats.

- **Live Online Version (GitHub Pages, P2P):** https://hsea300.github.io/tractor-online/
- **Live WebSocket Server (Render):** https://tractor-online-sayy.onrender.com
- **Zero-dependency Offline LAN & Cloud Server:** `node lan-host.js`
- **Deploy Your Own Public WebSocket Server on Render (Free Tier):**

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/hsea300/tractor-online)

> **Render Free Tier Note:** Free Render web services automatically spin down after ~15 minutes of inactivity and may take 30–60 seconds to wake up on the first page load.

---

## Deployment

### GitHub Pages (static P2P hosting)
The current site is https://hsea300.github.io/tractor-online/, deployed automatically when the main branch changes. To deploy your own copy:

1. Fork this repository and keep the fork public (or use a GitHub plan that supports Pages for private repositories).
2. Open **Settings → Pages** and select **Deploy from a branch**.
3. Select the **main** branch and **/(root)** folder, then click **Save**.

No build step is required; GitHub Pages serves the static files and the vendored PeerJS library directly.

#### How to play
1. Open https://hsea300.github.io/tractor-online/ in any desktop or mobile browser.
2. Enter your name, pick a player count (**4, 6, 8, 10, or 12**), and click **Create Room**.
3. Click **Copy Invite Link** (or share the 6-character room code) with friends.
4. Click **Start Game (Fill Empty with AI)** whenever you're ready.

*Architecture:* Uses vendored PeerJS (WebRTC) with the public PeerJS signaling broker. The host's browser is authoritative (runs the game engine, validates all moves, runs AI, and sends each player only their own hand plus public state).

*Network limitation:* Some strict corporate/school firewalls or symmetric NATs may block peer-to-peer WebRTC connections. If P2P is blocked on your network, use **Offline LAN Mode** or **Deploy to Render** below (both use standard WebSockets over HTTP/HTTPS).

---

### Offline LAN Mode (No Internet Required)
Works completely offline with **zero npm dependencies** and **no CDN** (all assets are vendored locally).

#### Windows Instructions
1. Install **Node.js (LTS)** from https://nodejs.org/ (version 18 or newer).
2. Download or clone this repository and open **Command Prompt** or **PowerShell** inside the `tractor-online` folder.
3. Run:
   ```powershell
   node lan-host.js
   ```
4. When the **Windows Defender Firewall** prompt appears, allow Node.js on **Private networks** so other devices on your Wi-Fi/LAN can connect.
5. The terminal prints your local network URL (for example, `http://192.168.1.42:8080`). Share that URL with everyone on the same Wi-Fi/LAN—anyone can open it in their phone or desktop browser, create a room, and join!

#### macOS / Linux Instructions
```bash
node lan-host.js
# Optional custom port:
PORT=3000 node lan-host.js
```

When opened from `lan-host.js`, the browser automatically detects **LAN / WebSocket Server** mode and routes room messages over WebSocket instead of PeerJS.

---

### Render
The current Render service is https://tractor-online-sayy.onrender.com and automatically redeploys when the main branch changes.
Click the **Deploy to Render** button above (powered by `render.yaml`). You can also create a Blueprint in Render and select this repository. `lan-host.js` automatically binds `0.0.0.0`, respects `process.env.PORT`, exposes `/healthz`, and the browser client automatically uses `wss://` over HTTPS behind Render's TLS proxy.

### Docker
Build and run the container locally:

```bash
docker build -t tractor-online .
docker run --rm -p 8080:8080 tractor-online
```

Open http://localhost:8080, or use the host machine's LAN IP address from another device. To use a different host port, change the first port number (for example, `-p 3000:8080`). The container serves the same WebSocket-based game as the LAN and Render deployments.

### Development and checks
The server requires Node.js 18 or newer. The test suite uses the built-in WebSocket client and runs on Node.js 22 or newer.

```bash
npm start
npm test
```

No `npm install` is needed because the project has no dependencies. GitHub Actions runs the tests on every push. Downloadable release archives are available from [Releases](https://github.com/hsea300/tractor-online/releases).

---

## Rules & Multi-Deck Configuration

Two teams alternate around the table (**Team A**: odd-numbered seats 1, 3, 5…; **Team B**: even-numbered seats 2, 4, 6…). Decks = `players / 2`:

| Players | Decks | Total Cards | Hand Size | Kitty | Total Points | Take-Over Threshold | Level Step |
|--------:|------:|------------:|----------:|------:|-------------:|--------------------:|-----------:|
| 4 | 2 | 108 | 25 | 8 | 200 | 80 | 40 |
| 6 | 3 | 162 | 26 | 6 | 300 | 120 | 60 |
| 8 | 4 | 216 | 26 | 8 | 400 | 160 | 80 |
| 10 | 5 | 270 | 26 | 10 | 500 | 200 | 100 |
| 12 | 6 | 324 | 26 | 12 | 600 | 240 | 120 |

### Highlights & Rule Simplifications
- **Trump Hierarchy:** Big Joker > Small Joker > Trump-suit trump-rank > Off-suit trump-rank (ties go to first played) > Trump suit A down to 3. Off-suit trump-rank cards belong to the Trump suit.
- **Declaring Trump:** Show a trump-rank card (single) or overcall with a pair of trump-rank cards, Small Joker pair (No-Trump), or Big Joker pair (No-Trump). If no one declares, the top non-joker card of the kitty is flipped.
- **Pairs & Tractors:** A pair is always **2 identical cards**. A tractor is 2+ consecutive pairs in the same effective suit, bridging gaps left by the trump rank (e.g. 4-4-6-6 when 5 is trump). Followers must follow suit and match pairs/tractors if held; void players may ruff with trumps of the exact same format.
- **Choosing teams & moving seats:** In the lobby or between hands, the host can drag a player to another seat, or click/tap a player and then another seat to swap them. **Shuffle seats** randomizes the seating. Guests can click an open or AI seat to move there unless the host enables **Lock seats**. Team A is always the displayed odd-numbered seats (1, 3, 5…) and Team B the even-numbered seats (2, 4, 6…). Levels and the next dealer stay with their seats: a player who moves to the other team takes on that team's level.
- **Freezes, reconnects, and resync:** WebSocket clients send a heartbeat about every 25 seconds and reconnect on their own. The host keeps the room for about 45 seconds if its connection drops. Every state update is a full snapshot with an increasing version, and guests ask for a fresh snapshot about every 12 seconds, or when you press **Resync**. If a human seat does not act for 60 seconds, the host plays that turn with AI and shows a countdown. If the host has not confirmed trump within 45 seconds, trump is confirmed automatically. A background host tab still advances AI turns, because the host timer runs in a worker.
- **TURN:** PeerJS ICE servers are read from `ice-config.js`. The list is empty for now, so PeerJS uses its default STUN servers.
- **AI difficulty:** The host chooses Easy, Normal, Hard, or Impossible (sees all cards) as the default for AI seats, in the lobby or between hands, and can override each AI seat. Easy is legal but weak. Normal is the standard AI. Hard counts cards and plays for points. Impossible sees every hand and the kitty and searches for the best team result. A disconnected human is played by the room default.
- **Disconnects & Rejoining:** If a player drops mid-game, AI automatically takes over their seat so the game never stalls. They can rejoin the same room using their exact previous name to reclaim their seat.
- **Simplifications:**
  - Multi-unit **Throws (甩牌)** are omitted to keep multi-player turns clear and unambiguous.
  - Attackers' last-trick **kitty bonus** multiplies buried kitty points by `2 × winning card count` (Single ×2, Pair ×4, 2-Tractor ×8).

---

## Running Tests
```bash
npm test
```
Runs both the multi-deck engine unit + simulation suite (4–12 players) and the LAN/Render WebSocket end-to-end test.
