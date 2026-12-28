import { config } from './config.js';

export function faucetRewardForKill({ priorKillsOnVictim, baseSats, maxRepeats }) {
  if (!Number.isInteger(priorKillsOnVictim) || priorKillsOnVictim < 0) {
    throw new Error('priorKillsOnVictim must be an integer >= 0');
  }
  if (priorKillsOnVictim >= maxRepeats) return 0;
  const reward = Math.floor(baseSats / (2 ** priorKillsOnVictim));
  return Math.max(0, reward);
}

export function applyFaucetSessionCap({ earned, reward, cap }) {
  const next = Math.min(cap, Math.max(0, earned) + Math.max(0, reward));
  return {
    credited: next - Math.max(0, earned),
    earned: next,
  };
}

export function faucetPayoutAllowed({
  pending,
  now,
  lastPayoutAt,
  cooldownMs,
  dayPaid,
  dailyCap,
  poolBalance,
  poolFloor,
  feeSats,
}) {
  if (pending <= 0) return { allowed: 0, reason: 'nothing pending' };
  if (lastPayoutAt && now - lastPayoutAt < cooldownMs) {
    return { allowed: 0, reason: 'wallet cooldown' };
  }
  const dailyLeft = Math.max(0, dailyCap - dayPaid);
  if (dailyLeft <= 0) return { allowed: 0, reason: 'daily cap' };
  const poolLeft = Math.max(0, poolBalance - poolFloor - feeSats);
  if (poolLeft <= 0) return { allowed: 0, reason: 'pool floor' };
  const allowed = Math.min(pending, dailyLeft, poolLeft);
  return { allowed, reason: allowed < pending ? 'capped' : 'ok' };
}

export function modeRequiresBuyIn() {
  return config.gameMode === 'pvp';
}

export function modePaysOnExit() {
  return config.gameMode === 'pvp' || config.gameMode === 'faucet';
}
