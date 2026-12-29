import { bindClient, getSessionByHandle } from './escrow.js';
import { parseDumpUser } from './economy.js';

export async function resolveAndBindClient({
  clientNum,
  name,
  ticket,
  bot,
  readUserinfo,
} = {}) {
  if (bot) return { ok: false, reason: 'bot' };

  let resolvedName = String(name || '');
  let resolvedTicket = String(ticket || '');

  if (!resolvedTicket && typeof readUserinfo === 'function') {
    const dumped = parseDumpUser(await readUserinfo(clientNum));
    if (dumped.bot) return { ok: false, reason: 'bot' };
    if (dumped.name) resolvedName = dumped.name;
    resolvedTicket = dumped.ticket || '';
  }

  if (!resolvedName) return { ok: false, reason: 'missing-name' };
  const session = getSessionByHandle(resolvedName);
  if (!session || session.status !== 'active') return { ok: false, reason: 'no-session' };

  const bound = bindClient(resolvedName, clientNum, resolvedTicket);
  if (!bound) return { ok: false, reason: 'ticket-mismatch' };
  return { ok: true, session: bound };
}
