import { useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api.js';
import { useAuth } from '../auth.js';

interface Season {
  id: string;
  name: string;
  year: number;
  isArchived: boolean;
}
interface League {
  id: string;
  name: string;
  description: string | null;
  seasons: Season[];
}
interface MatchRow {
  id: string;
  number: number;
  status: string;
  resultSummary: string | null;
  teamA: { name: string };
  teamB: { name: string };
  series: { name: string };
}

export function HomePage() {
  const { isAdmin } = useAuth();
  const [leagues, setLeagues] = useState<League[]>([]);
  const [matches, setMatches] = useState<MatchRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [showNewLeague, setShowNewLeague] = useState(false);
  const [name, setName] = useState('');

  const load = () => {
    api<League[]>('/api/leagues').then(setLeagues).catch((e) => setError(e.message));
    api<MatchRow[]>('/api/matches').then(setMatches).catch(() => undefined);
  };
  useEffect(load, []);

  async function createLeague(e: FormEvent) {
    e.preventDefault();
    await api('/api/leagues', { method: 'POST', body: { name } });
    setName('');
    setShowNewLeague(false);
    load();
  }

  const live = matches.filter((m) => m.status === 'LIVE');
  const recent = matches.filter((m) => m.status === 'COMPLETED').slice(0, 5);
  const upcoming = matches.filter((m) => m.status === 'SCHEDULED').slice(0, 5);

  return (
    <>
      {error && (
        <p className="error-text">
          {error.includes('fetch') || error.includes('Failed')
            ? "Can't reach the server right now — showing whatever is cached. Scoring still works offline."
            : error}
        </p>
      )}

      {live.length > 0 && (
        <div className="card">
          <h2>🔴 Live now</h2>
          {live.map((m) => (
            <Link key={m.id} to={`/matches/${m.id}`} className="list-link row">
              <span>
                {m.teamA.name} v {m.teamB.name} <span className="muted">· {m.series.name}</span>
              </span>
              <span className="badge red">LIVE</span>
            </Link>
          ))}
        </div>
      )}

      <div className="card">
        <h2>Leagues</h2>
        {leagues.map((l) => (
          <div key={l.id}>
            <div className="row">
              <strong>{l.name}</strong>
              <span className="muted">{l.description}</span>
            </div>
            {l.seasons.map((s) => (
              <Link key={s.id} to={`/seasons/${s.id}`} className="list-link row">
                <span>
                  {s.name} {s.isArchived && <span className="badge">archived</span>}
                </span>
                <span className="muted">→</span>
              </Link>
            ))}
          </div>
        ))}
        {isAdmin && !showNewLeague && (
          <button className="btn-small btn-ghost" onClick={() => setShowNewLeague(true)}>
            + New league
          </button>
        )}
        {showNewLeague && (
          <form onSubmit={createLeague}>
            <label>League name</label>
            <input value={name} onChange={(e) => setName(e.target.value)} required />
            <div className="actions">
              <button type="submit">Create</button>
              <button type="button" className="btn-ghost" onClick={() => setShowNewLeague(false)}>
                Cancel
              </button>
            </div>
          </form>
        )}
      </div>

      {upcoming.length > 0 && (
        <div className="card">
          <h2>Upcoming</h2>
          {upcoming.map((m) => (
            <Link key={m.id} to={`/matches/${m.id}`} className="list-link row">
              <span>
                {m.teamA.name} v {m.teamB.name}
              </span>
              <span className="muted">{m.series.name}</span>
            </Link>
          ))}
        </div>
      )}

      {recent.length > 0 && (
        <div className="card">
          <h2>Recent results</h2>
          {recent.map((m) => (
            <Link key={m.id} to={`/matches/${m.id}`} className="list-link row">
              <span>
                {m.teamA.name} v {m.teamB.name}
              </span>
              <span className="muted">{m.resultSummary}</span>
            </Link>
          ))}
        </div>
      )}
    </>
  );
}
