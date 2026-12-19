/*
 * Three Thirteen — the scoring engine, JavaScript port of three_thirteen.py.
 *
 * PORT, NOT FORK. `three_thirteen.py` is the reference implementation and
 * `test_three_thirteen.py` is the functional spec. Rules change in Python
 * first, are proved by the Python tests, and are only then ported here and
 * proved again by test-three-thirteen.js. See DECISIONS.md (Aug 7, 2026).
 *
 * WHAT THIS FILE IS
 * -----------------
 * The ENGINE only — plain data plus logic, no screen and no prompts. It records
 * each player's penalty points per round, marks who went out first, and keeps
 * running totals. It does not play the game and knows nothing about cards.
 *
 * The Python file carries both the engine and a terminal DRIVER in one module.
 * This port carries the engine alone: index.html is the driver here, and
 * saved-games.js handles persistence (which cannot mirror Python, because
 * localStorage is not a filesystem).
 *
 * Two driver helpers — enteredRounds() and coerceRound() — are ported anyway
 * because the Python test suite covers them. They stay silent rather than
 * printing advisory messages, since a browser has no console-first driver.
 *
 * THREE DESIGN RULES CARRIED OVER UNCHANGED
 * -----------------------------------------
 * 1. SCORES ARE INTEGERS. Arithmetic never has to parse text.
 *
 * 2. "WHO WENT OUT" IS A FACT ABOUT THE ROUND, STORED ONCE. Each round holds
 *    exactly one winner pointer, not a flag copied onto every player's cell, so
 *    a round can never contain two contradictory winners. The asterisk is
 *    DERIVED from that winner at display time, and the winner's score is 0.
 *    Other players may also reach 0, but only the first out is starred. This is
 *    database normalization: one fact, one place.
 *
 * 3. THE RULESET IS RECORDED, NOT YET ENFORCED. Each game stores its Ace rules
 *    (penalty 1/10/15 and whether Aces may run high or low) so a saved game
 *    knows how it was played. They become active logic in Phase 2a.
 *
 * Rounds are numbered by cards dealt: round 3 = 3 cards ... round 13 = 13.
 * Eleven rounds in total. Low total wins.
 */

/* ------------------------------------------------------------------ */
/* ENGINE — error types                                                */
/* ------------------------------------------------------------------ */

/*
 * JavaScript has no ValueError or KeyError, so the port defines them. Keeping
 * the two distinct preserves a real distinction in the spec: a KeyError means
 * "no such player", a ValueError means "the value itself is unacceptable".
 * The tests assert on which one is thrown.
 */

class ValueError extends Error {
  constructor(message) {
    super(message);
    this.name = "ValueError";
  }
}

class KeyError extends Error {
  constructor(message) {
    super(message);
    this.name = "KeyError";
  }
}

/* ------------------------------------------------------------------ */
/* ENGINE — constants                                                  */
/* ------------------------------------------------------------------ */

/** The eleven rounds, named by the number of cards dealt: 3, 4, ... 13. */
const ROUNDS = [3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13];

/** Three Thirteen needs at least two players (you cannot play it solo). */
const MIN_PLAYERS = 2;

/** The three permitted Ace penalty values (see Ruleset below). */
const ACE_VALUES = [1, 10, 15];

/** Bumped if the saved-game JSON layout ever changes, so old files stay readable. */
const SCHEMA_VERSION = 1;

/* ------------------------------------------------------------------ */
/* ENGINE — small helpers the Python standard library provided free    */
/* ------------------------------------------------------------------ */

/**
 * Python's bare `name.split()` splits on any run of whitespace and discards
 * empty pieces. JavaScript's `split(" ")` does neither, so a name typed with a
 * double space would yield an empty part and a wrong initial. This restores
 * Python's behaviour.
 */
function words(name) {
  return name.trim().split(/\s+/).filter((w) => w.length > 0);
}

/**
 * The port of Python's `sorted(positions, key=lambda i: (names[i].lower(), i))`:
 * rank colliding players alphabetically (case-insensitive) by full name, with
 * entry order breaking exact-name ties.
 *
 * Uses plain `<` rather than localeCompare, deliberately. Python compares
 * strings by code point; JavaScript's `<` compares by UTF-16 code unit, which
 * agrees with Python for ordinary names. localeCompare would NOT agree — it
 * applies locale collation rules and would silently diverge from the spec.
 */
function rankedByName(positions, fullNames) {
  return positions.slice().sort((a, b) => {
    const na = fullNames[a].toLowerCase();
    const nb = fullNames[b].toLowerCase();
    if (na < nb) return -1;
    if (na > nb) return 1;
    return a - b; // exact-name tie: earlier entry takes the lower number
  });
}

/**
 * Local-time timestamp in Python's `isoformat(timespec="seconds")` shape,
 * e.g. "2026-08-07T07:45:14".
 *
 * Not toISOString(): that returns UTC with a trailing "Z", which would record
 * a different wall-clock time than the Python driver writes for the same game.
 */
function timestampNow(now) {
  const d = now || new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return (
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` +
    `T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
  );
}

/* ------------------------------------------------------------------ */
/* ENGINE — data structures                                            */
/* ------------------------------------------------------------------ */

/**
 * One participant.
 *
 * playerId : the full name exactly as typed (e.g. "Chris Mercer").
 * pnx      : a short, unique handle derived from it (e.g. "CM1"), used to label
 *            the player's row so the grid stays narrow.
 */
class Player {
  constructor(playerId, pnx) {
    this.playerId = playerId;
    this.pnx = pnx;
  }
}

/**
 * The Ace house rules chosen once, at the start of a game.
 *
 * aceValue     : penalty for an unmatched Ace — 1, 10, or 15.
 * aceHighOrLow : true  -> Aces may run high OR low (A-2-3 and Q-K-A).
 *                false -> Aces run low only (A-2-3); Q-K-A is not a run.
 *
 * Standard coupling: value 1 means low-only; value 15 means high-or-low. The
 * house value 10 is not in the rulebook, so its run direction is chosen
 * explicitly when the game is set up.
 *
 * Takes an options object because JavaScript has no keyword arguments; this
 * keeps `new Ruleset({ aceValue: 15 })` as readable as the Python call.
 */
class Ruleset {
  constructor(options) {
    const opts = options || {};
    this.aceValue = opts.aceValue === undefined ? 1 : opts.aceValue;
    this.aceHighOrLow = opts.aceHighOrLow === undefined ? false : opts.aceHighOrLow;

    // The port of Python's __post_init__ validation.
    if (!ACE_VALUES.includes(this.aceValue)) {
      throw new ValueError(
        `Ace value must be one of ${ACE_VALUES.join(", ")} (got ${this.aceValue}).`
      );
    }
  }

  /**
   * Build a Ruleset from a chosen Ace value, applying the standard coupling.
   *
   * aceValue      : 1, 10, or 15.
   * tenAllowsBoth : only consulted when aceValue === 10 — true if, for this
   *                 house game, Aces may be used in both high and low runs.
   */
  static fromChoice(aceValue, tenAllowsBoth) {
    if (aceValue === 1) {
      return new Ruleset({ aceValue: 1, aceHighOrLow: false }); // low only
    }
    if (aceValue === 15) {
      return new Ruleset({ aceValue: 15, aceHighOrLow: true }); // high or low
    }
    if (aceValue === 10) {
      return new Ruleset({ aceValue: 10, aceHighOrLow: Boolean(tenAllowsBoth) });
    }
    throw new ValueError(
      `Ace value must be one of ${ACE_VALUES.join(", ")} (got ${aceValue}).`
    );
  }

  /** A one-line, human-readable summary for display and listings. */
  describe() {
    const runs = this.aceHighOrLow
      ? "Aces high or low (A-2-3 and Q-K-A)"
      : "Aces low only (A-2-3)";
    return `Ace = ${this.aceValue} point(s); ${runs}.`;
  }
}

/* ------------------------------------------------------------------ */
/* ENGINE — deriving short names (pnx)                                 */
/* ------------------------------------------------------------------ */

/**
 * Turn a list of full names into compact handles (pnx), as a batch.
 *
 * The handle is built for fast end-of-round data entry — the fewest keystrokes
 * that still names the right player.
 *
 * Rule:
 *   * "First Last" -> the two initials, uppercased ("Chris Mercer" -> "CM").
 *   * "First"      -> the first two letters, uppercased ("Madonna"    -> "MA").
 * Then disambiguate: a base shared by two or more players is numbered in
 * ALPHABETICAL order of the full name — "CM1", "CM2", ... — while a base owned
 * by exactly one player stays bare ("BJ"). Alphabetical (not seating) order
 * means "Cheryl Mercer" becomes CM1 and "Chris Mercer" CM2, regardless of
 * who was entered first.
 *
 * Why batch, not one-at-a-time: a player's number depends on who ELSE shares
 * the base and how all their names sort, so the whole roster is examined before
 * any handle is assigned.
 *
 * Returns an array of handles parallel to `fullNames`.
 */
function makeShortNames(fullNames) {
  function baseOf(name) {
    const parts = words(name);
    if (parts.length >= 2) {
      return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
    }
    return parts[0].slice(0, 2).toUpperCase();
  }

  const bases = fullNames.map(baseOf);

  // Group the entry positions sharing each base. A Map is used rather than a
  // plain object so insertion order is guaranteed and no key can collide with
  // something inherited from Object.prototype.
  const groups = new Map();
  bases.forEach((base, i) => {
    if (!groups.has(base)) groups.set(base, []);
    groups.get(base).push(i);
  });

  const handles = new Array(fullNames.length).fill(null);
  for (const [base, positions] of groups) {
    if (positions.length === 1) {
      handles[positions[0]] = base;
      continue;
    }
    // Number the colliding players in ranked order, while keeping each handle
    // in its original entry slot.
    rankedByName(positions, fullNames).forEach((i, index) => {
      handles[i] = `${base}${index + 1}`;
    });
  }
  return handles;
}

/**
 * Turn a list of full names into friendly, first-name display labels.
 *
 * The counterpart to makeShortNames(): where pnx ("CM1") is built for the
 * narrow grid and fast typing, this label is built for the scorekeeper to READ
 * a round's standings aloud. So it leads with the first name and adds only as
 * much as is needed to tell two players apart.
 *
 * Escalation, applied per first-name group:
 *   * unique first name           -> the first name alone ("Cheryl", "Chris").
 *   * shared first name           -> add the last initial, spaced ("Chris M").
 *   * shared first + last initial -> number them, no space ("Chris M1", ...).
 *     (Identical full names are just the most extreme case of this; players
 *     with no last name escalate straight to a spaced number, "Madonna 1".)
 *
 * Numbering order matches makeShortNames: alphabetical by full name
 * (case-insensitive), entry order breaking exact ties, each label kept in its
 * original slot. Returns an array of labels parallel to `fullNames`.
 */
function makeDisplayNames(fullNames) {
  function firstOf(name) {
    return words(name)[0];
  }

  function lastInitialOf(name) {
    const parts = words(name);
    return parts.length >= 2 ? parts[parts.length - 1][0].toUpperCase() : "";
  }

  const labels = new Array(fullNames.length).fill(null);

  // Group entry positions by first name (case-insensitive).
  const byFirst = new Map();
  fullNames.forEach((name, i) => {
    const key = firstOf(name).toLowerCase();
    if (!byFirst.has(key)) byFirst.set(key, []);
    byFirst.get(key).push(i);
  });

  for (const positions of byFirst.values()) {
    if (positions.length === 1) {
      const i = positions[0];
      labels[i] = firstOf(fullNames[i]);
      continue;
    }

    // First name collides. Try the last initial as the distinguisher; only
    // those whose (first, last initial) is itself shared need a number.
    const byInitial = new Map();
    for (const i of positions) {
      const key = lastInitialOf(fullNames[i]);
      if (!byInitial.has(key)) byInitial.set(key, []);
      byInitial.get(key).push(i);
    }

    for (const [initial, sub] of byInitial) {
      if (sub.length === 1 && initial) {
        const i = sub[0];
        labels[i] = `${firstOf(fullNames[i])} ${initial}`;
        continue;
      }
      // Last initials also collide (or are absent): number them.
      rankedByName(sub, fullNames).forEach((i, index) => {
        const first = firstOf(fullNames[i]);
        const number = index + 1;
        labels[i] = initial ? `${first} ${initial}${number}` : `${first} ${number}`;
      });
    }
  }

  return labels;
}

/* ------------------------------------------------------------------ */
/* ENGINE — the scoresheet                                             */
/* ------------------------------------------------------------------ */

/**
 * Holds every player's score for every round, plus each round's winner.
 *
 * Picture a spreadsheet: rows are players, columns are rounds 3..13, plus a
 * derived Total. Adding players adds ROWS; the column count never changes,
 * which is why the table stays readable no matter how many people play.
 *
 * Two parallel stores keep the model normalized:
 *   * scores[pnx][round] -> an integer penalty score.
 *   * winners[round]     -> the pnx of the player who went out first that round
 *                           (or null if the round has no winner yet).
 */
class ScoreSheet {
  constructor(players, ruleset) {
    if (players.length < MIN_PLAYERS) {
      throw new ValueError(
        `Three Thirteen needs at least ${MIN_PLAYERS} players (got ${players.length}).`
      );
    }
    this.players = players;
    this.ruleset = ruleset || new Ruleset();
    this.created = timestampNow();

    // Every score starts at 0; every round starts with no winner.
    this.scores = {};
    for (const p of players) {
      this.scores[p.pnx] = {};
      for (const r of ROUNDS) this.scores[p.pnx][r] = 0;
    }
    this.winners = {};
    for (const r of ROUNDS) this.winners[r] = null;
  }

  // --- low-level recording -------------------------------------------

  /** Write one player's penalty score for one round (validated). */
  setScore(pnx, roundNumber, score) {
    if (!(pnx in this.scores)) {
      throw new KeyError(`No such player: '${pnx}'`);
    }
    if (!ROUNDS.includes(roundNumber)) {
      throw new ValueError(
        `Round must be ${ROUNDS[0]}..${ROUNDS[ROUNDS.length - 1]} (got ${roundNumber}).`
      );
    }
    if (score < 0) {
      throw new ValueError(`Score cannot be negative (got ${score}).`);
    }
    this.scores[pnx][roundNumber] = score;
  }

  /**
   * Record who went out first this round, and zero their score.
   *
   * Going out means every card is melded, so the winner's penalty is 0 by
   * definition. That is enforced here so the "0*" you see is never a typo.
   */
  setWinner(roundNumber, winnerPnx) {
    if (!(winnerPnx in this.scores)) {
      throw new KeyError(`No such player: '${winnerPnx}'`);
    }
    if (!ROUNDS.includes(roundNumber)) {
      throw new ValueError(
        `Round must be ${ROUNDS[0]}..${ROUNDS[ROUNDS.length - 1]} (got ${roundNumber}).`
      );
    }
    this.winners[roundNumber] = winnerPnx;
    this.scores[winnerPnx][roundNumber] = 0;
  }

  // --- whole-round recording (what the driver uses) ------------------

  /**
   * Record one complete round: the non-winners' scores plus the winner.
   *
   * roundNumber : 3..13.
   * scores      : an object of {pnx: penalty} for the NON-winning players. A
   *               value for the winner, if present, is ignored — the winner is
   *               always 0.
   * winnerPnx   : the player who went out first. Required: it is the one fact
   *               that cannot be derived from the scores, because several
   *               players may share a score of 0.
   */
  recordRound(roundNumber, scores, winnerPnx) {
    if (!(winnerPnx in this.scores)) {
      throw new KeyError(`No such player: '${winnerPnx}'`);
    }
    if (!ROUNDS.includes(roundNumber)) {
      throw new ValueError(
        `Round must be ${ROUNDS[0]}..${ROUNDS[ROUNDS.length - 1]} (got ${roundNumber}).`
      );
    }

    const nonWinners = this.players
      .map((p) => p.pnx)
      .filter((pnx) => pnx !== winnerPnx);
    const missing = nonWinners.filter((pnx) => !(pnx in scores));
    if (missing.length > 0) {
      throw new ValueError(`Missing scores for non-winners: ${missing.join(", ")}`);
    }

    for (const pnx of nonWinners) {
      this.setScore(pnx, roundNumber, scores[pnx]);
    }
    this.setWinner(roundNumber, winnerPnx); // also zeros the winner
  }

  // --- computing -------------------------------------------------------

  /** A player's running total: the sum of all their round scores. */
  total(pnx) {
    let sum = 0;
    for (const r of ROUNDS) sum += this.scores[pnx][r];
    return sum;
  }

  /**
   * The pnx currently winning the GAME (the LOWEST total). Low wins.
   *
   * On a tie, returns the first such player in play order — fine for a status
   * indicator. The strict `<` is what keeps the FIRST minimum, matching
   * Python's min().
   */
  leader() {
    let best = this.players[0];
    let bestTotal = this.total(best.pnx);
    for (const p of this.players.slice(1)) {
      const t = this.total(p.pnx);
      if (t < bestTotal) {
        best = p;
        bestTotal = t;
      }
    }
    return best.pnx;
  }

  /**
   * [pnx, total] pairs sorted by running total ascending (winner first).
   *
   * Distinct from render(), which lists rows in seating order. This is the
   * read-aloud order: lowest total at the top, because low wins. Ties keep
   * seating order (JavaScript's sort is stable, as Python's is), matching
   * leader()'s tie rule.
   */
  standings() {
    return this.players
      .map((p) => [p.pnx, this.total(p.pnx)])
      .sort((a, b) => a[1] - b[1]);
  }

  /**
   * The pnx of the player who deals a given round.
   *
   * SEATING ORDER IS THE ORDER PLAYERS WERE ENTERED, and the deal rotates one
   * seat per round: the 3-card round is dealt by the first seat, the 4-card
   * round by the second, wrapping round the table at the end. So with six
   * players the first seat also deals the 9-card round.
   *
   * A WARNING ABOUT TWO DIFFERENT "ROUND NUMBERS". This engine keys rounds by
   * the number of CARDS DEALT (3..13) and, unhelpfully, calls that the round
   * number. Players at the table count rounds 1..11: their round 1 is the
   * 3-card round, their round 11 is the 13-card round. The two scales differ
   * by 2 and must never be confused.
   *
   * Drivers should therefore say "9 cards", not "round 9" — the card count is
   * what players actually track, because the hand size sets that round's wild
   * card. Where an ordinal is genuinely wanted, it is roundNumber - 2.
   *
   * Derived, never stored — the same philosophy as the asterisk. Reseating the
   * players changes every dealer automatically.
   */
  dealerForRound(roundNumber) {
    if (!ROUNDS.includes(roundNumber)) {
      throw new ValueError(
        `Round must be ${ROUNDS[0]}..${ROUNDS[ROUNDS.length - 1]} (got ${roundNumber}).`
      );
    }
    return this.players[ROUNDS.indexOf(roundNumber) % this.players.length].pnx;
  }

  /**
   * Map each player's pnx to a friendly first-name label for reading aloud.
   *
   * Derived from the full names at call time (like the asterisk in render()),
   * so it is stored nowhere and changes nothing in the save file. Used by the
   * standings echo; the grid and saved games keep the compact pnx.
   */
  displayNames() {
    const labels = makeDisplayNames(this.players.map((p) => p.playerId));
    const out = {};
    this.players.forEach((p, i) => {
      out[p.pnx] = labels[i];
    });
    return out;
  }

  // --- displaying ------------------------------------------------------

  /**
   * Build the scoresheet as a neatly aligned block of text.
   *
   * The asterisk is added HERE, at display time, by checking each round's
   * winner. It is stored nowhere in the scores.
   */
  render() {
    const labelWidth = Math.max(
      "PN/RND".length,
      ...this.players.map((p) => p.pnx.length)
    );
    const colWidth = 5;

    const cellText = (pnx, r) => {
      // The "*" is derived: this cell is starred only if its player is this
      // round's recorded winner.
      const star = this.winners[r] === pnx ? "*" : "";
      return `${this.scores[pnx][r]}${star}`;
    };

    let header = "PN/RND".padEnd(labelWidth);
    for (const r of ROUNDS) header += String(r).padStart(colWidth);
    header += "Total".padStart(colWidth + 1);

    const lines = [header, "-".repeat(header.length)];

    for (const p of this.players) {
      let row = p.pnx.padEnd(labelWidth);
      for (const r of ROUNDS) row += cellText(p.pnx, r).padStart(colWidth);
      row += String(this.total(p.pnx)).padStart(colWidth + 1);
      lines.push(row);
    }

    const leaderPnx = this.leader();
    lines.push("");
    lines.push(
      `Currently winning (lowest total): ${leaderPnx} ` +
        `with ${this.total(leaderPnx)} points.`
    );
    lines.push(`Ruleset: ${this.ruleset.describe()}`);
    lines.push("( * = went out first that round )");
    return lines.join("\n");
  }

  // --- convenience constructor ----------------------------------------

  /**
   * Build a ScoreSheet from a list of full-name strings.
   *
   * Derives each player's short name (handling collisions), then constructs the
   * sheet. This is the bridge the driver uses after collecting names.
   */
  static fromNames(names, ruleset) {
    const handles = makeShortNames(names);
    const players = names.map((name, i) => new Player(name, handles[i]));
    return new ScoreSheet(players, ruleset);
  }

  // --- persistence (turning a game into JSON and back) ----------------

  /**
   * Return a JSON-serializable snapshot of the whole game.
   *
   * The winner is stored ONCE per round (matching the model), never copied into
   * the cells. The shape is byte-for-byte the same as Python's to_dict(), so a
   * game saved by either side is readable by the other.
   */
  toDict(label) {
    const rounds = {};
    for (const r of ROUNDS) {
      const scores = {};
      for (const p of this.players) scores[p.pnx] = this.scores[p.pnx][r];
      rounds[String(r)] = { winner: this.winners[r], scores: scores };
    }
    return {
      schema_version: SCHEMA_VERSION,
      label: label || "",
      created: this.created,
      finished: timestampNow(),
      ruleset: {
        ace_value: this.ruleset.aceValue,
        ace_high_or_low: this.ruleset.aceHighOrLow,
      },
      players: this.players.map((p) => ({ player_id: p.playerId, pnx: p.pnx })),
      rounds: rounds,
    };
  }

  /** Rebuild a ScoreSheet from a snapshot produced by toDict(). */
  static fromDict(data) {
    const players = data.players.map((d) => new Player(d.player_id, d.pnx));
    const rs = data.ruleset || {};
    const ruleset = new Ruleset({
      aceValue: rs.ace_value === undefined ? 1 : rs.ace_value,
      aceHighOrLow: rs.ace_high_or_low === undefined ? false : rs.ace_high_or_low,
    });
    const sheet = new ScoreSheet(players, ruleset);
    if (data.created) sheet.created = data.created;

    for (const roundStr of Object.keys(data.rounds)) {
      const r = parseInt(roundStr, 10);
      const rd = data.rounds[roundStr];
      for (const pnx of Object.keys(rd.scores)) {
        sheet.scores[pnx][r] = rd.scores[pnx];
      }
      if (rd.winner) sheet.winners[r] = rd.winner;
    }
    return sheet;
  }
}

/* ------------------------------------------------------------------ */
/* DRIVER HELPERS — ported because the Python test suite covers them   */
/* ------------------------------------------------------------------ */

/** The rounds already recorded (those with a winner), in ascending order. */
function enteredRounds(sheet) {
  return ROUNDS.filter((r) => sheet.winners[r] !== null && sheet.winners[r] !== undefined);
}

/**
 * Parse a round-number string, requiring it to be an entered round.
 * Returns the number, or null if it is not a number or not yet recorded.
 *
 * Silent by design: Python's version prints an advisory line for a terminal
 * driver, but a browser driver shows its own message from the returned null.
 */
function coerceRound(raw, entered) {
  const value = parseInt(raw, 10);
  if (Number.isNaN(value) || String(value) !== String(raw).trim()) return null;
  if (!entered.includes(value)) return null;
  return value;
}
