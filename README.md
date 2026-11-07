# Session Drummer

Play guitar into your phone. It works out your tempo, your groove and the
shape of what you're playing, and plays drums behind you — adjusting bar by
bar, and setting up fills *before* the change rather than after it.

It's a web app, so there's nothing to install: open the page on your phone,
allow the microphone, and play. It also installs to the home screen and works
offline.

**Headphones are strongly recommended.** On speakers the phone hears the drums
as well as the guitar; there's a mode for that (below), but headphones are
better.

---

## Running it

Any static file server over HTTPS (or `localhost`) will do — microphone access
requires a secure context.

```bash
npm run serve          # http://localhost:8080
```

To use it on your phone, serve it somewhere with HTTPS. GitHub Pages works
well: push this repository, then enable Pages on the branch in the repository
settings. There is no backend and no build step.

```bash
npm test               # run the analysis test suite
```

---

## How it works

```
 mic ─► AudioWorklet ─► onset ─► tempo ─► beat ─┐
        (FFT, chroma)     │        │       │    │
                          └────────┴───────┤    ├─► brain ─► scheduler ─► kit
                          chords ──────────┤    │   (plans    (times      (sounds
                          structure ───────┴────┘    a bar)    it)         it)
                                                      ▲
                                            predictions, not history
```

### Listening

An **AudioWorklet** (`js/audio/feature-worklet.js`) runs the FFTs on the audio
thread and emits a compact feature frame every 512 samples (~11 ms): RMS,
spectral flux split into three bands, spectral centroid, an estimate of the
fundamental, and a 12-bin chroma vector. Everything downstream works from that
stream, so the main thread never touches raw audio.

It runs two analyses, because the things we want are in tension:

- **Onsets want time resolution**, so flux comes from a short 1024-point
  window (~21 ms).
- **Pitch wants frequency resolution.** 1024 points at 48 kHz is 47 Hz per
  bin, which cannot tell a low E from an F — chroma at that resolution is
  nonsense, which is exactly what it produced until this was fixed. So chroma
  uses a 4096-point window and, rather than summing bins, picks spectral peaks
  and interpolates each one parabolically. That puts a note well inside a
  semitone right down to the bottom of the guitar's range.

There are also two flux envelopes, for the same kind of reason. The log-domain
one is nearly dynamics-independent, which is what you want for deciding
*whether* a note happened. The square-root one keeps the loudness difference
between an accented beat and an offbeat, which is what the tempo tracker needs
for deciding *which* notes are the beat.

**Onset detection** (`analysis/onset.js`) peak-picks the flux against a rolling
*median* threshold — a median rather than a mean, so one loud strum doesn't
raise the bar for the next one. Peak-picking looks one frame back to confirm a
local maximum, which costs ~11 ms of latency and is worth it.

**Tempo** (`analysis/tempo.js`) is the part that took the most work, because
autocorrelation tells you which periods are present and not which one is the
beat. Strummed eighths are exactly as periodic at the eighth, the quarter and
the half, and taking the tallest peak gives you half- and double-time errors
constantly. So autocorrelation only proposes candidates; each is then
evaluated as a real pulse train on two measurements — *salience* (do its
pulses land on the strongest events, or half of them on silence?) and
*evenness* (are its pulses equally strong, or does it alternate?). The beat is
the shortest period that passes both, rejecting any candidate that comes out
noticeably more even when halved.

Two details in there matter more than they look. Candidates are tuned onto
their true fractional period before being judged, since they arrive as
whole-frame lags and a quarter-frame error walks a pulse train off the beat
within a few bars. And pulses are read by interpolating a smoothed envelope
rather than sampling the nearest frame: an onset straddling two frames splits
its energy between them, and at a period of 37.5 frames that rounding
alternates, inventing a strong-weak pattern that halves the tempo. Both were
real bugs, both looked like the music being ambiguous, and the tests in
`test/tempo.test.js` exist to keep them fixed.

A third thing mattered as much as either: the estimate is tracked as a
*hypothesis*, never as a running average. Early updates run on a part-filled
buffer where the true period has too few pulses to be considered at all, so
they favour something faster. Averaging those against the correct reading that
arrives a second later settles on a tempo that is in neither — 62 and 83
average to 67, which matches nothing in the music and which no amount of
further evidence pulls you out of. Small differences now refine the current
reading; a genuinely different one has to recur before it takes over.

Measured over rendered guitar at 13 tempi from 62 to 180 BPM across quarter-,
eighth- and sixteenth-note strumming, updating continuously as the audio
streams in: **39 of 39 within 5% of the true tempo**. Before the hypothesis
change it was 36 of 39. `npm test` covers the same ground far more cheaply by
driving synthetic onset envelopes directly.

**Beat phase** (`analysis/beat.js`) is a phase-locked loop. Each onset near a
grid line nudges phase and period by a small fraction of the error, weighted by
how strong and how well-centred the onset was. The result is a grid that can be
read *into the future*, which is what the scheduler needs — a drummer who waits
to hear a beat before playing it is always late.

The **downbeat** is inferred separately, by accumulating accent strength per
position in the bar and adding a strong vote wherever the harmony changes.
Chord changes land on bar lines far more often than not, and in a solo guitar
signal that's the most reliable cue there is.

**Chords** (`analysis/chords.js`) match the smoothed chroma against templates
for major, minor, power, 7th, m7, maj7 and sus4 shapes, requiring several
agreeing frames before committing so a passing note inside a riff doesn't read
as a chord change. A Krumhansl profile over a long window gives the key.

### Anticipating

`analysis/structure.js` is what makes it a session player instead of a drum
machine. Per bar it records energy, onset density, spectral balance and
chroma, then maintains three live predictions:

- **Progression length** — each bar's chroma is correlated against the bar *N*
  earlier for N in {2,3,4,6,8,12,16}, recent repetitions weighted higher. This
  is how it knows you're playing a 4-bar loop and where you are in it.
- **The next chord** — read straight out of the detected loop.
- **Whether a section change is coming** — combining position in the loop,
  the slope of a least-squares fit through recent bar energies, and how long
  it's been since anything changed. Rising energy is treated asymmetrically:
  the drummer notices a build fast and lets go of it slowly, like a person.

### Playing

`drummer/brain.js` plans one bar at a time, committing it just before the bar
starts — the latest moment, therefore the best-informed one. It picks a style
(eight of them, inferred continuously from tempo, density, low-frequency
weight, swing ratio and dynamic range, or pinned by hand), picks a rung on that
style's five-level intensity ladder, and moves at most one rung per bar,
because real drummers don't jump from brushes to double kick between bars.

Fills are chosen from what's predicted, not what happened: the last bar of the
loop, a bar where a change is likely, or a sustained build all raise the
probability, and the size of the fill scales with how confident and how intense
things are. A build gets a ramped snare crescendo across the whole bar and a
crash on the other side. Predicted changes also open the hats on the last
eighth — the "here it comes" signal.

Patterns live in `drummer/patterns.js` as 16-character strings, one per
sixteenth, so they read like a drum chart:

```js
kick:  'X-----X-X-------',
snare: '----X-------X---',
hat:   'x-x-x-x-x-x-x-x-',
```

`drummer/scheduler.js` turns planned bars into sample-accurate times, only ever
~120 ms ahead so that a phase correction almost always arrives before the note
does. It applies swing by warping position within the beat, and humanises: per-
voice timing spread (kick and snare tight, hats and cymbals looser), the kick
leaning fractionally forward, the backbeat sitting fractionally back, all
scaled by tempo — "laid back" means less at 180 BPM than at 70.

`drummer/kit.js` synthesises the kit outright: pitch-enveloped sines for kick
and toms, detuned shell modes plus filtered noise for the snare, inharmonic
square-oscillator banks for hats and cymbals, and a procedurally generated
room impulse for the reverb send. No samples to ship, and velocity shapes
timbre continuously instead of crossfading between a few recorded layers —
which is most of what makes programmed drums sound programmed.

### Not hearing itself

On speakers the microphone hears the kit as well as the guitar. Every
scheduled hit is registered with the onset detector as a **mask**, so flux is
discounted in the window where our own hit dominates.

The trap, and it cost a real bug: the drummer plays *on the beat*, which is
exactly where the guitar's most important onsets are. Masking hard enough to
erase a snare erases the strum underneath it, the onset envelope loses its
beat-level accents, and the tempo tracker halves — then the drums play along
to the error, which reinforces it. Driving the app in a browser against a
steady 100 BPM take, the original version read 50 BPM on half the samples;
with masking off it was right every time.

So masking is off unless you say you are on speakers, it is capped at half
depth, and it never touches the accent envelope the tempo tracker reads.
Masking is there to stop the kit being *detected as a strum*, which is a
question about peaks; the accent envelope is a question about how strong each
beat is, and bleed that reaches it arrives on the beat and so reinforces the
reading rather than fighting it. Speaker mode also enables the browser's own
echo cancellation, which is left off otherwise because it chews the
transients onset detection depends on.

---

## Settings worth knowing

| Setting | What it's for |
| --- | --- |
| **Style** | Pin a groove, or leave on auto to let it follow you |
| **Intensity** | Pin a level, or let it track how hard you're playing |
| **Fills** | How eager the drummer is. Zero switches fills off entirely |
| **Humanize** | Timing and velocity spread. Zero is machine-tight |
| **Variation** | How much bars differ from each other |
| **Latency trim** | Nudge the drums earlier or later if they feel off against your playing |
| **Onset sensitivity** | Raise it for fingerstyle, lower it if it's triggering on noise |
| **Tap tempo** | Force a tempo when you'd rather not wait for it to work one out |
| **Re-listen** | Forget everything and re-lock — useful when changing song |

---

## Limits

Worth being straight about:

- It needs a few seconds of steady playing to lock on. Rubato and heavy tempo
  changes will lose it; that's inherent to beat tracking, not a bug to be
  fixed here.
- Half- and double-time is the one genuine ambiguity left. Strum eighth notes
  at dead-even volume with no accent anywhere and there is no signal that
  says which level is the beat — a human would ask you to count it in. Tap
  tempo is that count-in.
- Structure inference works on repetition. Through-composed material with no
  repeating progression gets a competent groove but far less useful
  anticipation.
- Meter detection covers 4/4 and 3/4. Odd meters need pinning by hand.
- On speakers with the volume up, bleed suppression will only get you so far.
- Style detection is heuristic. If it keeps guessing wrong for what you play,
  pin the style — that's what the control is for.

---

## Layout

```
index.html               UI shell
css/app.css
js/audio/engine.js       mic capture, AudioContext, output bus
js/audio/feature-worklet.js   FFT + feature extraction (audio thread)
js/analysis/onset.js     onset detection with self-masking
js/analysis/tempo.js     comb-filter tempo induction
js/analysis/beat.js      beat PLL, downbeat and meter inference
js/analysis/chords.js    chord templates and key estimation
js/analysis/structure.js bar features, loop detection, anticipation
js/drummer/patterns.js   groove and fill library
js/drummer/brain.js      style, intensity and arrangement decisions
js/drummer/scheduler.js  lookahead scheduling, swing, humanisation
js/drummer/kit.js        synthesised drum kit
js/ui/visuals.js         bar grid and listening trace
test/harness.js          synthetic guitar, and an AudioWorklet shim for Node
test/analysis.test.js    the whole listening chain, over rendered audio
test/tempo.test.js       tactus selection, over synthesised onset envelopes
tools/serve.js           dependency-free static server for development
```

The tests run the real DSP — `test/harness.js` stubs the AudioWorklet globals
so the shipped worklet can be driven from Node, then renders strummed chords
(with pick attacks, per-string offsets and decaying harmonics) and pushes them
through the same code path as the app. Nothing about the analysis is mocked.

The rendering is seeded per take, so a given test always sees the same audio.
It was not at first, and that mattered more than it sounds: with unseeded
randomness a borderline test passed or failed on the draw rather than on the
code, which is how a real half-time bug sat behind a green suite.

## Licence

MIT — see [LICENSE](LICENSE).
