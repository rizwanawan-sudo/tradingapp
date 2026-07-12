import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { api } from '../api.js';

interface Aggregate {
  matches: number;
  runs: number;
  ballsFaced: number;
  dismissals: number;
  fours: number;
  sixes: number;
  ballsBowled: number;
  runsConceded: number;
  wickets: number;
  maidens: number;
  catches: number;
  runOuts: number;
  stumpings: number;
  wins: number;
  losses: number;
  ties: number;
  legWarnings: number;
}
interface Profile {
  player: {
    id: string;
    firstName: string;
    lastName: string;
    nickname: string | null;
    battingStyle: string | null;
    bowlingStyle: string | null;
    bio: string | null;
    registrations: Array<{ season: { id: string; name: string; league: { name: string } } }>;
    captainedTeams: Array<{ id: string; name: string; series: { name: string } }>;
  };
  career: Aggregate | null;
  seasons: Array<{ season: { id: string; name: string }; stats: Aggregate | null }>;
}

function StatBlock({ title, stats }: { title: string; stats: Aggregate }) {
  const avg = stats.dismissals ? (stats.runs / stats.dismissals).toFixed(2) : '—';
  const sr = stats.ballsFaced ? ((stats.runs / stats.ballsFaced) * 100).toFixed(1) : '—';
  const econ = stats.ballsBowled ? ((stats.runsConceded / stats.ballsBowled) * 6).toFixed(2) : '—';
  return (
    <div className="card">
      <h2>{title}</h2>
      <div className="table-scroll">
        <table className="stats">
          <tbody>
            <tr>
              <th>Matches</th>
              <td>{stats.matches}</td>
              <th>W/L/T</th>
              <td>
                {stats.wins}/{stats.losses}/{stats.ties}
              </td>
            </tr>
            <tr>
              <th>Runs</th>
              <td>{stats.runs}</td>
              <th>Avg / SR</th>
              <td>
                {avg} / {sr}
              </td>
            </tr>
            <tr>
              <th>4s / 6s</th>
              <td>
                {stats.fours} / {stats.sixes}
              </td>
              <th>Leg warnings</th>
              <td>{stats.legWarnings}</td>
            </tr>
            <tr>
              <th>Wickets</th>
              <td>{stats.wickets}</td>
              <th>Economy</th>
              <td>{econ}</td>
            </tr>
            <tr>
              <th>Overs</th>
              <td>
                {Math.floor(stats.ballsBowled / 6)}.{stats.ballsBowled % 6}
              </td>
              <th>Maidens</th>
              <td>{stats.maidens}</td>
            </tr>
            <tr>
              <th>Catches</th>
              <td>{stats.catches}</td>
              <th>Run outs / St</th>
              <td>
                {stats.runOuts} / {stats.stumpings}
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function PlayerPage() {
  const { playerId } = useParams();
  const [profile, setProfile] = useState<Profile | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<Profile>(`/api/players/${playerId}/profile`)
      .then(setProfile)
      .catch((e) => setError(e.message));
  }, [playerId]);

  if (!profile) return <p className="muted">{error ?? 'Loading…'}</p>;
  const { player } = profile;

  return (
    <>
      <div className="card">
        <h2>
          {player.firstName} {player.lastName}
          {player.nickname && <span className="muted"> “{player.nickname}”</span>}
        </h2>
        <p className="muted">
          {player.battingStyle === 'LEFT_HAND' ? 'Left-hand bat' : 'Right-hand bat'}
          {player.bowlingStyle ? ` · ${player.bowlingStyle.replaceAll('_', ' ').toLowerCase()}` : ''}
        </p>
        {player.bio && <p>{player.bio}</p>}
        <p className="muted">
          Seasons: {player.registrations.map((r) => `${r.season.league.name} ${r.season.name}`).join(', ') || 'none yet'}
        </p>
        {player.captainedTeams.length > 0 && (
          <p className="muted">
            Captain: {player.captainedTeams.map((t) => `${t.name} (${t.series.name})`).join(', ')}
          </p>
        )}
      </div>
      {profile.career && <StatBlock title="Career" stats={profile.career} />}
      {profile.seasons.map(
        (s) =>
          s.stats && <StatBlock key={s.season.id} title={s.season.name} stats={s.stats} />,
      )}
    </>
  );
}
