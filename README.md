# BSV Quake Arena

Browser Quake III deathmatch with Bitcoin SV SPV buy-ins. A player unlocks a WIF in the browser, signs a server challenge, pays a buy-in as a BRC-62 BEEF package, and the dedicated server — not the browser — accounts for frags. Cashing out, disconnecting, or timing out settles the session once and returns a payout transaction.

## Why this engine

Two browser stacks were evaluated in this environment:

- [inolen/quakejs](https://github.com/inolen/quakejs) still ships 2014 JavaScript binaries, but `quakejs-files@0.0.3` is gone from npm and both `quakejs.com` and `content.quakejs.com` returned HTTP 522.
- [lklacar/q3js](https://github.com/lklacar/q3js) is the current ioquake3 WebAssembly project, but its client, gateway, and website are proprietary, and it expects retail `pak0.pk3`–`pak8.pk3`.

This prototype builds upstream [ioquake3](https://github.com/ioquake/ioq3) instead: a native dedicated server, an Emscripten/WebAssembly client, and a WebSocket-to-UDP gateway that speaks the Emscripten datagram framing. Game data is the freely downloadable Quake III demo `pak0.pk3` plus the 1.32 point-release `pak1.pk3`–`pak8.pk3`. OpenArena 0.8.8 is the fallback if those demo files are absent.

## Architecture

```text
Browser
  WIF wallet + HUD
  ioquake3.wasm  --WebSocket-->  gateway :27960
                                   |
                                   v
                              ioq3ded UDP :27960
                                   |
                                   v
                         games.log kill / disconnect

Arena HTTP :8080
  challenge auth, BEEF buy-in, session ledger (SQLite)
  local SPV chain  or  WhatsOnChain + ARC
```

1. The browser generates or imports a WIF with `@bsv/sdk` and stores it in `localStorage`.
2. The server issues a nonce. The player signs `q3-bsv-arena:<nonce>` with that WIF. The session payout address is taken from the verified public key.
3. The client builds a buy-in transaction paying the escrow address and submits it as BEEF, including parent transactions and merkle paths.
4. The server verifies the BEEF with `Transaction.verify` and a `ChainTracker` (`WhatsOnChain` on testnet/mainnet, or the local mock tracker).
5. The dedicated server writes `Kill:` and `ClientDisconnect:` lines. Only those lines change session balances.
6. A frag moves `FRAG_BOUNTY_SATS` from the victim to the killer, clamped at zero. Suicides and world kills move nothing. A player who hits zero is kicked and must buy in again.
7. Cash Out, disconnect, or process restart settles an active session once. The escrow key pays the remaining balance to the authenticated address and stores the payout txid and BEEF.

## SPV / BEEF flow

Local mode (`NETWORK_MODE=local`, the default) runs a clearly labeled simulated chain:

- A treasury funds player addresses from a local faucet.
- Each accepted transaction is mined into a block and given a merkle path.
- Buy-ins and payouts are verified with the same `Beef` / `ChainTracker` path used on a live network.
- No real satoshis move.

Live mode uses `@bsv/sdk` `WhatsOnChain` as the chain tracker and broadcasts through ARC when `ARC_URL` is set, otherwise WhatsOnChain.

## Environment

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `8080` | Lobby, API, assets, and WASM client |
| `NETWORK_MODE` | `local` | `local`, `test`, or `main` |
| `SERVER_WIF` | generated | Escrow hot-wallet WIF. Required for a persistent live escrow. |
| `BUY_IN_SATS` | `1000` | Buy-in credited to the session |
| `FRAG_BOUNTY_SATS` | `100` | Sats moved on a paid-player frag |
| `FAUCET_SATS` | `20000` | Local faucet grant |
| `TX_FEE_SATS` | `50` | Fixed fee used by local transactions |
| `ARC_URL` | empty | Optional ARC endpoint for live broadcast |
| `ARC_API_KEY` | empty | Optional ARC key |
| `GAME_UDP_PORT` | `27960` | Dedicated server UDP port |
| `GAME_WS_PORT` | `27960` | Browser WebSocket gateway |
| `RCON_PASSWORD` | `arena-rcon` | Used to kick a zero-balance player |
| `MAP_NAME` | `q3dm1` or `aggressor` | Override the arena map |
| `BOT_MINPLAYERS` | `3` | Fill the arena with bots. Bot frags do not move satoshis. |
| `JOIN_TIMEOUT_MS` | `120000` | Settle a buy-in that never reaches the dedicated server. |

The escrow WIF, when generated locally, is stored in SQLite under `data/arena.sqlite`. Treat that file as a hot wallet.

## Run locally

Needs Node 22+, a C toolchain, CMake, and (to rebuild the browser client) the Emscripten SDK.

```bash
npm install
npm run setup
npm test
npm start
```

Open [http://127.0.0.1:8080](http://127.0.0.1:8080).

1. Generate a WIF.
2. Click **Local faucet**.
3. Click **Sign, pay buy-in, enter arena**.
4. Play. The HUD shows the address, session sats, kills/deaths, and the payout log. Press Esc to release the mouse, then use the HUD.
5. Click **Cash Out & Exit**. The returned payout BEEF is checked against the chain tracker before the HUD reports it verified.

The browser client needs WebGL 2. On this VM, Chrome's default SwiftShader Vulkan backend loses the context on the first `drawElements` call. Launch Chrome with `--use-gl=angle --use-angle=gl` so it uses the Mesa llvmpipe backend, which renders the arena.

`npm run setup` downloads the demo and point-release pk3 files into `data/` (gitignored) and copies the engine binaries into `engine/`.

## Tests

`npm test` covers:

- WIF challenge authentication and replay rejection
- BEEF SPV verification, including a tampered package
- frag bounty math, zero clamp, and suicide/world kills
- idempotent exit payouts and SPV verification of the payout BEEF

## Limits

This is a prototype hot-wallet arena. Local mode is the supported way to exercise the full flow without funding a wallet. Live mode expects the escrow WIF to already hold spendable outputs, and WhatsOnChain proof attachment is best-effort until a payout parent is confirmed. Game assets are downloaded at setup time and are not committed. The demo `pak0.pk3` is mounted as `baseq3`, so the client writes a local `q3key` that only passes the engine charset check and skips the CD-key screen. Bot frags do not move satoshis; only a kill between two paid sessions does.
