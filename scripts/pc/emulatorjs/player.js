// WebPC's EmulatorJS player: the user picks a game file, the console comes from the choice or the
// file's extension, then EmulatorJS starts on that file from a blob: URL (the file never leaves the
// browser). body[data-state] is picking, loading or running, for the WebPC wrapper and the checks.
// It is unset until this module has wired the picker: the picker stays hidden and the wrapper keeps
// its loading screen until then, so a file chosen early is never dropped.
import { SYSTEMS, pickSystem, ACCEPT } from './webpc-systems.js';

const select = document.querySelector('#webpc-system');
const input = document.querySelector('#webpc-file');
const error = document.querySelector('#webpc-error');

for (const [id, { name }] of Object.entries(SYSTEMS)) select.add(new Option(name, id));
input.accept = ACCEPT;

function showError(message) {
  error.textContent = message;
  error.hidden = false;
  input.value = '';
}

function start(file, system) {
  Object.assign(window, {
    EJS_player: '#game',
    EJS_core: SYSTEMS[system].core,
    EJS_gameUrl: URL.createObjectURL(file),
    // The full name, extension included: EmulatorJS writes the game under it, and the cores tell
    // file types (.bin, .chd, .z64, ...) by extension. It also keys this game's saves in the browser.
    EJS_gameName: file.name,
    EJS_pathtodata: 'data/',
    EJS_startOnLoaded: true,
    // English UI with no translation download (WebPC ships no localization files).
    EJS_language: 'en-US',
    EJS_disableAutoLang: false,
    EJS_onGameStart: () => { document.body.dataset.state = 'running'; },
  });
  document.body.dataset.state = 'loading';
  const loader = document.createElement('script');
  loader.src = 'data/loader.js';
  loader.onerror = () => { document.body.dataset.state = 'picking'; showError('EmulatorJS could not load. Reload the window and try again.'); };
  document.body.append(loader);
}

input.addEventListener('change', () => {
  const file = input.files?.[0];
  if (!file) return;
  const picked = pickSystem(file.name, select.value);
  if (picked.error) return showError(picked.error);
  error.hidden = true;
  start(file, picked.system);
});

document.body.dataset.state = 'picking';
