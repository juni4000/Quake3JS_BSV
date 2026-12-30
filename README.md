# BSV Quake Arena

Browser Quake III deathmatch with Bitcoin SV SPV buy-ins, an on-chain server lobby, and three game modes. A player unlocks a WIF in the browser, signs a server challenge, and the dedicated server — not the browser — accounts for frags. Cashing out, disconnecting, tab close, or timing out settles the session once.

## Why this engine

Two browser stacks were evaluated in this environment:

- [inolen/quakejs](https://github.com/inolen/quakejs) still ships 2014 JavaScript binaries, but `quakejs-files@0.0.3` is gone from npm and both `quakejs.com` and `content.quakejs.com` returned HTTP 522.
- [lklacar/q3js](https://github.com/lklacar/q3js) is the current ioquake3 WebAssembly project, but its client, gateway, and website are proprietary, and it expects retail `pak0.pk3`–`pak8.pk3`.

This prototype builds upstream [ioquake3](https://github.com/ioquake/ioq3) instead: a native dedicated server, an Emscripten/WebAssembly client, and a WebSocket-to-UDP gateway that speaks the Emscripten datagram framing. Game data is the free OpenArena 0.8.8 set (GPL-2.0-or-later) plus the original Clawspan map. The Quake III demo paks remain an optional legacy fallback when `USE_Q3_DEMO=1` and OpenArena is absent; those demo files are non-commercial.

## Architecture

```text
Browser
  WIF wallet + HUD + on-chain server browser
  ioquake3.wasm  --WebSocket-->  gateway :27960
                                   |
                                   v
                              ioq3ded UDP :27960
                                   |
                                   v
                         games.log kill / disconnect

Arena HTTP :8080
  /status, signed handshake, challenge auth, BEEF buy-in
  session ledger (SQLite)
  local SPV chain  or  WhatsOnChain + ARC
  Q3BSV_LOBBY_V1 announcements to LOBBY_REGISTRY_ADDRESS
```

1. The browser generates or imports a WIF with `@bsv/sdk` and stores it in `localStorage`.
2. The lobby loads verified `Q3BSV_LOBBY_V1` announcements, then fetches each server's `/status` for players, ping, and map.
3. The client checks a signed handshake (`serverPubKey`, `buildHash`, `mode`) against the selected lobby record.
4. The server issues a nonce. The player signs `q3-bsv-arena:<nonce>` with that WIF. The session payout address is taken from the verified public key.
5. PvP clients build a buy-in transaction paying the escrow address and submit it as BEEF. Faucet and free modes skip the buy-in unless a faucet anti-spam fee is configured.
6. The server verifies the BEEF with `Transaction.verify` and a `ChainTracker` (`WhatsOnChain` on testnet/mainnet, or the local mock tracker). Live parent lookups attach WhatsOnChain BUMP merkle proofs; an unconfirmed parent is walked back to a confirmed ancestor within a bounded depth.
7. The dedicated server writes `Kill:` and `ClientDisconnect:` lines. Only those lines change session balances. Stock ioquake3 `ClientUserinfoChanged` logs a fixed configstring and does not include custom keys such as `bsvticket`, so the arena reads the connecting client's full userinfo with local `rcon dumpuser` and binds the slot only when the Quake name and `bsvticket` match the session bind ticket. The bind ticket is distinct from the cash-out `connectToken`.
8. Cash Out, disconnect, page hide, timeout, or process restart settles an active session once.

## Game modes

Set `GAME_MODE=pvp|faucet|free`. The mode is written into the on-chain lobby announcement, `/status`, the lobby UI, and the in-game HUD.

| Mode | Buy-in | Frag accounting | Exit |
| --- | --- | --- | --- |
| `pvp` | `BUY_IN_SATS` required | A paid-player frag moves `FRAG_BOUNTY_SATS` from victim to killer, clamped at zero. Suicides and world kills move nothing. A player who hits zero is kicked. | Remaining session balance is paid to the authenticated address. |
| `faucet` | Zero, or optional `FAUCET_ANTISPAM_SATS` | Each eligible frag credits `FAUCET_FRAG_SATS` from the server pool. Bot frags pay only when `FAUCET_PAY_BOT_FRAGS=true`. Repeat kills on the same victim diminish (`5, 2, 1, …`) and stop after `FAUCET_SAME_VICTIM_MAX`. Session earnings stop at `FAUCET_SESSION_CAP_SATS`. | Pays pending micro-sats if the wallet is off cooldown, under the daily cap, and the pool stays above `FAUCET_POOL_FLOOR_SATS`. |
| `free` | None | HUD tracks kills/deaths only. | Session closes with zero payout. WIF identity is still bound. |

## On-chain lobby protocol (`Q3BSV_LOBBY_V1`)

On startup, config change, refresh interval, and graceful shutdown, the server broadcasts a mini-transaction. A healthy server re-announces on the refresh interval even when its config is unchanged, so the listing stays inside `LOBBY_TTL_MS`. Refresh does not publish a new announcement on every timer tick.

- one dust/small output to `LOBBY_REGISTRY_ADDRESS`
- one `OP_FALSE OP_RETURN` output with prefix `Q3BSV_LOBBY_V1` and compact JSON

Signed fields:

`name`, `wsUrl`, `httpUrl`, `mode` (`pvp` \| `faucet` \| `free`), `map`, `buyInSats`, `fragBountySats`, `maxPlayers`, `serverPubKey`, `buildHash`, `status` (`online` \| `offline`), `timestamp`, `signature`

The signature is produced by the server identity key over the canonical JSON of every field except `signature`. Readers reject unsigned, spoofed, expired, or future-dated announcements, keep the latest valid record per `serverPubKey`, and drop `offline` listings. `httpUrl` must be `http` or `https`, and `wsUrl` must be `ws` or `wss`. The browser renders announcement and remote `/status` fields as text and will only navigate to an `http`/`https` lobby URL.

Live mode broadcasts through ARC when `ARC_URL` is set, otherwise WhatsOnChain, and reads recent registry history from WhatsOnChain. Local SPV mode mines the same transaction format onto the in-process chain and reads it back with the same parser and verifier, so the server browser works without spending real satoshis.

## SPV / BEEF flow

Local mode (`NETWORK_MODE=local`, the default) runs a clearly labeled simulated chain:

- A treasury funds player addresses from a local faucet.
- Each accepted transaction is mined into a block and given a merkle path.
- Buy-ins, lobby announcements, and payouts are verified with the same `Beef` / `ChainTracker` path used on a live network.
- No real satoshis move.

Live mode uses `@bsv/sdk` `WhatsOnChain` as the chain tracker and broadcasts through ARC when `ARC_URL` is set, otherwise WhatsOnChain. Confirmed parents are loaded with `/tx/{txid}/proof/bump`. If a parent is still unconfirmed, the lookup walks inputs until a confirmed ancestor supplies a merkle path, then `assertBeefAncestry` and `Transaction.verify` stay strict.

## Connection and settlement review

Findings from the client ↔ WebSocket gateway ↔ `ioq3ded` lifecycle, and the fixes now in tree:

| Finding | Risk | Fix |
| --- | --- | --- |
| Challenge consume was check-then-update | Two concurrent requests could reuse one nonce | Consume is a single SQLite transaction with `used = 0` |
| Expired challenges stayed in the table and `/api/auth` burned the nonce needed for buy-in | Replay windows and broken login | TTL is enforced, old rows are deleted, `/api/auth` now returns a single-use `authToken` |
| Session handles were short and unbound to the WIF identity | Another client could join with a stolen/guessed handle and inherit the paid slot | Handles are 64-bit random, join returns a bind ticket and a separate cash-out `connectToken`, and the slot binds only when local `rcon dumpuser` shows the matching name and `bsvticket` |
| Unauthenticated humans could occupy arena slots | Griefing and slot theft | Only engine bots identified by the dedicated-server log are exempt. Humans, including clients that put `skill` in userinfo, are kicked after `BIND_GRACE_MS` if the bind ticket does not match |
| Browser clients could send `rcon` through the WebSocket gateway | A remote player could `dumpuser` another client's bind ticket or kick players | The gateway allowlists needed connectionless commands and drops `rcon` regardless of case or leading whitespace. `RCON_PASSWORD` is generated when unset |
| No server identity on connect | A fake host could impersonate a listed server | `/api/handshake` signs `serverPubKey`, `buildHash`, and `mode`; the client checks that against the lobby record |
| Buy-in accepted any payment `>= BUY_IN_SATS` | Over/under payment and script confusion | Escrow locking script must match and the paid amount must equal the expected buy-in or anti-spam fee |
| Duplicate buy-in detection was racy | The same BEEF could open two sessions | Unique `buyin_txid` plus a transactional insert |
| BEEF verify did not spell out ancestry requirements | Truncated packages could be mishandled | Missing parents, parent txid mismatch, missing outputs, and missing merkle proofs are rejected before `Transaction.verify` |
| Concurrent cash-out and disconnect could observe a `settling` row | Double payout or a stuck HUD | Settlement claims `settling`, waiters block until `settled`, and a second settle returns the same payout txid |
| Cash-out left the player in the arena | A paid-out session could keep fragging | Cash-out kicks the bound client; page hide beacons the same idempotent settle |
| Gateway close did not itself settle | Relied entirely on the dedicated-server disconnect log | `ClientDisconnect` still settles once; join timeout still covers buy-ins that never bind; shutdown settles leftovers |
| Process shutdown left the lobby listing online | Stale servers stayed joinable | SIGINT/SIGTERM announce `status=offline` and settle active sessions |

The WebSocket gateway forwards game datagrams and a small allowlist of connectionless commands. It does not forward `rcon`. Economic authority stays on the HTTP session plus the dedicated-server log, bound to the WIF identity.

## Environment

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `8080` | Lobby, API, assets, and WASM client |
| `NETWORK_MODE` | `local` | `local`, `test`, or `main` |
| `GAME_MODE` | `pvp` | `pvp`, `faucet`, or `free` |
| `SERVER_NAME` | `BSV Arena` | Name published to the lobby |
| `PUBLIC_HTTP_URL` | `http://127.0.0.1:$PORT` | Advertised lobby HTTP URL |
| `PUBLIC_WS_URL` | `ws://127.0.0.1:$GAME_WS_PORT` | Advertised game WebSocket URL |
| `SERVER_WIF` | generated | Escrow hot-wallet WIF. Required for a persistent live escrow. |
| `SERVER_IDENTITY_WIF` | generated | Key that signs lobby announcements and handshakes |
| `BUILD_HASH` | derived | Override the published build hash |
| `BUY_IN_SATS` | `1000` | PvP buy-in credited to the session |
| `FRAG_BOUNTY_SATS` | `100` | Sats moved on a PvP paid-player frag |
| `FAUCET_SATS` | `20000` | Local wallet faucet grant |
| `FAUCET_FRAG_SATS` | `5` | Micro-sats credited per eligible faucet frag |
| `FAUCET_PAY_BOT_FRAGS` | `false` | Whether faucet mode pays bot/unpaid frags |
| `FAUCET_SESSION_CAP_SATS` | `50` | Per-session faucet earnings cap |
| `FAUCET_WALLET_DAILY_CAP_SATS` | `200` | Per-wallet daily faucet payout cap |
| `FAUCET_WALLET_COOLDOWN_MS` | `60000` | Minimum time between faucet payouts to one wallet |
| `FAUCET_POOL_FLOOR_SATS` | `1000` | Escrow balance that faucet payouts will not spend below |
| `FAUCET_ANTISPAM_SATS` | `0` | Optional faucet join fee |
| `FAUCET_SAME_VICTIM_MAX` | `3` | Paid faucet frags allowed per victim per session |
| `TX_FEE_SATS` | `50` | Fixed fee used by local transactions |
| `LOBBY_REGISTRY_ADDRESS` | generated in local mode | Shared address that receives lobby dust outputs |
| `LOBBY_TTL_MS` | `900000` | Drop announcements older than this |
| `LOBBY_DUST_SATS` | `1` | Registry output amount |
| `LOBBY_ANNOUNCE` | `true` | Set `0` to skip online announcements |
| `LOBBY_REFRESH_MS` | `300000` | Re-announce interval. A live server republishes before `LOBBY_TTL_MS` even if config is unchanged |
| `ARC_URL` | empty | Optional ARC endpoint for live broadcast |
| `ARC_API_KEY` | empty | Optional ARC key |
| `GAME_UDP_PORT` | `27960` | Dedicated server UDP port |
| `GAME_WS_PORT` | `27960` | Browser WebSocket gateway |
| `GAME_BIND_ADDRESS` | `127.0.0.1` | ioq3ded IPv4 bind address. Loopback keeps UDP off the public interface so players must use the WebSocket gateway |
| `RCON_PASSWORD` | generated | Local rcon secret for dumpuser, kicks, and status. Generated when unset. The browser gateway never forwards rcon |
| `MAP_NAME` | `clawspan` | Override the arena map. OpenArena default is Clawspan; legacy demo default is `q3dm1` |
| `MAX_PLAYERS` | `8` | Dedicated-server client cap, also published to the lobby |
| `BOT_MINPLAYERS` | `3` | Fill the arena with bots. PvP bot frags do not move satoshis. |
| `JOIN_TIMEOUT_MS` | `120000` | Settle a session that never binds a client slot |
| `BIND_GRACE_MS` | `20000` | Kick a human client that never presents a valid ticket |
| `CHALLENGE_TTL_MS` | `300000` | WIF challenge lifetime |

The escrow WIF and server identity WIF, when generated locally, are stored in SQLite under `data/arena.sqlite`. Treat that file as a hot wallet. The HTTP server does not publish that database, its WAL/SHM files, or game logs. `/assets` serves only `baseq3`/`baseoa` `.pk3` files and `vm/*.qvm` files.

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
2. Click **Local faucet** when funding a PvP or anti-spam payment.
3. Pick the verified local server in the on-chain browser, or use the join panel.
4. Click **Sign and enter arena** (PvP still pays the buy-in).
5. Play. The HUD shows mode, address, session sats, kills/deaths, and the payout log. Press Esc to release the mouse, then use the HUD.
6. Click **Cash Out & Exit**. A returned payout BEEF is checked against the chain tracker before the HUD reports it verified.

Faucet example:

```bash
GAME_MODE=faucet FAUCET_FRAG_SATS=5 FAUCET_PAY_BOT_FRAGS=false npm start
```

Free-play example:

```bash
GAME_MODE=free npm start
```

The browser client needs WebGL 2. On this VM, Chrome's default SwiftShader Vulkan backend loses the context on the first `drawElements` call. Launch Chrome with `--use-gl=angle --use-angle=gl` so it uses the Mesa llvmpipe backend, which renders the arena. If WebGL is still blocklisted, add `--ignore-gpu-blocklist --enable-webgl`.

`npm run setup` downloads OpenArena 0.8.8 into `data/baseoa/` (gitignored), installs the compiled `zzz-clawspan.pk3`, and copies the engine binaries into `engine/`. Rebuild the map from source with `scripts/build-map.sh` when `q3map2` and `bspc` are installed.

## Clawspan

Clawspan is an original three-level deathmatch arena themed after [BitClaw](https://1bitclaw.com): dark metal, orange accent lighting, the BitClaw wordmark, and glowing wall screens for Safe deal, Bounty, Community treasury, and 1bitclaw.com. The layout is a sunken settlement well, a mid ring with two crossing spans, and a high overlook. Stairs, jump pads, and teleporters keep traversal fast for duels and small free-for-all games. Contested items include red armor in the well, mega health on the high span, and quad on the east mid deck.

Editable source lives in `mapsrc/clawspan/`. The compiled pk3 is `mapsrc/dist/zzz-clawspan.pk3`. OpenArena assets are fetched at setup and are not committed.

## Tests

`npm test` covers:

- WIF challenge authentication, expiry, and replay rejection
- BEEF SPV verification, exact escrow amount, duplicate txid rejection, and a tampered package
- signed handshake `buildHash` / `mode` checks
- ticket-bound client slots from realistic ioq3 `ClientUserinfoChanged` plus `dumpuser` output, including rejection of a stolen name or ticket and of client-supplied `skill` bot spoofing
- gateway allowlisting that blocks `rcon` connectionless packets
- live WhatsOnChain BUMP proofs and unconfirmed-parent ancestry walks, including diamond reuse of a shared ancestor
- allowlisted `/assets` and `/engine` files, with rejection of the SQLite database, logs, traversal, and escaping symlinks
- loopback-default dedicated-server bind address
- `Q3BSV_LOBBY_V1` OP_RETURN creation, parsing, signature verification, spoof rejection, TTL/offline dedupe, http/ws URL scheme checks, and re-announce before listing expiry
- inert lobby/status rendering and rejection of `javascript:` navigation targets
- frag bounty math, zero clamp, and suicide/world kills
- faucet diminishing rewards, session caps, bot-frag default, and payout limits
- free-play join with zero payout
- idempotent exit payouts and SPV verification of the payout BEEF

## Limits

This is a prototype hot-wallet arena. Local mode is the supported way to exercise the full flow without funding a wallet. Live mode expects the escrow WIF to already hold spendable outputs. Confirmed live parents carry BUMP merkle proofs. A buy-in may spend an unconfirmed parent when every ancestry path reaches a merkle-proven ancestor within the walk limits. OpenArena assets are downloaded at setup time and are not committed. The browser client writes a local `q3key` that only passes the engine charset check and skips the CD-key screen. PvP bot frags do not move satoshis; only a kill between two paid sessions does. Faucet bot payouts stay off unless `FAUCET_PAY_BOT_FRAGS=true`.
