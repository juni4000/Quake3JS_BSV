import {
  buildBuyInBeef,
  generateWallet,
  loadStoredWif,
  signChallenge,
  storeWif,
  verifyPayoutBeef,
  walletFromWif,
} from './wallet.bundle.js';

const state = {
  health: null,
  wallet: null,
  session: null,
  poll: null,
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

function showWallet() {
  $('addressOut').textContent = state.wallet?.address || '—';
  $('hudAddress').textContent = state.wallet?.address || '—';
}

async function refreshBalance() {
  if (!state.wallet) return;
  const info = await api(`/api/wallet/${state.wallet.address}`);
  $('walletBalOut').textContent = `${info.balance} sats`;
}

function renderSession(session) {
  state.session = session;
  $('hudHandle').textContent = session.handle;
  $('hudBalance').textContent = `${session.balance} sats`;
  $('hudKd').textContent = `${session.kills} / ${session.deaths}`;
  const log = $('eventLog');
  log.innerHTML = '';
  for (const event of session.events || []) {
    const li = document.createElement('li');
    li.textContent = event.message;
    log.appendChild(li);
  }
  if (session.status === 'settled') {
    setStatus('gameStatus', session.payoutTxid ? `Paid out ${session.payoutTxid}` : 'Session settled');
  }
}

async function boot() {
  state.health = await api('/api/health');
  const local = state.health.localSpv;
  $('modeBadge').textContent = local
    ? 'LOCAL SPV TEST MODE — simulated chain, not mainnet'
    : `LIVE ${state.health.mode.toUpperCase()} SPV`;
  $('buyInOut').textContent = `${state.health.buyInSats} sats`;
  $('bountyOut').textContent = `${state.health.fragBountySats} sats`;
  $('escrowOut').textContent = state.health.escrowAddress;
  $('faucetBtn').disabled = !local;

  const stored = loadStoredWif();
  if (stored) {
    try {
      state.wallet = walletFromWif(stored, state.health.mode);
      showWallet();
      await refreshBalance();
    } catch (err) {
      setStatus('walletStatus', err.message, true);
    }
  }
}

$('generateBtn').onclick = async () => {
  state.wallet = generateWallet(state.health.mode);
  storeWif(state.wallet.wif);
  $('wifInput').value = state.wallet.wif;
  showWallet();
  setStatus('walletStatus', 'New WIF generated and saved in localStorage.');
  await refreshBalance();
};

$('importBtn').onclick = async () => {
  try {
    state.wallet = walletFromWif($('wifInput').value, state.health.mode);
    storeWif(state.wallet.wif);
    showWallet();
    setStatus('walletStatus', 'WIF imported.');
    await refreshBalance();
  } catch (err) {
    setStatus('walletStatus', err.message, true);
  }
};

$('refreshBtn').onclick = () => refreshBalance().catch((err) => setStatus('walletStatus', err.message, true));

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

$('buyInBtn').onclick = async () => {
  try {
    if (!state.wallet) throw new Error('Create or import a WIF first');
    $('buyInBtn').disabled = true;
    setStatus('buyInStatus', 'Requesting challenge…');
    const challenge = await api('/api/challenge', { method: 'POST', body: '{}' });
    const signature = signChallenge(state.wallet, challenge.message);
    const walletInfo = await api(`/api/wallet/${state.wallet.address}`);
    const parentBeefByTxid = {};
    for (const utxo of walletInfo.utxos) {
      const parent = await api(`/api/beef/${utxo.txid}`);
      parentBeefByTxid[utxo.txid] = parent.beef;
    }
    setStatus('buyInStatus', 'Signing BEEF buy-in…');
    const buyIn = await buildBuyInBeef({
      wallet: state.wallet,
      utxos: walletInfo.utxos,
      parentBeefByTxid,
      escrowAddress: state.health.escrowAddress,
      buyInSats: state.health.buyInSats,
      feeSats: 50,
    });
    const joined = await api('/api/buyin', {
      method: 'POST',
      body: JSON.stringify({
        nonce: challenge.nonce,
        pubkey: state.wallet.pubkey,
        signature,
        beef: buyIn.beef,
      }),
    });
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

$('cashOutBtn').onclick = async () => {
  releaseGameMouse();
  if (!state.session) return;
  try {
    const result = await api(`/api/session/${state.session.id}/cashout`, { method: 'POST', body: '{}' });
    renderSession(result.session);
    stopPolling();
    if (result.session.payoutBeef) {
      const verified = await verifyReturnedPayout(result.session.payoutBeef);
      setStatus('gameStatus', verified
        ? `Payout ${result.session.payoutTxid} SPV-verified from the returned BEEF.`
        : `Payout ${result.session.payoutTxid} returned as BEEF, but SPV verification failed.`, !verified);
      await refreshBalance().catch(() => {});
    }
  } catch (err) {
    setStatus('gameStatus', err.message, true);
  }
};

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
    '+connect', `${host}:${connect.port}`,
  ];
  setStatus('gameStatus', 'Arena running. Frag paid players to move the bounty.');
  // Demo pak0 is mounted as baseq3, so the client asks for a CD key unless q3key is present.
  // This prototype key only satisfies the local charset check; it is not a retail key.
  const demoKey = '237abcdghjlprstw';
  // The Emscripten factory can resolve while the game loop is still running.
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
