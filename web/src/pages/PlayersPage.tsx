import { useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api.js';
import { useAuth } from '../auth.js';

interface PlayerRow {
  id: string;
  firstName: string;
  lastName: string;
  nickname: string | null;
  battingStyle: string | null;
  bowlingStyle: string | null;
  isActive: boolean;
}

export function PlayersPage() {
  const { isAdmin } = useAuth();
  const [players, setPlayers] = useState<PlayerRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');

  const load = () =>
    api<PlayerRow[]>('/api/players').then(setPlayers).catch((e) => setError(e.message));
  useEffect(() => void load(), []);

  async function createPlayer(e: FormEvent) {
    e.preventDefault();
    await api('/api/players', { method: 'POST', body: { firstName, lastName } });
    setFirstName('');
    setLastName('');
    setShowForm(false);
    load();
  }

  return (
    <div className="card">
      <h2>Players</h2>
      {error && <p className="error-text">{error}</p>}
      {isAdmin && !showForm && (
        <button className="btn-small" onClick={() => setShowForm(true)}>
          + Register player
        </button>
      )}
      {showForm && (
        <form onSubmit={createPlayer}>
          <label>First name</label>
          <input value={firstName} onChange={(e) => setFirstName(e.target.value)} required />
          <label>Last name</label>
          <input value={lastName} onChange={(e) => setLastName(e.target.value)} required />
          <div className="actions">
            <button type="submit">Save</button>
            <button type="button" className="btn-ghost" onClick={() => setShowForm(false)}>
              Cancel
            </button>
          </div>
        </form>
      )}
      {players.map((p) => (
        <Link key={p.id} to={`/players/${p.id}`} className="list-link row">
          <span>
            {p.firstName} {p.lastName}
            {p.nickname && <span className="muted"> “{p.nickname}”</span>}
          </span>
          <span className="muted">
            {p.battingStyle === 'LEFT_HAND' ? 'LHB' : 'RHB'}
            {p.bowlingStyle ? ` · ${p.bowlingStyle.replaceAll('_', ' ').toLowerCase()}` : ''}
          </span>
        </Link>
      ))}
    </div>
  );
}
