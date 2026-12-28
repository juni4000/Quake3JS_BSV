import { spawn } from 'node:child_process';
import dgram from 'node:dgram';
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import { bindClient, clearClientBindings, recordKill, settleByClient, getSessionByHandle } from './escrow.js';
import { parseGameLogLine } from './economy.js';

let child = null;
let logOffset = 0;
let pollTimer = null;
const pendingNames = new Map(); // clientNum -> name
const pendingKicks = new Map();

function assetLayout() {
  const demoPak = path.join(config.dataDir, 'baseq3', 'pak0.pk3');
  const oaPak = path.join(config.dataDir, 'baseoa', 'pak0.pk3');
  if (fs.existsSync(demoPak)) {
    return { basegame: 'baseq3', mapName: config.mapName || 'q3dm1', assets: 'q3-demo' };
  }
  if (fs.existsSync(oaPak)) {
    return { basegame: 'baseoa', mapName: config.mapName || 'aggressor', assets: 'openarena' };
  }
  return null;
}

export function gameStatus() {
  const layout = assetLayout();
  return {
    running: Boolean(child && !child.killed),
    assets: layout?.assets || null,
    mapName: layout?.mapName || config.mapName || 'q3dm1',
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

export function rcon(command) {
  return new Promise((resolve, reject) => {
    const sock = dgram.createSocket('udp4');
    const payload = Buffer.concat([
      Buffer.from([0xff, 0xff, 0xff, 0xff]),
      Buffer.from(`rcon ${config.rconPassword} ${command}\n`, 'utf8'),
    ]);
    const timer = setTimeout(() => {
      sock.close();
      resolve('');
    }, 800);
    sock.on('message', (msg) => {
      clearTimeout(timer);
      sock.close();
      resolve(msg.toString('utf8'));
    });
    sock.on('error', (err) => {
      clearTimeout(timer);
      sock.close();
      reject(err);
    });
    sock.send(payload, config.gameUdpPort, '127.0.0.1');
  });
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
    const session = getSessionByHandle(event.name);
    if (session && session.status === 'active') {
      const bound = bindClient(event.name, event.clientNum, event.ticket);
      if (bound) {
        clearPendingKick(event.clientNum);
        return;
      }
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
