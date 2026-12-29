/**
 * Pure PvP balance math. The dedicated server is the only source of kill events.
 * Suicides and world kills never mint or move satoshis.
 */

export function applyFrag({ killerBalance, victimBalance, bounty }) {
  if (!Number.isInteger(killerBalance) || !Number.isInteger(victimBalance) || !Number.isInteger(bounty)) {
    throw new Error('balances and bounty must be integers');
  }
  if (bounty < 0) throw new Error('bounty must be >= 0');
  const moved = Math.min(bounty, Math.max(0, victimBalance));
  return {
    moved,
    killerBalance: killerBalance + moved,
    victimBalance: victimBalance - moved,
    victimBroke: victimBalance - moved <= 0,
  };
}

export function isWorldOrSuicide({ killerNum, victimNum, mod }) {
  if (killerNum === victimNum) return true;
  if (killerNum < 0 || killerNum >= 64) return true; // 1022 is world in Q3 logs
  const worldMods = new Set([
    'MOD_WATER',
    'MOD_SLIME',
    'MOD_LAVA',
    'MOD_CRUSH',
    'MOD_TELEFRAG',
    'MOD_FALLING',
    'MOD_SUICIDE',
    'MOD_TARGET_LASER',
    'MOD_TRIGGER_HURT',
    'MOD_SUICIDE_TEAM_CHANGE',
  ]);
  return worldMods.has(mod);
}

export function parseInfostring(info) {
  const fields = {};
  const text = String(info || '');
  const parts = text.split('\\');
  const start = parts[0] === '' ? 1 : 0;
  for (let i = start; i + 1 < parts.length; i += 2) {
    fields[parts[i]] = parts[i + 1];
  }
  return fields;
}

export function parseDumpUser(text) {
  const raw = String(text || '').replace(/\r/g, '');
  const fields = {};
  const infoMatch = raw.match(/(?:^|[\n\s])((?:\\[^\\\n]+\\[^\\\n]*)+)/);
  if (infoMatch) Object.assign(fields, parseInfostring(infoMatch[1]));
  for (const line of raw.split('\n')) {
    const trimmed = line.replace(/\xff/g, '').trim();
    if (!trimmed || trimmed === 'userinfo' || /^-+$/.test(trimmed) || /^print$/i.test(trimmed)) continue;
    const padded = trimmed.match(/^(\S+)\s+(.*)$/);
    if (!padded) continue;
    const key = padded[1];
    if (key === 'userinfo' || key === '--------') continue;
    fields[key] = padded[2];
  }
  return {
    name: fields.name || fields.n || '',
    ticket: fields.bsvticket || '',
    bot: Boolean(fields.skill),
    fields,
  };
}

export function parseGameLogLine(line) {
  const text = String(line).replace(/\r/g, '');
  let m = text.match(/ClientConnect:\s+(\d+)/);
  if (m) return { type: 'connect', clientNum: Number(m[1]) };
  m = text.match(/ClientDisconnect:\s+(\d+)/);
  if (m) return { type: 'disconnect', clientNum: Number(m[1]) };
  m = text.match(/ClientUserinfoChanged:\s+(\d+)\s+(.*)$/);
  if (m) {
    const info = m[2];
    const nameMatch = info.match(/(?:^|\\)n\\([^\\]*)/);
    const ticketMatch = info.match(/(?:^|\\)bsvticket\\([^\\]*)/);
    const skillMatch = info.match(/(?:^|\\)skill\\([^\\]*)/);
    return {
      type: 'userinfo',
      clientNum: Number(m[1]),
      name: nameMatch ? nameMatch[1] : '',
      ticket: ticketMatch ? ticketMatch[1] : '',
      bot: Boolean(skillMatch),
      userinfo: info,
    };
  }
  m = text.match(/Kill:\s+(\d+)\s+(\d+)\s+(\d+):\s+(.*) killed (.*) by (\S+)/);
  if (m) {
    return {
      type: 'kill',
      killerNum: Number(m[1]),
      victimNum: Number(m[2]),
      modNum: Number(m[3]),
      killerName: m[4],
      victimName: m[5],
      mod: m[6],
    };
  }
  return null;
}
