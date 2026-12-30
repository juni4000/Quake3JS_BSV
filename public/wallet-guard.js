export function storedWifValue(raw) {
  return String(raw || '').trim();
}

export function hasStoredWallet(storedWif) {
  return storedWifValue(storedWif).length > 0;
}

export function isSameWalletKey(storedWif, incomingWif, parseWallet) {
  const stored = storedWifValue(storedWif);
  const incoming = storedWifValue(incomingWif);
  if (!stored || !incoming) return false;
  if (stored === incoming) return true;
  if (typeof parseWallet !== 'function') return false;
  try {
    const current = parseWallet(stored);
    const next = parseWallet(incoming);
    if (current?.pubkey && next?.pubkey && current.pubkey === next.pubkey) return true;
    if (current?.wif && next?.wif && current.wif === next.wif) return true;
    if (current?.address && next?.address && current.address === next.address) return true;
  } catch {
    return false;
  }
  return false;
}

export function needsReplaceConfirmation({ storedWif, incomingWif, parseWallet, action } = {}) {
  if (!hasStoredWallet(storedWif)) return false;
  if (action === 'generate') return true;
  return !isSameWalletKey(storedWif, incomingWif, parseWallet);
}

export function replaceConfirmationCopy({ action, storedFailedToLoad } = {}) {
  const verb = action === 'import' ? 'Importing a different WIF' : 'Generating a new WIF';
  const storedNote = storedFailedToLoad
    ? 'A WIF is stored in this browser but could not be loaded.'
    : 'This browser already has a stored WIF.';
  return `${verb} will permanently remove the current key from this browser. ${storedNote} If you have not backed it up, you can lose access to funds and payouts. Back up the current key first if you still need it. Cancel to leave the stored wallet unchanged.`;
}

export function backupSecretWarning() {
  return 'This WIF is the private key for the wallet. Anyone who has it can spend the funds. Keep it secret and store it offline.';
}

export function generatedBackupNudge() {
  return 'New WIF generated and saved in this browser. Back it up now. After a reload the key stays hidden unless you reveal it.';
}

export function backupUnavailableMessage() {
  return 'No stored WIF to back up. Generate or import a key first.';
}

export function backupPayload(storedWif) {
  const value = storedWifValue(storedWif);
  return value || null;
}

export async function restoreStoredWallet({ storedWif, parseWallet, loadBalance } = {}) {
  const stored = storedWifValue(storedWif);
  if (!stored) {
    return {
      wallet: null,
      storedWalletFailed: false,
      loadError: null,
      balanceError: null,
    };
  }
  let wallet;
  try {
    wallet = parseWallet(stored);
  } catch (err) {
    return {
      wallet: null,
      storedWalletFailed: true,
      loadError: err,
      balanceError: null,
    };
  }
  if (typeof loadBalance !== 'function') {
    return {
      wallet,
      storedWalletFailed: false,
      loadError: null,
      balanceError: null,
    };
  }
  try {
    await loadBalance(wallet);
    return {
      wallet,
      storedWalletFailed: false,
      loadError: null,
      balanceError: null,
    };
  } catch (err) {
    return {
      wallet,
      storedWalletFailed: false,
      loadError: null,
      balanceError: err,
    };
  }
}

export function planWalletWrite({ storedWif, incomingWif, parseWallet, action, confirmed } = {}) {
  const stored = storedWifValue(storedWif);
  const incoming = storedWifValue(incomingWif);
  const replaceNeeded = needsReplaceConfirmation({
    storedWif: stored,
    incomingWif: incoming,
    parseWallet,
    action,
  });
  if (replaceNeeded && !confirmed) {
    return {
      write: false,
      cancelled: true,
      storedWif: stored,
      reason: 'confirmation-required',
    };
  }
  if (action !== 'generate' && !incoming) {
    return {
      write: false,
      cancelled: true,
      storedWif: stored,
      reason: 'missing-incoming',
    };
  }
  return {
    write: true,
    cancelled: false,
    storedWif: stored,
    nextWif: incoming,
    reason: replaceNeeded ? 'replaced' : (stored ? 'same-key' : 'first-write'),
  };
}
