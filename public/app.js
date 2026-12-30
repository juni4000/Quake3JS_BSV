import {
  buildBuyInBeef,
  generateWallet,
  loadStoredWif,
  signChallenge,
  storeWif,
  verifyHandshake,
  verifyLobbyAnnouncement,
  verifyPayoutBeef,
  walletFromWif,
} from './wallet.bundle.js';
import {
  isJoinableLobbyServer,
  lobbyCardModel,
  parseSafeHttpUrl,
} from './safe-lobby.js';
import {
  backupPayload,
  backupSecretWarning,
  backupUnavailableMessage,
  generatedBackupNudge,
  hasStoredWallet,
  needsReplaceConfirmation,
  planWalletWrite,
  replaceConfirmationCopy,
  restoreStoredWallet,
} from './wallet-guard.js';

const state = {
  health: null,
  handshake: null,
  wallet: null,
  session: null,
  poll: null,
  selectedServer: null,
  storedWalletFailed: false,
};

const $ = (id) => document.getElementById(id);

function setStatus(id, text, isError = false) {
  const el = $(id);
  el.textContent = text || '';
  el.classList.toggle('error', Boolean(isError));
}

async function api(path, options) {
  const res = await fetch(path, {
    headers: { 'content-type': 'application/json' },
    ...options,
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `Request failed (${res.status})`);
  return body;
}

function shortKey(value) {
  const text = String(value || '');
  if (text.length <= 16) return text || '—';
  return `${text.slice(0, 8)}…${text.slice(-6)}`;
}

function showWallet() {
  $('addressOut').textContent = state.wallet?.address || '—';
  $('hudAddress').textContent = state.wallet?.address || '—';
  syncBackupControls();
}

function parseWalletKey(wif) {
  return walletFromWif(wif, state.health?.networkMode);
}

function syncBackupControls() {
  $('backupBtn').disabled = !hasStoredWallet(loadStoredWif());
}

function hideBackupPanel() {
  $('backupPanel').classList.add('hidden');
  $('backupWif').value = '';
  $('backupWif').type = 'password';
}

function showBackupNudge(visible) {
  $('backupNudge').classList.toggle('hidden', !visible);
  if (visible) $('backupNudge').textContent = generatedBackupNudge();
}

function startBackupFlow() {
  const stored = backupPayload(loadStoredWif());
  if (!stored) {
    hideBackupPanel();
    syncBackupControls();
    setStatus('walletStatus', backupUnavailableMessage(), true);
    return false;
  }
  $('backupWarning').textContent = backupSecretWarning();
  $('backupWif').value = stored;
  $('backupWif').type = 'password';
  $('backupPanel').classList.remove('hidden');
  setStatus('walletStatus', backupSecretWarning());
  return true;
}

function confirmReplaceWallet({ action, storedFailedToLoad }) {
  return new Promise((resolve) => {
    const dialog = $('replaceDialog');
    $('replaceDialogCopy').textContent = replaceConfirmationCopy({ action, storedFailedToLoad });
    let settled = false;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      $('replaceBackupWif').value = '';
      $('replaceBackupWif').type = 'password';
      $('replaceBackupPanel').classList.add('hidden');
      dialog.close();
      resolve(ok);
    };
    $('replaceConfirmBtn').onclick = () => finish(true);
    $('replaceCancelBtn').onclick = () => finish(false);
    $('replaceBackupPanel').classList.add('hidden');
    $('replaceBackupWif').value = '';
    $('replaceBackupWif').type = 'password';
    $('replaceBackupWarning').textContent = backupSecretWarning();
    $('replaceBackupBtn').onclick = () => {
      const stored = backupPayload(loadStoredWif());
      if (!stored) return;
      $('replaceBackupWif').value = stored;
      $('replaceBackupWif').type = 'password';
      $('replaceBackupPanel').classList.remove('hidden');
    };
    $('replaceRevealBtn').onclick = () => {
      const stored = backupPayload(loadStoredWif());
      if (!stored) return;
      $('replaceBackupWif').value = stored;
      $('replaceBackupPanel').classList.remove('hidden');
      $('replaceBackupWif').type = 'text';
      $('replaceBackupWif').focus();
      $('replaceBackupWif').select();
    };
    $('replaceCopyBtn').onclick = async () => {
      const stored = backupPayload(loadStoredWif());
      if (!stored) return;
      $('replaceBackupWif').value = stored;
      $('replaceBackupWif').type = 'password';
      $('replaceBackupPanel').classList.remove('hidden');
      try {
        await navigator.clipboard.writeText(stored);
      } catch {
        $('replaceBackupWif').type = 'text';
        $('replaceBackupWif').focus();
        $('replaceBackupWif').select();
      }
    };
    dialog.oncancel = (event) => {
      event.preventDefault();
      finish(false);
    };
    dialog.showModal();
  });
}

async function authorizeWalletWrite({ action, incomingWif }) {
  const storedWif = loadStoredWif();
  const storedFailedToLoad = Boolean(storedWif) && (!state.wallet || state.storedWalletFailed);
  if (!needsReplaceConfirmation({
    storedWif,
    incomingWif,
    parseWallet: parseWalletKey,
    action,
  })) {
    return planWalletWrite({
      storedWif,
      incomingWif,
      parseWallet: parseWalletKey,
      action,
      confirmed: true,
    });
  }
  const confirmed = await confirmReplaceWallet({ action, storedFailedToLoad });
  return planWalletWrite({
    storedWif,
    incomingWif,
    parseWallet: parseWalletKey,
    action,
    confirmed,
  });
}

function restoreWalletFromStorage() {
  if (state.wallet) return true;
  const stored = loadStoredWif();
  if (!stored) return false;
  try {
    state.wallet = parseWalletKey(stored);
    state.storedWalletFailed = false;
    showWallet();
    return true;
  } catch (err) {
    state.wallet = null;
    state.storedWalletFailed = true;
    showWallet();
    throw err;
  }
}

async function refreshBalance() {
  if (!restoreWalletFromStorage()) return;
  const info = await api(`/api/wallet/${state.wallet.address}`);
  $('walletBalOut').textContent = `${info.balance} sats`;
}

function modeCopy(mode) {
  if (mode === 'faucet') {
    return {
      title: 'Micro-sats faucet',
      copy: 'Zero buy-in. Sign your WIF, play, and cash out micro-sat frag rewards from the server pool, subject to anti-farm limits.',
      button: 'Sign and enter faucet arena',
    };
  }
  if (mode === 'free') {
    return {
      title: 'Free play',
      copy: 'Zero buy-in and zero payout. WIF identity still binds your session so the frag HUD can follow you.',
      button: 'Sign and enter free arena',
    };
  }
  return {
    title: 'PvP buy-in',
    copy: 'Sign a server challenge with your WIF, then pay the escrow in a BRC-62 BEEF package. Kills are counted only from the dedicated server log.',
    button: 'Sign, pay buy-in, enter arena',
  };
}

function renderSession(session) {
  state.session = { ...state.session, ...session };
  $('hudMode').textContent = session.mode || state.health?.mode || '—';
  $('hudHandle').textContent = session.handle;
  $('hudBalance').textContent = session.status === 'settled' ? 'settled' : `${session.balance} sats`;
  $('hudKd').textContent = `${session.kills} / ${session.deaths}`;
  const log = $('eventLog');
  log.innerHTML = '';
  for (const event of session.events || []) {
    const li = document.createElement('li');
    li.textContent = event.message;
    log.appendChild(li);
  }
  if (session.status === 'settled') {
    $('cashOutBtn').disabled = true;
    $('backLobbyBtn').classList.remove('hidden');
    setStatus('gameStatus', session.payoutTxid ? `Paid out ${session.payoutTxid}` : 'Session settled');
  }
}

async function fetchRemoteStatus(httpUrl) {
  const safe = parseSafeHttpUrl(httpUrl);
  if (!safe) return { reachable: false, pingMs: null };
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2500);
  try {
    const statusUrl = new URL('/status', safe);
    const res = await fetch(statusUrl, { signal: controller.signal });
    const body = await res.json();
    const live = body && typeof body === 'object' ? body : {};
    return {
      reachable: res.ok,
      pingMs: Date.now() - started,
      map: live.map,
      players: live.players,
      name: live.name,
      mode: live.mode,
    };
  } catch {
    return { reachable: false, pingMs: null };
  } finally {
    clearTimeout(timer);
  }
}

function appendMetaLine(parent, text) {
  const line = document.createElement('div');
  line.textContent = text;
  parent.appendChild(line);
}

function renderServers(servers) {
  const list = $('serverList');
  list.replaceChildren();
  if (!servers.length) {
    const empty = document.createElement('p');
    empty.className = 'notice';
    empty.textContent = 'No verified online servers in the current TTL window.';
    list.appendChild(empty);
    return;
  }
  for (const server of servers) {
    const model = lobbyCardModel(server);
    const card = document.createElement('article');
    card.className = 'server-card';

    const header = document.createElement('header');
    const title = document.createElement('strong');
    title.textContent = model.name;
    const pill = document.createElement('span');
    pill.className = model.mode ? `mode-pill ${model.mode}` : 'mode-pill';
    pill.textContent = model.modeLabel;
    header.append(title, pill);

    const meta = document.createElement('div');
    meta.className = 'server-meta';
    appendMetaLine(meta, `Buy-in ${model.buyInSats} sats · reward ${model.fragBountySats} sats · map ${model.map}`);
    appendMetaLine(meta, `Players ${model.players} · ping ${model.ping}`);
    appendMetaLine(meta, `Key ${shortKey(model.serverPubKey)} · build ${model.buildHash}`);

    const join = document.createElement('button');
    join.type = 'button';
    join.textContent = 'Join this server';
    join.disabled = !model.httpUrl;
    join.onclick = () => joinListedServer(server);
    card.append(header, meta, join);
    list.appendChild(card);
  }
}

async function refreshLobby() {
  try {
    const lobby = await api('/api/lobby/servers');
    $('lobbyMeta').textContent = `Registry ${lobby.registryAddress} · TTL ${Math.round(lobby.ttlMs / 60000)} min · ${lobby.localSpv ? 'local SPV mock chain' : 'live chain'}`;
    const verified = [];
    for (const server of lobby.servers || []) {
      if (!verifyLobbyAnnouncement(server)) continue;
      if (!isJoinableLobbyServer(server)) continue;
      const live = await fetchRemoteStatus(server.httpUrl);
      verified.push({ ...server, live });
    }
    renderServers(verified);
    setStatus('lobbyStatus', `${verified.length} verified server${verified.length === 1 ? '' : 's'}`);
  } catch (err) {
    setStatus('lobbyStatus', err.message, true);
  }
}

function joinListedServer(server) {
  const target = parseSafeHttpUrl(server?.httpUrl);
  if (!target) {
    setStatus('lobbyStatus', 'Refusing to join a server with a non-http(s) URL.', true);
    return;
  }
  if (target.origin !== location.origin) {
    location.assign(target.href);
    return;
  }
  state.selectedServer = server;
  setStatus('buyInStatus', `Selected ${String(server.name || 'server')}. Sign in below to join.`);
  $('buyInBtn').scrollIntoView({ behavior: 'smooth', block: 'center' });
}

async function boot() {
  state.health = await api('/api/health');
  state.handshake = await api('/api/handshake');
  if (!verifyHandshake(state.handshake, {
    serverPubKey: state.health.serverPubKey,
    buildHash: state.health.buildHash,
    mode: state.health.mode,
  })) {
    throw new Error('Server handshake signature or lobby identity check failed');
  }
  const local = state.health.localSpv;
  $('modeBadge').textContent = local
    ? `LOCAL SPV · ${state.health.mode.toUpperCase()}`
    : `LIVE ${state.health.networkMode.toUpperCase()} · ${state.health.mode.toUpperCase()}`;
  const copy = modeCopy(state.health.mode);
  $('joinTitle').textContent = copy.title;
  $('joinCopy').textContent = copy.copy;
  $('buyInBtn').textContent = copy.button;
  $('gameModeOut').textContent = state.health.mode;
  $('buyInOut').textContent = `${state.health.buyInSats} sats`;
  $('bountyOut').textContent = `${state.health.fragBountySats} sats`;
  $('escrowOut').textContent = state.health.escrowAddress;
  $('serverKeyOut').textContent = shortKey(state.health.serverPubKey);
  $('buildHashOut').textContent = state.health.buildHash;
  $('faucetBtn').disabled = !local;

  const stored = loadStoredWif();
  if (stored) {
    const restored = await restoreStoredWallet({
      storedWif: stored,
      parseWallet: parseWalletKey,
      loadBalance: async (wallet) => {
        state.wallet = wallet;
        state.storedWalletFailed = false;
        showWallet();
        await refreshBalance();
      },
    });
    state.wallet = restored.wallet;
    state.storedWalletFailed = restored.storedWalletFailed;
    showWallet();
    const err = restored.loadError || restored.balanceError;
    if (err) setStatus('walletStatus', err.message, true);
  } else {
    syncBackupControls();
  }
  await refreshLobby();
}

$('generateBtn').onclick = async () => {
  try {
    const nextWallet = generateWallet(state.health.networkMode);
    const plan = await authorizeWalletWrite({ action: 'generate', incomingWif: nextWallet.wif });
    if (!plan.write) {
      setStatus('walletStatus', 'Wallet unchanged.');
      return;
    }
    state.wallet = nextWallet;
    state.storedWalletFailed = false;
    storeWif(state.wallet.wif);
    $('wifInput').value = '';
    hideBackupPanel();
    showWallet();
    showBackupNudge(true);
    startBackupFlow();
    setStatus('walletStatus', generatedBackupNudge());
    await refreshBalance();
  } catch (err) {
    setStatus('walletStatus', err.message, true);
  }
};

$('importBtn').onclick = async () => {
  try {
    const incoming = $('wifInput').value;
    const nextWallet = walletFromWif(incoming, state.health.networkMode);
    const plan = await authorizeWalletWrite({ action: 'import', incomingWif: incoming });
    if (!plan.write) {
      setStatus('walletStatus', 'Wallet unchanged.');
      return;
    }
    state.wallet = nextWallet;
    state.storedWalletFailed = false;
    storeWif(state.wallet.wif);
    $('wifInput').value = '';
    hideBackupPanel();
    showBackupNudge(false);
    showWallet();
    setStatus('walletStatus', plan.reason === 'same-key' ? 'WIF already stored.' : 'WIF imported.');
    await refreshBalance();
  } catch (err) {
    setStatus('walletStatus', err.message, true);
  }
};

$('backupBtn').onclick = () => {
  startBackupFlow();
};

$('revealBackupBtn').onclick = () => {
  if (!startBackupFlow()) return;
  $('backupWif').type = 'text';
  $('backupWif').focus();
  $('backupWif').select();
};

$('copyBackupBtn').onclick = async () => {
  if (!startBackupFlow()) return;
  const stored = backupPayload(loadStoredWif());
  try {
    await navigator.clipboard.writeText(stored);
    setStatus('walletStatus', 'WIF copied. Keep it secret and store it offline.');
  } catch {
    $('backupWif').type = 'text';
    $('backupWif').focus();
    $('backupWif').select();
    setStatus('walletStatus', 'Copy failed. Reveal the WIF and copy it yourself. Keep it secret.', true);
  }
};

$('hideBackupBtn').onclick = () => {
  hideBackupPanel();
};

$('refreshBtn').onclick = () => refreshBalance()
  .then(() => {
    if (state.wallet) setStatus('walletStatus', '');
  })
  .catch((err) => setStatus('walletStatus', err.message, true));
$('refreshLobbyBtn').onclick = () => refreshLobby();

$('faucetBtn').onclick = async () => {
  try {
    if (!state.wallet) throw new Error('Create or import a WIF first');
    setStatus('walletStatus', 'Requesting local faucet…');
    const paid = await api('/api/faucet', { method: 'POST', body: JSON.stringify({ address: state.wallet.address }) });
    setStatus('walletStatus', `Faucet paid ${paid.sats} sats in ${paid.txid}`);
    await refreshBalance();
  } catch (err) {
    setStatus('walletStatus', err.message, true);
  }
};

async function signedJoinBody() {
  const challenge = await api('/api/challenge', { method: 'POST', body: '{}' });
  const signature = signChallenge(state.wallet, challenge.message);
  return {
    nonce: challenge.nonce,
    pubkey: state.wallet.pubkey,
    signature,
  };
}

async function maybeBuyInBeef(requiredSats) {
  if (!requiredSats) return null;
  const walletInfo = await api(`/api/wallet/${state.wallet.address}`);
  const parentBeefByTxid = {};
  for (const utxo of walletInfo.utxos) {
    const parent = await api(`/api/beef/${utxo.txid}`);
    parentBeefByTxid[utxo.txid] = parent.beef;
  }
  return buildBuyInBeef({
    wallet: state.wallet,
    utxos: walletInfo.utxos,
    parentBeefByTxid,
    escrowAddress: state.health.escrowAddress,
    buyInSats: requiredSats,
    feeSats: 50,
  });
}

$('buyInBtn').onclick = async () => {
  try {
    if (!state.wallet) throw new Error('Create or import a WIF first');
    $('buyInBtn').disabled = true;
    const handshake = await api('/api/handshake');
    const expected = state.selectedServer || {
      serverPubKey: state.health.serverPubKey,
      buildHash: state.health.buildHash,
      mode: state.health.mode,
    };
    if (!verifyHandshake(handshake, expected)) {
      throw new Error('Handshake does not match the selected on-chain server record');
    }
    setStatus('buyInStatus', 'Requesting challenge…');
    const auth = await signedJoinBody();
    const required = state.health.buyInSats;
    let beef;
    if (required > 0) {
      setStatus('buyInStatus', 'Signing BEEF payment…');
      const buyIn = await maybeBuyInBeef(required);
      beef = buyIn.beef;
    }
    const joined = await api('/api/join', {
      method: 'POST',
      body: JSON.stringify({ ...auth, beef }),
    });
    state.session = joined.session;
    setStatus('buyInStatus', `Joined as ${joined.session.handle}.`);
    renderSession(joined.session);
    $('lobby').classList.add('hidden');
    $('arena').classList.remove('hidden');
    startPolling(joined.session.id);
    await launchGame(joined.session, joined.connect);
  } catch (err) {
    setStatus('buyInStatus', err.message, true);
  } finally {
    $('buyInBtn').disabled = false;
  }
};

function releaseGameMouse() {
  if (document.pointerLockElement) document.exitPointerLock();
}

$('cashOutBtn').addEventListener('pointerdown', releaseGameMouse);
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') releaseGameMouse();
});

async function cashOut(reason = 'cashout') {
  if (!state.session) return;
  const result = await api(`/api/session/${state.session.id}/cashout`, {
    method: 'POST',
    body: JSON.stringify({ connectToken: state.session.connectToken, reason }),
  });
  renderSession(result.session);
  stopPolling();
  return result.session;
}

$('backLobbyBtn').onclick = () => {
  stopPolling();
  state.session = null;
  $('arena').classList.add('hidden');
  $('lobby').classList.remove('hidden');
  $('cashOutBtn').disabled = false;
  $('backLobbyBtn').classList.add('hidden');
  setStatus('buyInStatus', '');
  setStatus('walletStatus', '');
  refreshBalance().catch(() => {});
  refreshLobby().catch(() => {});
};

$('cashOutBtn').onclick = async () => {
  releaseGameMouse();
  if (!state.session) return;
  try {
    const session = await cashOut('cashout');
    if (session.payoutBeef) {
      const verified = await verifyReturnedPayout(session.payoutBeef);
      setStatus('gameStatus', verified
        ? `Payout ${session.payoutTxid} SPV-verified from the returned BEEF.`
        : `Payout ${session.payoutTxid} returned as BEEF, but SPV verification failed.`, !verified);
      await refreshBalance().catch(() => {});
    }
  } catch (err) {
    setStatus('gameStatus', err.message, true);
  }
};

window.addEventListener('pagehide', () => {
  if (!state.session || state.session.status !== 'active' || !state.session.connectToken) return;
  const payload = JSON.stringify({ connectToken: state.session.connectToken, reason: 'pagehide' });
  navigator.sendBeacon(
    `/api/session/${state.session.id}/cashout`,
    new Blob([payload], { type: 'text/plain' }),
  );
});

function startPolling(sessionId) {
  stopPolling();
  state.poll = setInterval(async () => {
    try {
      const body = await api(`/api/session/${sessionId}`);
      renderSession(body.session);
    } catch {
      // Keep the last known HUD if a poll fails.
    }
  }, 1000);
}

function stopPolling() {
  if (state.poll) clearInterval(state.poll);
  state.poll = null;
}

async function verifyReturnedPayout(beefHex) {
  const tracker = {
    async isValidRootForHeight(root, height) {
      const body = await api(`/api/chain/root?height=${height}&root=${encodeURIComponent(root)}`);
      return Boolean(body.valid);
    },
    async currentHeight() {
      const body = await api('/api/chain/height');
      return body.height;
    },
  };
  const result = await verifyPayoutBeef(beefHex, tracker);
  return result.ok;
}

async function launchGame(session, connect) {
  const assets = await api('/api/assets');
  if (!assets.ready) {
    setStatus('gameStatus', 'Game assets are not installed. Run npm run setup.', true);
    return;
  }
  setStatus('gameStatus', 'Loading Quake III assets…');
  const engine = await import('/engine/ioquake3.js');
  const ioquake3 = engine.default;
  const host = connect.host || location.hostname;
  const canvas = $('canvas');
  canvas.width = 960;
  canvas.height = 540;
  const args = [
    '+set', 'sv_pure', '0',
    '+set', 'com_basegame', assets.basegame,
    '+set', 'r_fullscreen', '0',
    '+set', 'r_mode', '-1',
    '+set', 'r_customwidth', '960',
    '+set', 'r_customheight', '540',
    '+set', 'com_introplayed', '1',
    '+set', 'name', session.handle,
    '+setu', 'bsvticket', session.bindTicket,
    '+connect', `${host}:${connect.port}`,
  ];
  const mode = session.mode || state.health.mode;
  setStatus('gameStatus', mode === 'pvp'
    ? 'Arena running. Frag paid players to move the bounty.'
    : mode === 'faucet'
      ? 'Faucet arena running. Frags accrue micro-sat rewards until you cash out.'
      : 'Free-play arena running. Frags update the HUD only.');
  const demoKey = '237abcdghjlprstw';
  ioquake3({
    canvas,
    arguments: args,
    locateFile: (file) => `/engine/${file}`,
    print: (text) => console.log(text),
    printErr: (text) => {
      console.error(text);
      if (/ERROR:|recursive error|CONTEXT_LOST/i.test(text)) {
        setStatus('gameStatus', text, true);
      }
    },
    preRun: [async (module) => {
      module.addRunDependency('setup-ioq3-filesystem');
      try {
        for (const file of assets.files) {
          const response = await fetch(`/${file.src}`);
          if (!response.ok) continue;
          const data = new Uint8Array(await response.arrayBuffer());
          const name = file.src.split('/').pop();
          module.FS.mkdirTree(file.dst);
          module.FS.writeFile(`${file.dst}/${name}`, data);
        }
        const keyBytes = new TextEncoder().encode(demoKey);
        for (const dir of [`/${assets.basegame}`, `/home/web_user/.config/Quake3/${assets.basegame}`]) {
          module.FS.mkdirTree(dir);
          module.FS.writeFile(`${dir}/q3key`, keyBytes);
        }
      } finally {
        module.removeRunDependency('setup-ioq3-filesystem');
      }
    }],
  }).catch((err) => {
    setStatus('gameStatus', err.message || String(err), true);
  });
}

boot().catch((err) => setStatus('walletStatus', err.message, true));
