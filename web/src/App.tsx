import { useEffect, useState } from 'react';
import { NavLink, Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from './auth.js';
import { onSyncChange, pendingCount } from './sync.js';
import { HomePage } from './pages/HomePage.js';
import { LeaderboardPage } from './pages/LeaderboardPage.js';
import { LoginPage } from './pages/LoginPage.js';
import { MatchPage } from './pages/MatchPage.js';
import { PlayerPage } from './pages/PlayerPage.js';
import { PlayersPage } from './pages/PlayersPage.js';
import { SeasonPage } from './pages/SeasonPage.js';
import { SeriesPage } from './pages/SeriesPage.js';

function useOnline(): boolean {
  const [online, setOnline] = useState(navigator.onLine);
  useEffect(() => {
    const up = () => setOnline(true);
    const down = () => setOnline(false);
    window.addEventListener('online', up);
    window.addEventListener('offline', down);
    return () => {
      window.removeEventListener('online', up);
      window.removeEventListener('offline', down);
    };
  }, []);
  return online;
}

function usePending(): number {
  const [pending, setPending] = useState(0);
  useEffect(() => {
    const refresh = () => void pendingCount().then(setPending);
    refresh();
    const off = onSyncChange(refresh);
    const timer = setInterval(refresh, 5000);
    return () => {
      off();
      clearInterval(timer);
    };
  }, []);
  return pending;
}

export function App() {
  const { user, logout } = useAuth();
  const online = useOnline();
  const pending = usePending();
  const location = useLocation();
  const navigate = useNavigate();

  if (!user) return <LoginPage />;

  const atRoot = ['/', '/players', '/leaderboard'].includes(location.pathname);

  return (
    <div className="app">
      <header className="topbar">
        <h1>
          {!atRoot && (
            <button className="back-btn" onClick={() => navigate(-1)} aria-label="Back">
              ‹
            </button>
          )}
          🏏 Cricket League
        </h1>
        <nav className="desktop-nav">
          <NavLink to="/">Home</NavLink>
          <NavLink to="/players">Players</NavLink>
          <NavLink to="/leaderboard">Stats</NavLink>
        </nav>
        <div className="status">
          {!online && <span className="badge offline">Offline</span>}
          {pending > 0 && <span className="badge pending">{pending} to sync</span>}
          <button className="btn-small btn-ghost" style={{ color: '#fff', borderColor: '#fff' }} onClick={logout}>
            {user.name.split(' ')[0]} ↩
          </button>
        </div>
      </header>

      <main className="content">
        <Routes>
          <Route path="/" element={<HomePage />} />
          <Route path="/seasons/:seasonId" element={<SeasonPage />} />
          <Route path="/series/:seriesId" element={<SeriesPage />} />
          <Route path="/matches/:matchId" element={<MatchPage />} />
          <Route path="/players" element={<PlayersPage />} />
          <Route path="/players/:playerId" element={<PlayerPage />} />
          <Route path="/leaderboard" element={<LeaderboardPage />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </main>

      <nav className="bottom-nav">
        <NavLink to="/" end>
          <span className="icon">🏠</span>Home
        </NavLink>
        <NavLink to="/players">
          <span className="icon">👥</span>Players
        </NavLink>
        <NavLink to="/leaderboard">
          <span className="icon">📊</span>Stats
        </NavLink>
      </nav>
    </div>
  );
}
