/**
 * Groove and fill library.
 *
 * Patterns are written as 16-character strings, one per sixteenth note, so
 * they read like a drum chart rather than a data structure:
 *
 *   '-' rest        '.' soft (ghost)     'x' normal
 *   'X' accent      'o' open hat         'r' rim / cross-stick
 *
 * Each style provides a ladder of intensity levels. The brain picks a rung
 * from what it hears and slides up or down it as the playing changes.
 */

const V = { '.': 0.32, x: 0.72, X: 1.0, o: 0.85, r: 0.55 };

export function parseRow(row) {
  const out = [];
  for (let i = 0; i < 16; i++) {
    const c = row[i];
    if (!c || c === '-') continue;
    out.push({ step: i, vel: V[c] ?? 0.7, char: c });
  }
  return out;
}

/**
 * @typedef {{ kick:string, snare:string, hat:string, ride?:string, feel?:string }} Groove
 */

export const STYLES = {
  rock: {
    label: 'Rock',
    swing: 0,
    levels: [
      { // 0 — barely there, sticks on the rim
        kick:  'X-------X-------',
        snare: '----r-------r---',
        hat:   'x-------x-------',
        cymbal: null,
      },
      { // 1 — eighth-note hats, straight backbeat
        kick:  'X-------X-------',
        snare: '----X-------X---',
        hat:   'x-x-x-x-x-x-x-x-',
      },
      { // 2 — the default rock beat
        kick:  'X-----X-X-------',
        snare: '----X-------X---',
        hat:   'x-x-x-x-x-x-x-x-',
      },
      { // 3 — driving sixteenth hats, busier kick
        kick:  'X--X--X-X--X----',
        snare: '----X-.-----X-.-',
        hat:   'xxXxxxXxxxXxxxXx',
      },
      { // 4 — flat out, open hat accents
        kick:  'X-X-X-X-X-X-X-X-',
        snare: '----X-------X---',
        hat:   'X-x-X-x-X-x-X-o-',
        cymbal: 'X---------------',
      },
    ],
  },

  pop: {
    label: 'Pop',
    swing: 0,
    levels: [
      { kick: 'X---------------', snare: '----r-------r---', hat: 'x---x---x---x---' },
      { kick: 'X-------X-------', snare: '----X-------X---', hat: 'x-x-x-x-x-x-x-x-' },
      { kick: 'X-----X---X-----', snare: '----X-------X---', hat: 'x-x-x-x-x-x-x-x-' },
      { kick: 'X--X--X---X--X--', snare: '----X-.-----X---', hat: 'xxxxxxxxxxxxxxxx' },
      { kick: 'X--X--X---X--X--', snare: '----X-.---.-X-.-', hat: 'X-x-X-x-X-x-X-o-', cymbal: 'X-------X-------' },
    ],
  },

  funk: {
    label: 'Funk',
    swing: 0.06,
    levels: [
      { kick: 'X-------X-------', snare: '----X-------X---', hat: 'x---x---x---x---' },
      { kick: 'X--X----X-------', snare: '----X-------X---', hat: 'xxxxxxxxxxxxxxxx' },
      { kick: 'X--X--X---X-X---', snare: '----X..-..--X-.-', hat: 'x.x.X.x.x.x.X.x.' },
      { kick: 'X--X-X--X-X--X--', snare: '..--X..-.--.X..-', hat: 'x.X.x.x.X.x.x.X.' },
      { kick: 'X-XX-X-XX-X--XX-', snare: '..-.X..X.-.-X.-X', hat: 'X.x.X.x.X.x.X.o.' },
    ],
  },

  blues: {
    label: 'Blues shuffle',
    swing: 0.34,
    levels: [
      { kick: 'X-------X-------', snare: '----r-------r---', hat: 'x--x--x--x--x--x' },
      { kick: 'X-------X-------', snare: '----X-------X---', hat: 'x--x--x--x--x--x' },
      { kick: 'X-----X-X-------', snare: '----X-.-----X---', hat: 'x--x--x--x--x--x' },
      { kick: 'X--X--X-X--X----', snare: '.--.X-.-.--.X-.-', hat: 'X--x--X--x--X--x' },
      { kick: 'X--X--X-X--X--X-', snare: '.--.X-.-.--.X-.-', hat: 'X--x--X--x--X--o', cymbal: 'X---------------' },
    ],
  },

  ballad: {
    label: 'Ballad',
    swing: 0,
    levels: [
      { kick: 'X---------------', snare: '------------r---', hat: 'x-------x-------' },
      { kick: 'X-------X-------', snare: '----r-------r---', hat: 'x---x---x---x---' },
      { kick: 'X-------X-------', snare: '----X-------X---', hat: 'x---x---x---x---' },
      { kick: 'X-----X-X-------', snare: '----X-------X---', hat: 'x-x-x-x-x-x-x-x-' },
      { kick: 'X-----X-X-----X-', snare: '----X-.-----X---', hat: 'x-x-x-x-x-x-x-x-', cymbal: 'X---------------' },
    ],
  },

  metal: {
    label: 'Metal',
    swing: 0,
    levels: [
      { kick: 'X-------X-------', snare: '----X-------X---', hat: 'x---x---x---x---' },
      { kick: 'X-X-----X-X-----', snare: '----X-------X---', hat: 'x-x-x-x-x-x-x-x-' },
      { kick: 'X-XX--X-X-XX----', snare: '----X-------X---', hat: 'xxxxxxxxxxxxxxxx' },
      { kick: 'XXXXXXXXXXXXXXXX', snare: '----X-------X---', hat: 'x-x-x-x-x-x-x-x-', cymbal: 'X-------X-------' },
      { kick: 'XXXXXXXXXXXXXXXX', snare: '--X---X---X---X-', hat: 'X-X-X-X-X-X-X-X-', cymbal: 'X---X---X---X---' },
    ],
  },

  jazz: {
    label: 'Jazz',
    swing: 0.32,
    levels: [
      { kick: '----------------', snare: '------------.---', hat: '----x-------x---', ride: 'x-----x--x------' },
      { kick: 'X-------X-------', snare: '---.------.-----', hat: '----x-------x---', ride: 'x--x--x--x--x--x' },
      { kick: '--------X-------', snare: '--.---.---.---.-', hat: '----x-------x---', ride: 'x--x--x--x--x--x' },
      { kick: 'X-----X---X-----', snare: '.-.-X-.-.-.-X-.-', hat: '----x-------x---', ride: 'X--x--X--x--X--x' },
      { kick: 'X--X--X---X--X--', snare: '.-X-.-X-.-X-.-X-', hat: '----x-------x---', ride: 'X--X--X--X--X--X' },
    ],
  },

  bossa: {
    label: 'Bossa',
    swing: 0,
    levels: [
      { kick: 'X-----X---------', snare: '----------------', hat: 'x-x-x-x-x-x-x-x-' },
      { kick: 'X-----X---X---X-', snare: '---r--r---r--r--', hat: 'x-x-x-x-x-x-x-x-' },
      { kick: 'X-----X---X---X-', snare: '--r--r---r--r---', hat: 'x-x-x-x-x-x-x-x-', ride: 'x-x-x-x-x-x-x-x-' },
      { kick: 'X-----X---X---X-', snare: '--r--r---r--r-r-', hat: 'x-x-x-x-x-x-x-x-', ride: 'X-x-x-X-x-x-X-x-' },
      { kick: 'X-----X---X---X-', snare: '--r-Xr---r--X-r-', hat: 'xxxxxxxxxxxxxxxx', ride: 'X-x-x-X-x-x-X-x-' },
    ],
  },
};

/**
 * Fills, keyed by how many sixteenths they occupy at the end of a bar.
 * `intensity` is the minimum level at which the fill makes sense.
 */
export const FILLS = [
  // 2 beats
  { steps: 8, intensity: 0, events: [
    { i: 'snare', step: 0, vel: 0.6 }, { i: 'snare', step: 4, vel: 0.75 },
  ]},
  { steps: 8, intensity: 1, events: [
    { i: 'snare', step: 0, vel: 0.7 }, { i: 'snare', step: 2, vel: 0.5 },
    { i: 'tom2', step: 4, vel: 0.8 }, { i: 'tom3', step: 6, vel: 0.9 },
  ]},
  { steps: 8, intensity: 2, events: [
    { i: 'snare', step: 0, vel: 0.8 }, { i: 'snare', step: 1, vel: 0.45 },
    { i: 'snare', step: 2, vel: 0.7 }, { i: 'tom1', step: 3, vel: 0.7 },
    { i: 'tom2', step: 4, vel: 0.85 }, { i: 'tom2', step: 5, vel: 0.6 },
    { i: 'tom3', step: 6, vel: 0.95 }, { i: 'tom3', step: 7, vel: 0.7 },
  ]},
  // 1 beat
  { steps: 4, intensity: 0, events: [
    { i: 'snare', step: 0, vel: 0.65 }, { i: 'snare', step: 2, vel: 0.8 },
  ]},
  { steps: 4, intensity: 1, events: [
    { i: 'snare', step: 0, vel: 0.6 }, { i: 'snare', step: 1, vel: 0.45 },
    { i: 'tom2', step: 2, vel: 0.8 }, { i: 'tom3', step: 3, vel: 0.9 },
  ]},
  { steps: 4, intensity: 3, events: [
    { i: 'snare', step: 0, vel: 0.9 }, { i: 'snare', step: 1, vel: 0.9 },
    { i: 'snare', step: 2, vel: 0.95 }, { i: 'snare', step: 3, vel: 1.0 },
  ]},
  // full bar
  { steps: 16, intensity: 2, events: [
    { i: 'snare', step: 0, vel: 0.85 }, { i: 'snare', step: 2, vel: 0.5 },
    { i: 'tom1', step: 4, vel: 0.8 }, { i: 'tom1', step: 5, vel: 0.55 },
    { i: 'tom2', step: 6, vel: 0.85 }, { i: 'snare', step: 8, vel: 0.9 },
    { i: 'snare', step: 9, vel: 0.55 }, { i: 'tom2', step: 10, vel: 0.8 },
    { i: 'tom3', step: 12, vel: 0.9 }, { i: 'tom3', step: 13, vel: 0.7 },
    { i: 'tom3', step: 14, vel: 1.0 }, { i: 'snare', step: 15, vel: 0.8 },
  ]},
  { steps: 16, intensity: 3, events: [
    { i: 'snare', step: 0, vel: 0.7 }, { i: 'snare', step: 1, vel: 0.7 },
    { i: 'snare', step: 2, vel: 0.7 }, { i: 'snare', step: 3, vel: 0.75 },
    { i: 'tom1', step: 4, vel: 0.8 }, { i: 'tom1', step: 5, vel: 0.8 },
    { i: 'tom1', step: 6, vel: 0.85 }, { i: 'tom1', step: 7, vel: 0.85 },
    { i: 'tom2', step: 8, vel: 0.85 }, { i: 'tom2', step: 9, vel: 0.85 },
    { i: 'tom2', step: 10, vel: 0.9 }, { i: 'tom2', step: 11, vel: 0.9 },
    { i: 'tom3', step: 12, vel: 0.95 }, { i: 'tom3', step: 13, vel: 0.95 },
    { i: 'tom3', step: 14, vel: 1.0 }, { i: 'tom3', step: 15, vel: 1.0 },
  ]},
];

/** A build that ramps across the last bar before a predicted section change. */
export const BUILD_FILL = {
  steps: 16,
  events: Array.from({ length: 16 }, (_, i) => ({
    i: 'snare',
    step: i,
    vel: 0.35 + (i / 15) * 0.65,
  })),
};

export function pickFill(steps, intensity, rng) {
  const pool = FILLS.filter((f) => f.steps === steps && f.intensity <= intensity);
  if (pool.length === 0) return FILLS.find((f) => f.steps === steps) || null;
  return pool[Math.floor(rng() * pool.length)];
}
