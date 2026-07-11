import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, getToken } from '../api.js';

async function downloadCsv(seasonId: string) {
  const res = await fetch(`/api/exports/stats.csv${seasonId ? `?seasonId=${seasonId}` : ''}`, {
    headers: { Authorization: `Bearer ${getToken()}` },
  });
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'player-stats.csv';
  a.click();
  URL.revokeObjectURL(url);
}

interface AggregateRow {
  playerId: string;
  name: string;
  matches: number;
  runs: number;
  ballsFaced: number;
  battingAverage: number | null;
  strikeRate: number | null;
  fours: number;
  sixes: number;
  wickets: number;
  economy: number | null;
  bowlingAverage: number | null;
  catches: number;
  runOuts: number;
  stumpings: number;
  wins: number;
  losses: number;
  winPct: number | null;
}
interface RankingRow {
  playerId: string;
  rank: number;
  overall: number;
  batting: { score: number | null };
  bowling: { score: number | null };
  performance: { score: number | null };
  fielding: { score: number | null };
}
interface Season {
  id: string;
  name: string;
}
interface League {
  id: string;
  name: string;
  seasons: Season[];
}

type Tab = 'batting' | 'bowling' | 'fielding' | 'rankings';

export function LeaderboardPage() {
  const [tab, setTab] = useState<Tab>('batting');
  const [seasonId, setSeasonId] = useState<string>('');
  const [leagues, setLeagues] = useState<League[]>([]);
  const [rows, setRows] = useState<AggregateRow[]>([]);
  const [rankings, setRankings] = useState<RankingRow[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<League[]>('/api/leagues').then(setLeagues).catch(() => undefined);
  }, []);

  useEffect(() => {
    const query = seasonId ? `?seasonId=${seasonId}` : '';
    api<AggregateRow[]>(`/api/stats/aggregates${query}`)
      .then(setRows)
      .catch((e) => setError(e.message));
    api<RankingRow[]>(`/api/stats/rankings${query}`)
      .then(setRankings)
      .catch(() => undefined);
  }, [seasonId]);

  const nameOf = new Map(rows.map((r) => [r.playerId, r.name]));

  return (
    <>
      <div className="card">
        <h2>Leaderboards</h2>
        <label>Scope</label>
        <select value={seasonId} onChange={(e) => setSeasonId(e.target.value)}>
          <option value="">All-time (career)</option>
          {leagues.flatMap((l) =>
            l.seasons.map((s) => (
              <option key={s.id} value={s.id}>
                {l.name} · {s.name}
              </option>
            )),
          )}
        </select>
        <div className="tabs" style={{ marginTop: 12 }}>
          {(['batting', 'bowling', 'fielding', 'rankings'] as Tab[]).map((t) => (
            <button key={t} className={tab === t ? 'active' : ''} onClick={() => setTab(t)}>
              {t[0].toUpperCase() + t.slice(1)}
            </button>
          ))}
        </div>
        {error && <p className="error-text">{error}</p>}

        <div className="table-scroll">
          {tab === 'batting' && (
            <table className="stats">
              <thead>
                <tr>
                  <th>Player</th><th>M</th><th>Runs</th><th>Avg</th><th>SR</th><th>4s</th><th>6s</th>
                </tr>
              </thead>
              <tbody>
                {[...rows].sort((a, b) => b.runs - a.runs).map((r) => (
                  <tr key={r.playerId}>
                    <td><Link to={`/players/${r.playerId}`}>{r.name}</Link></td>
                    <td>{r.matches}</td><td>{r.runs}</td><td>{r.battingAverage ?? '—'}</td>
                    <td>{r.strikeRate ?? '—'}</td><td>{r.fours}</td><td>{r.sixes}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {tab === 'bowling' && (
            <table className="stats">
              <thead>
                <tr>
                  <th>Player</th><th>M</th><th>Wkts</th><th>Econ</th><th>Avg</th>
                </tr>
              </thead>
              <tbody>
                {[...rows].sort((a, b) => b.wickets - a.wickets).map((r) => (
                  <tr key={r.playerId}>
                    <td><Link to={`/players/${r.playerId}`}>{r.name}</Link></td>
                    <td>{r.matches}</td><td>{r.wickets}</td><td>{r.economy ?? '—'}</td>
                    <td>{r.bowlingAverage ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {tab === 'fielding' && (
            <table className="stats">
              <thead>
                <tr>
                  <th>Player</th><th>Ct</th><th>RO</th><th>St</th><th>Win %</th>
                </tr>
              </thead>
              <tbody>
                {[...rows]
                  .sort((a, b) => b.catches + b.runOuts + b.stumpings - (a.catches + a.runOuts + a.stumpings))
                  .map((r) => (
                    <tr key={r.playerId}>
                      <td><Link to={`/players/${r.playerId}`}>{r.name}</Link></td>
                      <td>{r.catches}</td><td>{r.runOuts}</td><td>{r.stumpings}</td>
                      <td>{r.winPct ?? '—'}</td>
                    </tr>
                  ))}
              </tbody>
            </table>
          )}
          {tab === 'rankings' && (
            <table className="stats">
              <thead>
                <tr>
                  <th>#</th><th>Player</th><th>Overall</th><th>Bat</th><th>Bowl</th><th>Perf</th><th>Field</th>
                </tr>
              </thead>
              <tbody>
                {rankings.map((r) => (
                  <tr key={r.playerId}>
                    <td>{r.rank}</td>
                    <td><Link to={`/players/${r.playerId}`}>{nameOf.get(r.playerId) ?? '—'}</Link></td>
                    <td><strong>{r.overall}</strong></td>
                    <td>{r.batting.score ?? '—'}</td>
                    <td>{r.bowling.score ?? '—'}</td>
                    <td>{r.performance.score ?? '—'}</td>
                    <td>{r.fielding.score ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
        <p className="muted" style={{ marginTop: 8 }}>
          Rankings weight batting 30% · bowling 30% · performance 30% · fielding 10% (admin-adjustable).
        </p>
        <button className="btn-ghost btn-small" onClick={() => downloadCsv(seasonId)}>
          ⬇ Export CSV
        </button>
      </div>
    </>
  );
}
