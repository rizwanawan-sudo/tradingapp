import { buildBatScore, type BatScore } from '@cricket/shared';

/**
 * One-handed scoring pad for wall cricket. The scorer records the TYPE of
 * score and the app infers strike itself: wall hits (1 or 2 runs) keep
 * strike, an odd number of ran runs crosses, boundaries keep, end of over
 * rotates (all suppressed while the last man stands). "Wall + runs…" opens
 * the combination sheet (e.g. 1 wall + 1 run = 2 runs, batters cross).
 */
export type PadAction =
  | { kind: 'bat'; score: BatScore }
  | { kind: 'runs' } // open wall/ran combination sheet
  | { kind: 'extra'; extra: 'WIDE' | 'NO_BALL' | 'BYE' | 'LEG_BYE' }
  | { kind: 'wicket' }
  | { kind: 'leg' } // LBW / roof leg flow
  | { kind: 'undo' };

export function ScorePad({
  onAction,
  disabled,
}: {
  onAction: (a: PadAction) => void;
  disabled: boolean;
}) {
  const bat = (input: Parameters<typeof buildBatScore>[0]) => () =>
    onAction({ kind: 'bat', score: buildBatScore(input) });
  return (
    <div className="scorepad">
      <button className="pad-run" disabled={disabled} onClick={bat({ wall: 0, ran: 0 })}>
        0
      </button>
      <button className="pad-run" disabled={disabled} onClick={bat({ wall: 1, ran: 0 })}>
        1 Wall
      </button>
      <button className="pad-run" disabled={disabled} onClick={bat({ wall: 2, ran: 0 })}>
        2 Wall
      </button>
      <button className="pad-run" disabled={disabled} onClick={() => onAction({ kind: 'runs' })}>
        Wall+run…
      </button>
      <button className="pad-run" disabled={disabled} onClick={bat({ wall: 0, ran: 1 })}>
        1 run ⇄
      </button>
      <button className="pad-run" disabled={disabled} onClick={bat({ wall: 0, ran: 2 })}>
        2 runs
      </button>
      <button className="pad-run boundary" disabled={disabled} onClick={bat({ wall: 0, ran: 0, boundary: 4 })}>
        4
      </button>
      <button className="pad-run boundary" disabled={disabled} onClick={bat({ wall: 0, ran: 0, boundary: 6 })}>
        6
      </button>
      <button className="pad-extra" disabled={disabled} onClick={() => onAction({ kind: 'extra', extra: 'WIDE' })}>
        Wide
      </button>
      <button className="pad-extra" disabled={disabled} onClick={() => onAction({ kind: 'extra', extra: 'NO_BALL' })}>
        No ball
      </button>
      <button className="pad-extra" disabled={disabled} onClick={() => onAction({ kind: 'extra', extra: 'BYE' })}>
        Bye
      </button>
      <button className="pad-extra" disabled={disabled} onClick={() => onAction({ kind: 'extra', extra: 'LEG_BYE' })}>
        Leg bye
      </button>
      <button className="pad-leg span2" disabled={disabled} onClick={() => onAction({ kind: 'leg' })}>
        Leg / Roof ⚠
      </button>
      <button className="pad-wicket" disabled={disabled} onClick={() => onAction({ kind: 'wicket' })}>
        Wicket
      </button>
      <button className="pad-undo" onClick={() => onAction({ kind: 'undo' })}>
        ↩ Undo
      </button>
    </div>
  );
}
