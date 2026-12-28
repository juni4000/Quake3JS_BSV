import dgram from 'node:dgram';
import { WebSocketServer } from 'ws';
import { config } from './config.js';

const PORT_PREFIX = Buffer.from([0xff, 0xff, 0xff, 0xff, 0x70, 0x6f, 0x72, 0x74]);

function isPortAnnouncement(buf) {
  return buf.length === 10 && buf.subarray(0, 8).equals(PORT_PREFIX);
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
      udp.send(buf, config.gameUdpPort, '127.0.0.1');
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
