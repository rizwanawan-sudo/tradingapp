import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api } from '../api.js';
import { useAuth } from '../auth.js';

interface SeasonDetail {
  id: string;
  name: string;
  year: number;
  league: { id: string; name: string };
  registrations: Array<{ playerId: string; player: { firstName: string; lastName: string } }>;
  series: Array<{ id: string; number: number; name: string; status: string; matches: unknown[] }>;
}
interface PlayerRow {
  id: string;
  firstName: string;
  lastName: string;
}

export function SeasonPage() {
  const { seasonId } = useParams();
  const { isAdmin, user } = useAuth();
  const [season, setSeason] = useState<SeasonDetail | null>(null);
  const [players, setPlayers] = useState<PlayerRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [newSeriesName, setNewSeriesName] = useState('');

  const load = useCallback(() => {
    api<SeasonDetail>(`/api/leagues/seasons/${seasonId}`).then(setSeason).catch((e) => setError(e.message));
    api<PlayerRow[]>('/api/players').then(setPlayers).catch(() => undefined);
  }, [seasonId]);
  useEffect(load, [load]);

  if (!season) return <p className="muted">{error ?? 'Loading…'}</p>;

  const registeredIds = new Set(season.registrations.map((r) => r.playerId));
  const unregistered = players.filter((p) => !registeredIds.has(p.id));
  const myPlayerId = user?.playerId;

  async function register(playerId: string) {
    await api(`/api/leagues/seasons/${season!.id}/registrations`, {
      method: 'POST',
      body: { playerId },
    });
    load();
  }

  async function createSeries(e: FormEvent) {
    e.preventDefault();
    await api('/api/series', {
      method: 'POST',
      body: { seasonId: season!.id, number: season!.series.length + 1, name: newSeriesName },
    });
    setNewSeriesName('');
    load();
  }

  return (
    <>
      <div className="card">
        <h2>
          {season.league.name} · {season.name}
        </h2>
        <p className="muted">{season.registrations.length} registered players</p>
        {myPlayerId && !registeredIds.has(myPlayerId) && (
          <button className="btn-small" onClick={() => register(myPlayerId)}>
            Register me for this season
          </button>
        )}
      </div>

      <div className="card">
        <h2>Series</h2>
        {season.series.map((s) => (
          <Link key={s.id} to={`/series/${s.id}`} className="list-link row">
            <span>
              {s.name} <span className="muted">· {s.matches.length} games</span>
            </span>
            <span className="badge">{s.status}</span>
          </Link>
        ))}
        {isAdmin && (
          <form onSubmit={createSeries}>
            <label>New series name</label>
            <input
              value={newSeriesName}
              onChange={(e) => setNewSeriesName(e.target.value)}
              placeholder={`Series ${season.series.length + 1}`}
              required
            />
            <div className="actions">
              <button type="submit" className="btn-small">
                + Create series
              </button>
            </div>
          </form>
        )}
      </div>

      <div className="card">
        <h2>Registered players</h2>
        {season.registrations.map((r) => (
          <Link key={r.playerId} to={`/players/${r.playerId}`} className="list-link row">
            <span>
              {r.player.firstName} {r.player.lastName}
            </span>
            <span className="muted">→</span>
          </Link>
        ))}
        {isAdmin && unregistered.length > 0 && (
          <>
            <h3>Add registration</h3>
            {unregistered.map((p) => (
              <div key={p.id} className="row">
                <span>
                  {p.firstName} {p.lastName}
                </span>
                <button className="btn-small btn-ghost" onClick={() => register(p.id)}>
                  Register
                </button>
              </div>
            ))}
          </>
        )}
      </div>
    </>
  );
}
