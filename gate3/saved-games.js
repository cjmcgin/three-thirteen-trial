/*
 * Three Thirteen — saved-game persistence for the browser.
 *
 * THE ONE FILE THAT IS NOT A FAITHFUL PORT, and deliberately so.
 *
 * In Python, `games_played/` is a real directory and each game is a real file
 * named tt_YYMMDD<letter>.json. A browser has no filesystem, so this module
 * re-implements the same helpers over localStorage instead:
 *
 *     Python                          JavaScript
 *     ------------------------------  ------------------------------------
 *     games_played/ directory         a localStorage store
 *     tt_260807a.json  (file name)    "tt_260807a.json"  (storage KEY)
 *     sheet.save(label, directory)    saveGame(sheet, label, store)
 *     list_game_files(directory)      listGameKeys(store)
 *     load_game(path)                 loadGame(key, store)
 *     delete_game(path)               deleteGame(key, store)
 *
 * The key naming is kept identical to the Python file naming on purpose: a game
 * exported from here can be dropped straight into games_played/ and read by the
 * Python engine, and vice versa, because toDict()/fromDict() agree on the JSON
 * shape. The two apps are separate by design, but their saved games are not
 * incompatible.
 *
 * WHY `store` IS A PARAMETER. Python's save() takes `directory=` so tests can
 * write to a temporary folder instead of the real one. The same seam is kept
 * here: pass any object implementing the localStorage API (getItem, setItem,
 * removeItem, length, key) and this code takes an identical path. The tests
 * pass a MemoryStore; the app passes window.localStorage.
 *
 * Mainframe analogy: same access method, different dataset.
 */

/** The real browser store, when one exists. */
function defaultStore() {
  if (typeof localStorage === "undefined") {
    throw new Error("No localStorage available; pass a store explicitly.");
  }
  return localStorage;
}

/** Only keys in the house style are treated as saved games. */
const GAME_KEY_PATTERN = /^tt_\d{6}[a-z](\d+)?\.json$/;

/** Today's date as YYMMDD in LOCAL time, matching Python's strftime("%y%m%d"). */
function dateStamp(now) {
  const d = now || new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(d.getFullYear() % 100)}${pad(d.getMonth() + 1)}${pad(d.getDate())}`;
}

/**
 * Return saved-game keys, sorted (chronological by name).
 *
 * The port of list_game_files(). Sorting the names sorts by date because the
 * YYMMDD prefix is fixed-width — the same reason it works in Python.
 */
function listGameKeys(store) {
  const s = store || defaultStore();
  const keys = [];
  for (let i = 0; i < s.length; i += 1) {
    const k = s.key(i);
    if (k !== null && GAME_KEY_PATTERN.test(k)) keys.push(k);
  }
  return keys.sort();
}

/**
 * Pick the next free tt_YYMMDD<letter>.json key. The port of _next_game_path():
 * the letter advances per game played that day (a, b, c, ...).
 */
function nextGameKey(store, dateStr) {
  const s = store || defaultStore();
  const letters = "abcdefghijklmnopqrstuvwxyz";
  for (const letter of letters) {
    const candidate = `tt_${dateStr}${letter}.json`;
    if (s.getItem(candidate) === null) return candidate;
  }
  // Extremely unlikely fallback: more than 26 games in one day.
  let n = 1;
  for (;;) {
    const candidate = `tt_${dateStr}z${n}.json`;
    if (s.getItem(candidate) === null) return candidate;
    n += 1;
  }
}

/**
 * Write a game to the store and return the key written.
 * The port of ScoreSheet.save().
 */
function saveGame(sheet, label, store) {
  const s = store || defaultStore();
  const key = nextGameKey(s, dateStamp());
  s.setItem(key, JSON.stringify(sheet.toDict(label), null, 2));
  return key;
}

/** Load one saved game into a ScoreSheet. The port of load_game(). */
function loadGame(key, store) {
  const s = store || defaultStore();
  const raw = s.getItem(key);
  if (raw === null) throw new Error(`No such saved game: ${key}`);
  return ScoreSheet.fromDict(JSON.parse(raw));
}

/** Delete one saved game (one 'row' out of the games 'table'). */
function deleteGame(key, store) {
  const s = store || defaultStore();
  s.removeItem(key);
}

/**
 * Write a later fix into a game that is already saved, under the same key.
 * The label and the finishing time stay as they were. A game that has been
 * deleted is not brought back. Returns true if the saved game was rewritten.
 */
function updateSavedGame(key, sheet, store) {
  const s = store || defaultStore();
  const raw = s.getItem(key);
  if (raw === null) return false;
  const old = JSON.parse(raw);
  const data = sheet.toDict(old.label);
  data.finished = old.finished;
  s.setItem(key, JSON.stringify(data, null, 2));
  return true;
}

/*
 * THE GAME IN PROGRESS. One entry, under a key that GAME_KEY_PATTERN does not
 * match, so the list of saved games never shows it. It holds the game in the
 * saved-game JSON, and the key it was saved under once it is finished (null
 * until then), so a game that comes back is not saved a second time.
 *
 * Mainframe analogy: a checkpoint after every unit of work, and a restart
 * from the last one.
 */
const CURRENT_KEY = "three-thirteen-current";

function storeCurrent(sheet, savedAs, store) {
  const s = store || defaultStore();
  s.setItem(CURRENT_KEY, JSON.stringify({ game: sheet.toDict(), savedAs: savedAs }));
}

/** The stored game as { sheet, savedAs }, or null. Throws if it is damaged. */
function restoreCurrent(store) {
  const s = store || defaultStore();
  const raw = s.getItem(CURRENT_KEY);
  if (raw === null) return null;
  const data = JSON.parse(raw);
  return { sheet: ScoreSheet.fromDict(data.game), savedAs: data.savedAs };
}

function clearCurrent(store) {
  const s = store || defaultStore();
  s.removeItem(CURRENT_KEY);
}

/**
 * A one-line description of a saved game, for the list view.
 * The port of _game_summary_line(); a corrupt entry must not break the list.
 */
function gameSummaryLine(key, store) {
  const s = store || defaultStore();
  try {
    const data = JSON.parse(s.getItem(key));
    const players = data.players.map((p) => p.pnx).join(", ");
    const label = data.label || "(no label)";
    const created = data.created || "?";
    return `${key}  |  ${created}  |  ${label}  |  ${players}`;
  } catch (err) {
    return `${key}  |  (unreadable: ${err.message})`;
  }
}
