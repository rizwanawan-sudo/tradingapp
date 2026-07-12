import type { InningsState } from '@cricket/shared';

export function Scorecard({
  state,
  nameOf,
  title,
}: {
  state: InningsState;
  nameOf: (id: string) => string;
  title: string;
}) {
  return (
    <div className="card">
      <h2>{title}</h2>
      <div className="table-scroll">
        <table className="stats">
          <thead>
            <tr>
              <th>Batter</th><th>Status</th><th>R</th><th>B</th><th>4s</th><th>6s</th><th>SR</th>
            </tr>
          </thead>
          <tbody>
            {state.batters.map((b) => (
              <tr key={b.playerId}>
                <td>
                  {nameOf(b.playerId)}
                  {b.legWarnings > 0 && <span className="warn-dot"> ⚠{b.legWarnings} leg</span>}
                </td>
                <td>
                  {b.out
                    ? `${b.out.dismissalType.toLowerCase().replaceAll('_', ' ')}${b.out.fielderId ? ` (${nameOf(b.out.fielderId)})` : ''}`
                    : 'not out'}
                </td>
                <td>{b.runs}</td><td>{b.ballsFaced}</td><td>{b.fours}</td><td>{b.sixes}</td>
                <td>{b.strikeRate ?? '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="muted">
        Extras {state.extras.total} (w {state.extras.wides}, nb {state.extras.noBalls}, b{' '}
        {state.extras.byes}, lb {state.extras.legByes}) · Total{' '}
        <strong>
          {state.totalRuns}/{state.wickets}
        </strong>{' '}
        in {state.oversDisplay} ov
      </p>

      <div className="table-scroll">
        <table className="stats">
          <thead>
            <tr>
              <th>Bowler</th><th>O</th><th>M</th><th>R</th><th>W</th><th>Econ</th>
            </tr>
          </thead>
          <tbody>
            {state.bowlers.map((b) => (
              <tr key={b.playerId}>
                <td>{nameOf(b.playerId)}</td>
                <td>{b.oversDisplay}</td><td>{b.maidens}</td><td>{b.runsConceded}</td>
                <td>{b.wickets}</td><td>{b.economy ?? '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {state.fallOfWickets.length > 0 && (
        <p className="muted">
          Fall: {state.fallOfWickets.map((f) => `${f.score}/${f.wicketNumber} (${nameOf(f.playerId)}, ${f.oversAtFall})`).join(' · ')}
        </p>
      )}

      <h3>Over by over</h3>
      {state.overs.map((o) => (
        <div key={o.overNumber} className="row">
          <span>
            Ov {o.overNumber} — {nameOf(o.bowlerId)}
            {o.isBattingPowerplay && ' 🔋bat PP'}
            {o.isBowlingPowerplay && ' 🎯bowl PP'}
          </span>
          <span className="over-balls">
            {o.deliveries.map((d) => {
              const label = d.wicket
                ? 'W'
                : d.extraType
                  ? `${d.runsTotal}${d.extraType === 'WIDE' ? 'wd' : d.extraType === 'NO_BALL' ? 'nb' : d.extraType === 'BYE' ? 'b' : 'lb'}`
                  : String(d.batterRuns);
              const cls = d.wicket
                ? 'w'
                : d.extraType
                  ? 'extra'
                  : d.batterRuns === 4
                    ? 'b4'
                    : d.batterRuns === 6
                      ? 'b6'
                      : '';
              return (
                <span key={d.id} className={`ball-pill ${cls}`}>
                  {label}
                </span>
              );
            })}
          </span>
        </div>
      ))}
    </div>
  );
}
