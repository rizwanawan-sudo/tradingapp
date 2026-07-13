import { buildBatScore, type BatScore } from '@cricket/shared';

/**
 * One-handed scoring pad. Common outcomes are ONE tap:
 * dot, walls, runs, boundaries, a standard wide, a standard no-ball.
 * Rarer variants (wide + runs, no-ball hit, byes/leg-byes) live behind a
 * single "Extras…" sheet; wall+run combos behind "Wall+run…". Strike is
 * inferred from the score type — walls keep, odd ran runs cross, over-end
 * rotates, last man never rotates.
 */
export type PadAction =
  | { kind: 'bat'; score: BatScore }
  | { kind: 'runs' } // wall + ran combination sheet
  | { kind: 'wide' } // instant standard wide (+1)
  | { kind: 'noball' } // instant standard no-ball (+1)
  | { kind: 'extras' } // sheet for the rarer extras variants
  | { kind: 'wicket' }
  | { kind: 'leg' } // LBW appeal / roof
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
  const act = (kind: Exclude<PadAction, { kind: 'bat' }>['kind']) => () =>
    onAction({ kind } as PadAction);
  return (
    <div className="scorepad">
      <button className="pad-run" disabled={disabled} onClick={bat({ wall: 0, ran: 0 })}>
        •<small>dot</small>
      </button>
      <button className="pad-run" disabled={disabled} onClick={bat({ wall: 1, ran: 0 })}>
        1<small>wall</small>
      </button>
      <button className="pad-run" disabled={disabled} onClick={bat({ wall: 2, ran: 0 })}>
        2<small>wall</small>
      </button>
      <button className="pad-run" disabled={disabled} onClick={act('runs')}>
        +<small>wall+run</small>
      </button>
      <button className="pad-run" disabled={disabled} onClick={bat({ wall: 0, ran: 1 })}>
        1<small>run ⇄</small>
      </button>
      <button className="pad-run" disabled={disabled} onClick={bat({ wall: 0, ran: 2 })}>
        2<small>runs</small>
      </button>
      <button className="pad-run boundary" disabled={disabled} onClick={bat({ wall: 0, ran: 0, boundary: 4 })}>
        4<small>four</small>
      </button>
      <button className="pad-run boundary" disabled={disabled} onClick={bat({ wall: 0, ran: 0, boundary: 6 })}>
        6<small>six</small>
      </button>
      <button className="pad-extra" disabled={disabled} onClick={act('wide')}>
        Wd<small>wide +1</small>
      </button>
      <button className="pad-extra" disabled={disabled} onClick={act('noball')}>
        Nb<small>no ball</small>
      </button>
      <button className="pad-extra" disabled={disabled} onClick={act('extras')}>
        …<small>extras</small>
      </button>
      <button className="pad-leg" disabled={disabled} onClick={act('leg')}>
        ⚠<small>leg/roof</small>
      </button>
      <button className="pad-wicket span2" disabled={disabled} onClick={act('wicket')}>
        WICKET
      </button>
      <button className="pad-undo span2" onClick={act('undo')}>
        ↩ Undo
      </button>
    </div>
  );
}
