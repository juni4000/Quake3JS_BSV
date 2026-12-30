import { spawn } from 'node:child_process';
import dgram from 'node:dgram';
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import { clearClientBindings, recordKill, settleByClient, getActiveByClient } from './escrow.js';
import { parseGameLogLine } from './economy.js';
import { resolveAndBindClient } from './bind.js';

let child = null;
let logOffset = 0;
let pollTimer = null;
const pendingNames = new Map(); // clientNum -> name
const pendingKicks = new Map();

function assetLayout() {
  const demoPak = path.join(config.dataDir, 'baseq3', 'pak0.pk3');
  const oaPak = path.join(config.dataDir, 'baseoa', 'pak0.pk3');
  if (fs.existsSync(oaPak)) {
    return { basegame: 'baseoa', mapName: config.mapName || 'clawspan', assets: 'openarena' };
  }
  if (fs.existsSync(demoPak)) {
    return { basegame: 'baseq3', mapName: config.mapName || 'q3dm1', assets: 'q3-demo' };
  }
  return null;
}

export function gameStatus() {
  const layout = assetLayout();
  return {
    running: Boolean(child && !child.killed),
    assets: layout?.assets || null,
    mapName: layout?.mapName || config.mapName || 'clawspan',
    basegame: layout?.basegame || null,
    udpPort: config.gameUdpPort,
    wsPort: config.gameWsPort,
    mode: config.gameMode,
    maxPlayers: config.maxPlayers,
  };
}

function logPath(layout) {
  return path.join(config.dataDir, 'home', layout.basegame, 'games.log');
}

function decodeRconPacket(msg) {
  let text = Buffer.isBuffer(msg) ? msg.toString('utf8') : String(msg || '');
  if (text.startsWith('\xff\xff\xff\xff')) text = text.slice(4);
  if (text.startsWith('print\n')) text = text.slice(6);
  else if (text.startsWith('print')) text = text.slice(5);
  return text;
}

export function rcon(command, { timeoutMs = 800 } = {}) {
  return new Promise((resolve, reject) => {
    const sock = dgram.createSocket('udp4');
    const payload = Buffer.concat([
      Buffer.from([0xff, 0xff, 0xff, 0xff]),
      Buffer.from(`rcon ${config.rconPassword} ${command}\n`, 'utf8'),
    ]);
    const chunks = [];
    let idle = null;
    const finish = () => {
      clearTimeout(timer);
      if (idle) clearTimeout(idle);
      try { sock.close(); } catch { /* ignore */ }
      resolve(chunks.join(''));
    };
    const timer = setTimeout(finish, timeoutMs);
    sock.on('message', (msg) => {
      chunks.push(decodeRconPacket(msg));
      if (idle) clearTimeout(idle);
      idle = setTimeout(finish, 40);
    });
    sock.on('error', (err) => {
      clearTimeout(timer);
      if (idle) clearTimeout(idle);
      try { sock.close(); } catch { /* ignore */ }
      reject(err);
    });
    sock.send(payload, config.gameUdpPort, config.gameBindAddress === '0.0.0.0' ? '127.0.0.1' : config.gameBindAddress);
  });
}

export async function dumpUser(clientNum) {
  return rcon(`dumpuser ${Number(clientNum)}`);
}

async function readClientUserinfo(clientNum) {
  let last = '';
  for (let attempt = 0; attempt < 6; attempt += 1) {
    last = await dumpUser(clientNum);
    if (last && /(?:^|\n)bsvticket\s+\S+|\\bsvticket\\[^\\\s]+/.test(last)) return last;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  return last;
}

export async function kickClient(clientNum) {
  try {
    await rcon(`clientkick ${clientNum}`);
  } catch {
    // Dedicated server may be down in tests.
  }
}

function scheduleUnboundKick(clientNum) {
  if (pendingKicks.has(clientNum)) return;
  const timer = setTimeout(() => {
    pendingKicks.delete(clientNum);
    kickClient(clientNum);
  }, config.bindGraceMs);
  pendingKicks.set(clientNum, timer);
}

function clearPendingKick(clientNum) {
  const timer = pendingKicks.get(clientNum);
  if (timer) clearTimeout(timer);
  pendingKicks.delete(clientNum);
}

async function handleEvent(event) {
  if (!event) return;
  if (event.type === 'userinfo') {
    pendingNames.set(event.clientNum, event.name);
    if (event.bot) {
      clearPendingKick(event.clientNum);
      return;
    }
    const already = getActiveByClient(event.clientNum);
    if (already && already.handle === event.name) {
      clearPendingKick(event.clientNum);
      return;
    }
    const result = await resolveAndBindClient({
      clientNum: event.clientNum,
      name: event.name,
      ticket: event.ticket,
      bot: event.bot,
      readUserinfo: event.ticket ? null : readClientUserinfo,
    });
    if (result.ok) {
      clearPendingKick(event.clientNum);
      return;
    }
    scheduleUnboundKick(event.clientNum);
    return;
  }
  if (event.type === 'kill') {
    const result = recordKill(event);
    if (result?.victimBroke && result.victimId) {
      await kickClient(event.victimNum);
    }
    return;
  }
  if (event.type === 'disconnect') {
    pendingNames.delete(event.clientNum);
    clearPendingKick(event.clientNum);
    await settleByClient(event.clientNum, 'disconnect');
  }
}

function readNewLogLines(file) {
  if (!fs.existsSync(file)) return [];
  const stat = fs.statSync(file);
  if (stat.size < logOffset) logOffset = 0;
  if (stat.size === logOffset) return [];
  const fd = fs.openSync(file, 'r');
  const length = stat.size - logOffset;
  const buf = Buffer.alloc(length);
  fs.readSync(fd, buf, 0, length, logOffset);
  fs.closeSync(fd);
  logOffset = stat.size;
  return buf.toString('utf8').split('\n').filter(Boolean);
}

export function startGameServer() {
  const layout = assetLayout();
  const ded = path.join(config.engineDir, 'ioq3ded');
  if (!layout || !fs.existsSync(ded)) {
    return { started: false, reason: !layout ? 'game assets missing' : 'dedicated server binary missing' };
  }

  const home = path.join(config.dataDir, 'home');
  fs.mkdirSync(path.join(home, layout.basegame), { recursive: true });
  const gamesLog = logPath(layout);
  if (fs.existsSync(gamesLog)) fs.writeFileSync(gamesLog, '');
  logOffset = 0;
  clearClientBindings();

  const args = [
    '+set', 'dedicated', '1',
    '+set', 'net_ip', config.gameBindAddress,
    '+set', 'net_ip6', '::1',
    '+set', 'net_enabled', '1',
    '+set', 'net_port', String(config.gameUdpPort),
    '+set', 'fs_basepath', config.dataDir,
    '+set', 'fs_homepath', home,
    '+set', 'com_basegame', layout.basegame,
    '+set', 'sv_pure', '0',
    '+set', 'vm_game', '0',
    '+set', 'g_gametype', '0',
    '+set', 'fraglimit', '0',
    '+set', 'timelimit', '0',
    '+set', 'g_log', 'games.log',
    '+set', 'g_logSync', '1',
    '+set', 'logfile', '1',
    '+set', 'sv_hostname', config.serverName,
    '+set', 'sv_maxclients', String(config.maxPlayers),
    '+set', 'rconpassword', config.rconPassword,
    '+set', 'bot_enable', '1',
    '+set', 'bot_minplayers', String(config.botMinPlayers),
    '+map', layout.mapName,
  ];

  child = spawn(ded, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', (chunk) => process.stdout.write(`[q3] ${chunk}`));
  child.stderr.on('data', (chunk) => process.stderr.write(`[q3] ${chunk}`));
  child.on('exit', (code) => {
    console.log(`dedicated server exited: ${code}`);
    child = null;
  });

  let polling = false;
  pollTimer = setInterval(() => {
    if (polling) return;
    polling = true;
    const lines = readNewLogLines(gamesLog);
    (async () => {
      for (const line of lines) {
        try {
          await handleEvent(parseGameLogLine(line));
        } catch (err) {
          console.error('game event failed', err);
        }
      }
    })().finally(() => { polling = false; });
  }, 250);

  return { started: true, ...layout };
}

export function stopGameServer() {
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = null;
  for (const timer of pendingKicks.values()) clearTimeout(timer);
  pendingKicks.clear();
  if (child) child.kill('SIGTERM');
  child = null;
}

export async function livePlayerCount() {
  try {
    const text = await rcon('status');
    const lines = String(text).split('\n').filter((line) => /^\s*\d+\s+/.test(line));
    if (lines.length) return lines.length;
  } catch {
    // Fall through to session count.
  }
  const { listActiveSessions } = await import('./escrow.js');
  return listActiveSessions().filter((row) => row.client_num != null).length;
}
