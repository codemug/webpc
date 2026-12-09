import { setupApp } from './common.mjs';
const frame = document.querySelector('#emulatorjs-frame');
const loading = document.querySelector('#emulatorjs-loading');
const status = document.querySelector('#emulatorjs-status');
const retry = document.querySelector('#emulatorjs-retry');
const again = document.querySelector('#emulatorjs-new');
let poll, timeout, ready = false;

function failed() { clearInterval(poll); clearTimeout(timeout); loading.hidden = false; status.textContent = 'EmulatorJS could not load. Retry, or reload WebPC.'; retry.hidden = false; }

// The player page sets body[data-state]: picking until a game is chosen, then loading and running.
// "Open another game" reloads the player: each game runs in a fresh EmulatorJS, which keeps one
// core per page.
function watchState(doc) {
  const sync = () => { again.hidden = doc.body.dataset.state === 'picking'; };
  new MutationObserver(sync).observe(doc.body, { attributes: true, attributeFilter: ['data-state'] });
  sync();
}

// WebPC close hook: closing a window only hides it, so pause the game (EmulatorJS's own pause,
// which the play button undoes on reopen) and suspend its audio. Never blocks the close.
window.pcBeforeClose = () => {
  const win = frame.contentWindow;
  try { if (win?.document?.body?.dataset.state === 'running') win.EJS_emulator?.pause?.(); } catch { /* the suspend below still silences it */ }
  win?.webpcAudio?.suspend();
  return true;
};
window.addEventListener('pagehide', () => { frame.contentWindow?.webpcAudio?.suspend(); });

function monitor() {
  clearInterval(poll); clearTimeout(timeout);
  poll = setInterval(() => {
    try {
      const doc = frame.contentDocument;
      if (!doc || /404|not found/i.test(doc.title)) return;
      if (!doc.querySelector('#webpc-picker') || !doc.body?.dataset.state) return;
      clearInterval(poll); clearTimeout(timeout); loading.hidden = true;
      doc.addEventListener('pointerdown', () => parent.postMessage({ type: 'pc:focus', appId: 'emulatorjs' }, location.origin), true);
      watchState(doc);
      if (!ready) { ready = true; setupApp('emulatorjs'); }
    } catch { failed(); }
  }, 150);
  timeout = setTimeout(failed, 45000);
}
retry.addEventListener('click', () => { retry.hidden = true; status.textContent = 'Loading EmulatorJS…'; frame.src = frame.src; monitor(); });
again.addEventListener('click', () => { again.hidden = true; frame.contentWindow?.webpcAudio?.suspend(); frame.contentWindow.location.reload(); monitor(); });
frame.addEventListener('error', failed);
monitor();
