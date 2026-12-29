import dgram from 'node:dgram';
import { WebSocketServer } from 'ws';
import { config } from './config.js';

const PORT_PREFIX = Buffer.from([0xff, 0xff, 0xff, 0xff, 0x70, 0x6f, 0x72, 0x74]);
const OOB_ALLOWLIST = new Set(['getchallenge', 'connect', 'getinfo', 'getstatus', 'disconnect']);

function isPortAnnouncement(buf) {
  return buf.length === 10 && buf.subarray(0, 8).equals(PORT_PREFIX);
}

export function isConnectionlessPacket(buf) {
  return buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xff && buf[2] === 0xff && buf[3] === 0xff;
}

function readOobString(buf) {
  let text = '';
  for (let i = 4; i < buf.length; i += 1) {
    const c = buf[i];
    if (c === 0 || c === 0x0a) break;
    if (c === 0x25 || c > 127) text += '.';
    else text += String.fromCharCode(c);
  }
  return text;
}

export function connectionlessCommand(buf) {
  if (!isConnectionlessPacket(buf)) return '';
  const text = readOobString(buf);
  let i = 0;
  while (i < text.length && text.charCodeAt(i) <= 32) i += 1;
  if (!text[i]) return '';
  if (text[i] === '/' && text[i + 1] === '/') return '';
  if (text[i] === '"') {
    i += 1;
    let token = '';
    while (i < text.length && text[i] !== '"') {
      token += text[i];
      i += 1;
    }
    return token.toLowerCase();
  }
  let token = '';
  while (i < text.length && text.charCodeAt(i) > 32) {
    token += text[i];
    i += 1;
  }
  return token.toLowerCase();
}

export function shouldForwardClientPacket(buf) {
  if (!isConnectionlessPacket(buf)) return true;
  const command = connectionlessCommand(buf);
  if (!command || command === 'rcon') return false;
  return OOB_ALLOWLIST.has(command);
}

export function startGateway() {
  const wss = new WebSocketServer({ port: config.gameWsPort, host: '0.0.0.0' });
  let clients = 0;

  wss.on('connection', (ws) => {
    clients += 1;
    const udp = dgram.createSocket('udp4');
    let sawFirst = false;

    udp.on('message', (msg) => {
      if (ws.readyState === ws.OPEN) ws.send(msg);
    });
    udp.on('error', () => {
      try { ws.close(); } catch { /* ignore */ }
    });

    ws.on('message', (data, isBinary) => {
      const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
      if (!isBinary && typeof data === 'string') return;
      if (!sawFirst) {
        sawFirst = true;
        if (isPortAnnouncement(buf)) return;
      }
      if (!shouldForwardClientPacket(buf)) return;
      udp.send(buf, config.gameUdpPort, config.gameBindAddress === '0.0.0.0' ? '127.0.0.1' : config.gameBindAddress);
    });

    const close = () => {
      clients = Math.max(0, clients - 1);
      try { udp.close(); } catch { /* ignore */ }
    };
    ws.on('close', close);
    ws.on('error', close);
  });

  return {
    port: config.gameWsPort,
    clientCount: () => clients,
    close: () => new Promise((resolve) => wss.close(() => resolve())),
  };
}
