import { lazy, Suspense, useEffect, useRef } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { Shell } from './components/Shell';
import { ParentalProvider } from './components/Parental';
import { Spinner, Toasts } from './components/ui';
import { BootSplash } from './components/BootSplash';
import { useBoot } from './hooks/useBoot';
import { useActiveProfile, useAwaitingPick } from './store/profiles';
import { useCatalog } from './store/catalog';
import { HomePage } from './pages/Home';
import { ProfilesPage } from './pages/Profiles';

// Every screen but Home loads on first visit: a Fire TV stick spends a noticeable part of start-up
// just reading the app's code, so start-up only reads what Home needs. The others are fetched in
// the background shortly after (prefetchScreens), so even a first visit doesn't wait.
const screens = {
  live: () => import('./pages/LiveTV'),
  movies: () => import('./pages/Movies'),
  details: () => import('./pages/Details'),
  guide: () => import('./pages/Guide'),
  catchup: () => import('./pages/CatchUp'),
  multiview: () => import('./pages/MultiView'),
  search: () => import('./pages/Search'),
  favorites: () => import('./pages/Favorites'),
  recordings: () => import('./pages/Recordings'),
  settings: () => import('./pages/Settings'),
  account: () => import('./pages/Account'),
  player: () => import('./pages/PlayerPage'),
};
const LiveTVPage = lazy(() => screens.live().then((m) => ({ default: m.LiveTVPage })));
const MoviesPage = lazy(() => screens.movies().then((m) => ({ default: m.MoviesPage })));
const SeriesPage = lazy(() => screens.movies().then((m) => ({ default: m.SeriesPage })));
const MovieDetailPage = lazy(() => screens.details().then((m) => ({ default: m.MovieDetailPage })));
const SeriesDetailPage = lazy(() => screens.details().then((m) => ({ default: m.SeriesDetailPage })));
const GuidePage = lazy(() => screens.guide().then((m) => ({ default: m.GuidePage })));
const CatchUpPage = lazy(() => screens.catchup().then((m) => ({ default: m.CatchUpPage })));
const MultiViewPage = lazy(() => screens.multiview().then((m) => ({ default: m.MultiViewPage })));
const SearchPage = lazy(() => screens.search().then((m) => ({ default: m.SearchPage })));
const FavoritesPage = lazy(() => screens.favorites().then((m) => ({ default: m.FavoritesPage })));
const RecordingsPage = lazy(() => screens.recordings().then((m) => ({ default: m.RecordingsPage })));
const SettingsPage = lazy(() => screens.settings().then((m) => ({ default: m.SettingsPage })));
const AccountPage = lazy(() => screens.account().then((m) => ({ default: m.AccountPage })));
const PlayerPage = lazy(() => screens.player().then((m) => ({ default: m.PlayerPage })));

/** Fetches the screens' code one by one in the background, most visited first. */
function prefetchScreens(): () => void {
  const order = [screens.live, screens.movies, screens.details, screens.search, screens.settings, screens.guide, screens.favorites, screens.catchup, screens.account];
  let cancelled = false;
  let timer = window.setTimeout(function next() {
    const load = order.shift();
    if (cancelled || !load) return;
    void load()
      .catch(() => {})
      .finally(() => {
        if (!cancelled) timer = window.setTimeout(next, 300);
      });
  }, 4000);
  return () => {
    cancelled = true;
    window.clearTimeout(timer);
  };
}

function RequireProfile({ children }: { children: React.ReactNode }) {
  const profile = useActiveProfile();
  if (!profile) return <Navigate to="/profiles" replace />;
  return <>{children}</>;
}

export default function App() {
  const ready = useBoot();
  useEffect(() => (ready ? prefetchScreens() : undefined), [ready]);
  // The launch screen stays until the playlist is first in (or failed), so opening the app goes
  // straight from the logo to Home instead of through a page of spinners.
  const profile = useActiveProfile();
  const firstLoadDone = useCatalog((s) => !!s.catalog || s.status === 'error');
  // "Choose a user when the app opens": the Users screen comes first, and nothing loads until then.
  const awaitingPick = useAwaitingPick();
  const location = useLocation();
  const launched = useRef(false);
  if (ready && (firstLoadDone || !profile || awaitingPick)) launched.current = true;
  if (!launched.current) return <BootSplash />;
  if (awaitingPick && location.pathname !== '/profiles') return <Navigate to="/profiles" replace />;
  return (
    <ParentalProvider>
      <Suspense fallback={<Spinner />}>
      <Routes>
        <Route path="/profiles" element={<ProfilesPage />} />
        <Route path="/play" element={<RequireProfile><PlayerPage /></RequireProfile>} />
        <Route element={<RequireProfile><Shell /></RequireProfile>}>
          <Route index element={<HomePage />} />
          <Route path="live" element={<LiveTVPage />} />
          <Route path="movies" element={<MoviesPage />} />
          <Route path="movies/:id" element={<MovieDetailPage />} />
          <Route path="series" element={<SeriesPage />} />
          <Route path="series/:id" element={<SeriesDetailPage />} />
          <Route path="guide" element={<GuidePage />} />
          <Route path="catchup" element={<CatchUpPage />} />
          <Route path="multiview" element={<MultiViewPage />} />
          <Route path="search" element={<SearchPage />} />
          <Route path="favorites" element={<FavoritesPage />} />
          <Route path="recordings" element={<RecordingsPage />} />
          <Route path="settings" element={<SettingsPage />} />
          <Route path="account" element={<AccountPage />} />
        </Route>
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
      </Suspense>
      <Toasts />
    </ParentalProvider>
  );
}
