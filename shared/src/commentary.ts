/**
 * Ball-by-ball commentary generator for observers.
 *
 * Pure and deterministic: the same event stream always produces the same
 * commentary (phrase variety is seeded from each ball's id), so it runs
 * identically on the scorer's phone (offline) and any viewer's browser with
 * no storage and no extra sync — commentary is just another derived view of
 * the event stream.
 */

import type { EffectiveBall, InningsState } from './types.js';

export interface CommentaryLine {
  id: string;
  /** "2.4" style tag; empty for summary lines. */
  ball: string;
  text: string;
  kind: 'ball' | 'boundary' | 'wicket' | 'leg' | 'extra' | 'over' | 'milestone' | 'innings';
}

/** Small deterministic hash for stable phrase selection. */
function seed(id: string): number {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return h;
}
function pick<T>(id: string, variants: T[]): T {
  return variants[seed(id) % variants.length];
}

const DOT = [
  'defended solidly, no run',
  'beaten! Good ball, dot',
  'pushed straight back, no run',
  'no run — tidy bowling',
  'swing and a miss, dot ball',
];
const ONE_WALL = [
  'clipped into the one-run wall',
  'finds the side wall for one',
  'works it into the one-wall, single added',
];
const TWO_WALL = [
  'crunched into the two-run wall!',
  'finds the back wall — two added',
  'nicely placed into the two-wall',
];
const FOUR = [
  'FOUR! Beautifully struck',
  'FOUR! Races away to the boundary',
  'FOUR! No stopping that one',
];
const SIX = [
  'SIX! That is huge!',
  'SIX! Launched — maximum!',
  'SIX! Clean off the middle of the bat',
];
const WICKET_INTRO: Record<string, string[]> = {
  BOWLED: ['BOWLED HIM! The stumps are rearranged', 'CLEANED UP! Right through the gate'],
  CAUGHT: ['CAUGHT! Straight down the throat', 'TAKEN! Good catch'],
  RUN_OUT: ['RUN OUT! Terrible mix-up', 'RUN OUT! Direct hit'],
  LBW: ['OUT LBW! That is the second leg — he has to go', 'LBW! Two legs and you are gone'],
  ROOF: ['OUT off the ROOF! Second leg — that is out here', 'ROOF AGAIN! Second leg, he departs'],
  STUMPED: ['STUMPED! Quick hands behind the wicket', 'STUMPED! Miles out of his ground'],
  HIT_WICKET: ['HIT WICKET! Unlucky way to go'],
  RETIRED: ['Retired — off he walks'],
  OTHER: ['OUT! And that is a wicket'],
};

function ordinal(n: number): string {
  const s = ['th', 'st', 'nd', 'rd'];
  const v = n % 100;
  return n + (s[(v - 20) % 10] ?? s[v] ?? s[0]);
}

export function generateCommentary(
  state: InningsState,
  nameOf: (id: string) => string,
  battingTeamName?: string,
): CommentaryLine[] {
  const lines: CommentaryLine[] = [];
  let runs = 0;
  let wickets = 0;
  let legalBalls = 0;
  let nextTeamMilestone = 50;
  const team = battingTeamName ?? 'the batting side';

  const push = (id: string, ball: string, text: string, kind: CommentaryLine['kind']) =>
    lines.push({ id, ball, text, kind });

  for (const d of state.deliveries) {
    const bowler = nameOf(d.bowlerId);
    const striker = nameOf(d.strikerId);
    const head = `${bowler} to ${striker}: `;
    const tag = `${d.overNumber - 1}.${d.isLegal ? d.ballInOver : legalBalls % 6}`;
    runs += d.batterRuns + d.extraRuns;

    if (d.wicket) {
      wickets += 1;
      const intro = pick(d.id, WICKET_INTRO[d.wicket.dismissalType] ?? WICKET_INTRO.OTHER);
      const who = nameOf(d.wicket.dismissedPlayerId);
      const fielder = d.wicket.fielderId ? ` (${nameOf(d.wicket.fielderId)})` : '';
      const extraRunsNote =
        d.batterRuns > 0 ? ` They crossed for ${d.batterRuns} first.` : '';
      push(
        d.id,
        tag,
        `${head}${intro}${fielder}. ${who} departs — ${runs}/${wickets}.${extraRunsNote}`,
        'wicket',
      );
    } else if (d.legWarning) {
      const isRoof = d.legType === 'ROOF';
      const warningCount = 'that is a leg against him';
      const runsNote = d.batterRuns > 0 ? ` — and ${d.batterRuns} runs awarded with it` : '';
      push(
        d.id,
        tag,
        isRoof
          ? `${head}${pick(d.id, ['Up onto the ROOF!', 'That has clattered the roof!'])} ${warningCount}${runsNote}. One more and he walks.`
          : `${head}Big LBW appeal — LEG given! First warning. One more and he is out.`,
        'leg',
      );
    } else if (d.extraType) {
      const label =
        d.extraType === 'WIDE'
          ? d.extraRuns > 1
            ? `wide, and they run — ${d.extraRuns} extras`
            : 'called wide'
          : d.extraType === 'NO_BALL'
            ? d.batterRuns > 0
              ? `NO BALL — and ${striker} helps himself to ${d.batterRuns} more`
              : 'NO BALL called'
            : `${d.extraRuns} ${d.extraType === 'BYE' ? 'bye' : 'leg bye'}${d.extraRuns > 1 ? 's' : ''}`;
      push(d.id, tag, `${head}${label}.`, 'extra');
    } else if (d.batterRuns === 4) {
      push(d.id, tag, `${head}${pick(d.id, FOUR)}!`, 'boundary');
    } else if (d.batterRuns === 6) {
      push(d.id, tag, `${head}${pick(d.id, SIX)}`, 'boundary');
    } else if (d.batterRuns === 0) {
      push(d.id, tag, `${head}${pick(d.id, DOT)}.`, 'ball');
    } else {
      // wall / ran combinations
      let phrase: string;
      if (d.wallRuns === 1 && d.ranRuns === 0) phrase = pick(d.id, ONE_WALL);
      else if (d.wallRuns === 2 && d.ranRuns === 0) phrase = pick(d.id, TWO_WALL);
      else if (d.wallRuns > 0)
        phrase = `${d.wallRuns === 1 ? 'into the one-run wall' : 'into the two-run wall'} and they ${
          d.ranRuns === 1 ? 'scamper one more' : `come back for ${d.ranRuns} more`
        } — ${d.batterRuns} in total${d.strikeRotated ? ', batters cross' : ''}`;
      else
        phrase = `${d.ranRuns === 1 ? 'pushed into the gap for a quick single' : `they run ${d.ranRuns}`}${
          d.strikeRotated ? ', strike changes' : ''
        }`;
      push(d.id, tag, `${head}${phrase}.`, 'ball');
    }

    // Team milestones
    if (runs >= nextTeamMilestone) {
      push(
        `${d.id}-m${nextTeamMilestone}`,
        '',
        `That brings up the ${nextTeamMilestone} for ${team}! ${runs}/${wickets}.`,
        'milestone',
      );
      nextTeamMilestone += 50;
    }

    // End-of-over summary
    if (d.isLegal) {
      legalBalls += 1;
      if (legalBalls % 6 === 0) {
        const overNo = legalBalls / 6;
        push(
          `${d.id}-over`,
          '',
          `End of the ${ordinal(overNo)} over from ${bowler} — ${team} ${runs}/${wickets}.`,
          'over',
        );
      }
    }
  }

  if (state.inningsComplete) {
    const reason =
      state.completionReason === 'ALL_OUT'
        ? 'all out'
        : state.completionReason === 'TARGET_REACHED'
          ? 'target reached!'
          : 'overs completed';
    push(
      'innings-end',
      '',
      `Innings over — ${team} finish ${state.totalRuns}/${state.wickets} in ${state.oversDisplay} (${reason}).`,
      'innings',
    );
  }

  return lines;
}
