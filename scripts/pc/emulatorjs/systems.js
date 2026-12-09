// The consoles WebPC's EmulatorJS plays, the core each one runs, and how a game file picks one.
// One source for the player page (served as webpc-systems.js) and for the preparer, which ships
// exactly these cores and nothing else.
export const SYSTEMS = {
  n64: { name: 'Nintendo 64', core: 'mupen64plus_next', extensions: ['z64', 'n64', 'v64'] },
  snes: { name: 'Super Nintendo', core: 'snes9x', extensions: ['sfc', 'smc', 'fig', 'swc'] },
  psx: { name: 'PlayStation', core: 'pcsx_rearmed', extensions: ['bin', 'iso', 'img', 'chd', 'pbp', 'exe'] },
};

// Archives EmulatorJS unpacks itself; their extension does not say which console they hold.
export const ARCHIVE_EXTENSIONS = ['zip', '7z', 'rar'];

const extensionOf = name => {
  const dot = String(name).lastIndexOf('.');
  return dot > 0 ? String(name).slice(dot + 1).toLowerCase() : '';
};

/**
 * Which console plays this file: the chosen one when given, else the one its extension names.
 * Returns { system } on success, or { error } with the sentence to show the user.
 */
export function pickSystem(fileName, chosen = '') {
  if (chosen) return SYSTEMS[chosen] ? { system: chosen } : { error: `Unknown console "${chosen}".` };
  const ext = extensionOf(fileName);
  const system = Object.keys(SYSTEMS).find(id => SYSTEMS[id].extensions.includes(ext));
  if (system) return { system };
  if (ARCHIVE_EXTENSIONS.includes(ext)) return { error: `A .${ext} file can hold a game for any console. Choose the console, then open the file again.` };
  return { error: `${ext ? `.${ext} files are` : 'This file is'} not a supported game. Open a Nintendo 64, Super Nintendo or PlayStation game file.` };
}

/** The extensions the file picker offers. */
export const ACCEPT = [...Object.values(SYSTEMS).flatMap(s => s.extensions), ...ARCHIVE_EXTENSIONS].map(ext => `.${ext}`).join(',');
