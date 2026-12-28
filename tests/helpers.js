import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function useTempDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bsv-arena-'));
  process.env.DB_PATH = path.join(dir, 'arena.sqlite');
  process.env.NETWORK_MODE = 'local';
  process.env.SETTLE_ON_BOOT = '0';
  return dir;
}
