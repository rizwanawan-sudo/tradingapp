/**
 * One-handed scoring pad. Exactly the quick actions the league needs:
 * runs (with the manual keep/rotate strike choice on singles), extras,
 * wicket flow, LBW warning ("Leg"), and undo.
 */
export type PadAction =
  | { kind: 'runs'; runs: number; rotate: boolean }
  | { kind: 'extra'; extra: 'WIDE' | 'NO_BALL' | 'BYE' | 'LEG_BYE' }
  | { kind: 'wicket' }
  | { kind: 'leg' }
  | { kind: 'undo' };

export function ScorePad({
  onAction,
  disabled,
}: {
  onAction: (a: PadAction) => void;
  disabled: boolean;
}) {
  const run = (runs: number, rotate: boolean) => () => onAction({ kind: 'runs', runs, rotate });
  return (
    <div className="scorepad">
      <button className="pad-run" disabled={disabled} onClick={run(0, false)}>
        0
      </button>
      <button className="pad-run" disabled={disabled} onClick={run(2, false)}>
        2
      </button>
      <button className="pad-run" disabled={disabled} onClick={run(3, true)}>
        3
      </button>
      <button className="pad-run boundary" disabled={disabled} onClick={run(4, false)}>
        4
      </button>
      <button className="pad-run span2" disabled={disabled} onClick={run(1, false)}>
        1 · keep strike
      </button>
      <button className="pad-run span2" disabled={disabled} onClick={run(1, true)}>
        1 · rotate ⇄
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
      <button className="pad-run boundary" disabled={disabled} onClick={run(6, false)}>
        6
      </button>
      <button className="pad-leg" disabled={disabled} onClick={() => onAction({ kind: 'leg' })}>
        Leg (LBW)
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
