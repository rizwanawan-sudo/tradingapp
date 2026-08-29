/**
 * Chord and key estimation from the chroma stream.
 *
 * The drummer does not need to name the chord to play well, but it needs to
 * know *when the harmony moves*, because chord changes mark phrase and bar
 * boundaries better than anything else in a solo guitar signal.
 */

export const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

// Interval sets, weighted so the third carries the quality decision.
const TEMPLATES = [
  { name: '',      iv: [[0, 1], [4, 0.9], [7, 0.8]] },                 // major
  { name: 'm',     iv: [[0, 1], [3, 0.9], [7, 0.8]] },                 // minor
  { name: '5',     iv: [[0, 1], [7, 0.9]] },                           // power chord
  { name: '7',     iv: [[0, 1], [4, 0.8], [7, 0.6], [10, 0.7]] },
  { name: 'm7',    iv: [[0, 1], [3, 0.8], [7, 0.6], [10, 0.7]] },
  { name: 'maj7',  iv: [[0, 1], [4, 0.8], [7, 0.6], [11, 0.7]] },
  { name: 'sus4',  iv: [[0, 1], [5, 0.9], [7, 0.8]] },
];

const KRUMHANSL_MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const KRUMHANSL_MINOR = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

export class ChordTracker {
  constructor() {
    this.smooth = new Float32Array(12);
    this.keyHist = new Float32Array(12);
    this.current = null;        // { root, quality, label, confidence }
    this.previous = null;
    this.lastChangeTime = 0;
    this.stableFor = 0;
    this._candidate = null;
    this._candidateCount = 0;
    this.key = null;
  }

  /**
   * @returns {null | { label, time, root, quality }} when the *root* changes.
   *   Quality-only reinterpretations (A5 settling into Am as the strum decays
   *   and the third comes through) update the reported label but are not
   *   chord changes, and must not be fed to the downbeat estimator.
   */
  push(time, chroma, rms) {
    if (rms < 0.006) {
      // Silence: let the estimate decay but do not report a change.
      for (let i = 0; i < 12; i++) this.smooth[i] *= 0.97;
      return null;
    }

    // ~250 ms integration: long enough to fill in an arpeggio, short enough
    // to catch a chord change before the next bar.
    const a = 0.08;
    for (let i = 0; i < 12; i++) {
      this.smooth[i] += (chroma[i] - this.smooth[i]) * a;
      this.keyHist[i] = this.keyHist[i] * 0.9995 + chroma[i] * 0.0005;
    }

    const best = this.matchChord(this.smooth);
    if (!best) return null;

    // Require a few consecutive agreeing frames before committing, so a
    // passing note inside a riff does not read as a new chord.
    if (!this._candidate || this._candidate.label !== best.label) {
      this._candidate = best;
      this._candidateCount = 1;
      return null;
    }
    this._candidateCount++;

    const sameRoot = this.current && this.current.root === best.root;
    // Re-voicing the same root needs more convincing than a new root does.
    const needed = sameRoot ? 18 : best.confidence > 0.55 ? 6 : 12;
    if (this._candidateCount < needed) return null;

    if (this.current && this.current.label === best.label) {
      this.stableFor = time - this.lastChangeTime;
      return null;
    }

    const rootChanged = !this.current || this.current.root !== best.root;
    this.previous = this.current;
    this.current = best;
    this.updateKey();

    if (!rootChanged) return null;

    this.lastChangeTime = time;
    this.stableFor = 0;
    return { label: best.label, time, root: best.root, quality: best.quality };
  }

  matchChord(chroma) {
    let sum = 0;
    for (let i = 0; i < 12; i++) sum += chroma[i];
    if (sum < 1e-6) return null;

    let best = null, bestScore = -1, secondScore = -1;
    for (let root = 0; root < 12; root++) {
      for (const tpl of TEMPLATES) {
        let score = 0, norm = 0;
        for (const [iv, w] of tpl.iv) {
          score += chroma[(root + iv) % 12] * w;
          norm += w;
        }
        score /= norm;
        // Penalise energy sitting outside the chord tones.
        let outside = 0;
        for (let i = 0; i < 12; i++) {
          if (!tpl.iv.some(([iv]) => (root + iv) % 12 === i)) outside += chroma[i];
        }
        score -= outside * 0.35;

        if (score > bestScore) {
          secondScore = bestScore;
          bestScore = score;
          best = { root, quality: tpl.name, label: NOTE_NAMES[root] + tpl.name };
        } else if (score > secondScore) {
          secondScore = score;
        }
      }
    }
    if (!best) return null;
    best.confidence = Math.max(0, Math.min(1, (bestScore - Math.max(0, secondScore)) * 6));
    best.score = bestScore;
    return best;
  }

  updateKey() {
    let bestScore = -Infinity, bestKey = null;
    for (let tonic = 0; tonic < 12; tonic++) {
      for (const [profile, mode] of [[KRUMHANSL_MAJOR, 'major'], [KRUMHANSL_MINOR, 'minor']]) {
        let dot = 0, pn = 0, cn = 0;
        for (let i = 0; i < 12; i++) {
          const c = this.keyHist[(tonic + i) % 12];
          dot += c * profile[i];
          pn += profile[i] * profile[i];
          cn += c * c;
        }
        const score = dot / (Math.sqrt(pn * cn) + 1e-12);
        if (score > bestScore) {
          bestScore = score;
          bestKey = { tonic, mode, label: NOTE_NAMES[tonic] + (mode === 'minor' ? 'm' : '') };
        }
      }
    }
    this.key = bestKey;
  }
}
