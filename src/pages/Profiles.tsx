import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { set as idbSet } from 'idb-keyval';
import { Check, FileUp, Link2, Pencil, Plus, RefreshCw, Server, Trash2 } from 'lucide-react';
import { PROFILE_COLORS, useProfiles, useStartup } from '../store/profiles';
import { useAccounts } from '../store/accounts';
import { accountStatus } from '../lib/account';
import { useCatalog, fetchCatalog, saveCatalog } from '../store/catalog';
import { normalizeServer, parseXtreamLink } from '../lib/xtream';
import { uid, relativeTime } from '../lib/format';
import type { AccountInfo, Catalog, Profile } from '../lib/types';
import { Modal, Segmented, Toggle } from '../components/ui';
import { focusFirstContent } from '../lib/spatialNav';
import { toast } from '../store/toast';

type Mode = 'xtream' | 'm3u-url' | 'm3u-file';

const COLOR_NAMES = ['Red', 'Gold', 'Green', 'Blue', 'Purple', 'Rose', 'Teal', 'Grey'];

function initials(name: string): string {
  const words = name.replace(/[^\p{L}\p{N} ]/gu, ' ').trim().split(/\s+/).filter(Boolean);
  return ((words[0]?.[0] ?? '?') + (words[1]?.[0] ?? '')).toUpperCase();
}

function sourceLine(p: Profile): string {
  const host = (u?: string) => {
    try {
      return u ? new URL(u).hostname : '';
    } catch {
      return '';
    }
  };
  if (p.type === 'xtream') return `Xtream · ${p.username}${host(p.server) ? ` · ${host(p.server)}` : ''}`;
  if (p.m3uUrl) return `M3U playlist · ${host(p.m3uUrl)}`;
  return `M3U file${p.m3uFileName ? ` · ${p.m3uFileName}` : ''}`;
}

/**
 * Users: the IPTV accounts on this device (Xtream logins or M3U playlists), each with its own
 * channels, favourites and history. Pick one to watch; add, edit or delete them; see each
 * account's status. The same screen on the web and on Fire TV (made for the remote).
 */
export function ProfilesPage() {
  const { profiles, activeId, setActive, remove, pickOnStart, setPickOnStart } = useProfiles();
  const [editing, setEditing] = useState<Profile | 'new' | null>(profiles.length ? null : 'new');
  const [deleting, setDeleting] = useState<Profile | null>(null);
  const navigate = useNavigate();
  const clear = useCatalog((s) => s.clear);
  const pick = useStartup((s) => s.pick);
  const check = useAccounts((s) => s.check);

  // With the remote, the screen opens on the user in use (else the first).
  useEffect(() => {
    const t = window.setTimeout(() => focusFirstContent(), 50);
    return () => window.clearTimeout(t);
  }, []);

  // Each account's status, from the provider (Xtream), refreshed when the screen opens.
  useEffect(() => {
    for (const p of profiles) void check(p);
  }, [profiles, check]);

  const watchAs = (p: Profile) => {
    if (p.id !== activeId) clear();
    setActive(p.id);
    pick();
    navigate('/');
  };

  return (
    <div className="profiles-page users-page">
      <header className="users-head">
        <div className="users-brand" aria-hidden>
          <img src={`${import.meta.env.BASE_URL}logo-mark.svg`} alt="" />
          <span>
            Chilly<b>PTV</b>
          </span>
        </div>
        <h1>Users</h1>
        <p className="muted">{profiles.length ? 'Choose who to watch as, or add another Xtream Codes login or M3U playlist. Each user has its own channels, favourites and history.' : 'Add your Xtream Codes login or M3U playlist to start.'}</p>
      </header>
      <div className="user-grid" data-nav-group data-autofocus={activeId ? '.user-card.active .user-main' : '.user-main'}>
        {profiles.map((p) => (
          <UserCard key={p.id} profile={p} active={p.id === activeId} onWatch={() => watchAs(p)} onEdit={() => setEditing(p)} onDelete={() => setDeleting(p)} />
        ))}
        <button className="user-card add" onClick={() => setEditing('new')}>
          <Plus size={30} aria-hidden />
          <span>Add user</span>
        </button>
      </div>
      {profiles.length > 0 && (
        <section className="users-options">
          <Toggle
            checked={pickOnStart}
            onChange={setPickOnStart}
            label="Choose a user when the app opens"
            hint={profiles.length > 1 ? 'The app starts on this screen instead of the last user.' : 'Takes effect once there are two or more users.'}
          />
          <button className="btn" onClick={() => profiles.forEach((p) => void check(p, true))}>
            <RefreshCw size={16} /> Check accounts again
          </button>
        </section>
      )}
      {editing && (
        <ProfileEditor
          profile={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={(switched) => {
            if (switched) {
              pick();
              navigate('/');
            }
          }}
        />
      )}
      {deleting && (
        <Modal title={`Delete ${deleting.name}?`} onClose={() => setDeleting(null)}>
          <p className="muted">This removes the user from this device with its favourites, watch history and saved channel list. The IPTV account itself isn't affected; you can add it again later.</p>
          <div className="row gap end">
            <button className="btn" onClick={() => setDeleting(null)}>
              Cancel
            </button>
            <button
              className="btn danger"
              onClick={() => {
                const wasActive = deleting.id === activeId;
                remove(deleting.id);
                if (wasActive) clear();
                toast.success(`Deleted ${deleting.name}`);
                setDeleting(null);
              }}
            >
              <Trash2 size={16} /> Delete
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}

function UserCard({ profile: p, active, onWatch, onEdit, onDelete }: { profile: Profile; active: boolean; onWatch: () => void; onEdit: () => void; onDelete: () => void }) {
  const entry = useAccounts((s) => s.byProfile[p.id]);
  const status = entry?.info ? accountStatus(entry.info) : null;
  return (
    <div className={`user-card ${active ? 'active' : ''}`}>
      <button className="user-main" onClick={onWatch} aria-label={`Watch as ${p.name}${active ? ' (in use)' : ''}`}>
        <span className="user-avatar" style={{ background: p.color }} aria-hidden>
          {initials(p.name)}
        </span>
        <span className="user-name">{p.name}</span>
        <span className="user-source">{sourceLine(p)}</span>
        {p.type === 'xtream' && (
          <span className={`user-status tone-${status?.tone ?? 'unknown'}`}>
            {status ? (
              <>
                <span className="dot" aria-hidden /> {status.label} · {status.expiry}
              </>
            ) : entry?.checking ? (
              'Checking account…'
            ) : entry?.error ? (
              "Couldn't check the account"
            ) : (
              ' '
            )}
          </span>
        )}
        {status && <span className="user-meta">{status.connections}</span>}
        <span className="user-meta">{active ? 'In use now' : p.lastUsedAt ? `Last used ${relativeTime(p.lastUsedAt)}` : `Added ${relativeTime(p.createdAt)}`}</span>
        {active && (
          <span className="badge">
            <Check size={12} /> Current
          </span>
        )}
      </button>
      <div className="user-actions">
        <button className="btn small" onClick={onEdit} aria-label={`Edit ${p.name}`}>
          <Pencil size={14} /> Edit
        </button>
        <button className="btn small" onClick={onDelete} aria-label={`Delete ${p.name}`}>
          <Trash2 size={14} /> Delete
        </button>
      </div>
    </div>
  );
}

function ProfileEditor({ profile, onClose, onSaved }: { profile: Profile | null; onClose: () => void; onSaved: (switchedTo: boolean) => void }) {
  const { add, update, profiles, activeId } = useProfiles();
  const [color, setColor] = useState(profile?.color ?? PROFILE_COLORS[profiles.length % PROFILE_COLORS.length]);
  const [mode, setMode] = useState<Mode>(profile ? (profile.type === 'xtream' ? 'xtream' : profile.m3uUrl ? 'm3u-url' : 'm3u-file') : 'xtream');
  const [name, setName] = useState(profile?.name ?? '');
  const [server, setServer] = useState(profile?.server ?? '');
  const [username, setUsername] = useState(profile?.username ?? '');
  const [password, setPassword] = useState(profile?.password ?? '');
  const [m3uUrl, setM3uUrl] = useState(profile?.m3uUrl ?? '');
  const [file, setFile] = useState<File | null>(null);
  const [epgUrl, setEpgUrl] = useState(profile?.epgUrl ?? '');
  const [userAgent, setUserAgent] = useState(profile?.userAgent ?? '');
  const [output, setOutput] = useState<'m3u8' | 'ts'>(profile?.output ?? 'm3u8');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [advanced, setAdvanced] = useState(!!(profile?.epgUrl || profile?.userAgent));

  const onUrlPaste = (value: string) => {
    // Paste an Xtream get.php link into the M3U field → offer the Xtream login instead.
    const x = parseXtreamLink(value);
    if (x && mode === 'm3u-url') {
      setMode('xtream');
      setServer(x.server);
      setUsername(x.username);
      setPassword(x.password);
      toast.info('Detected an Xtream Codes link — switched to Xtream login for full features (catch-up, VOD info).');
      return;
    }
    setM3uUrl(value);
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const id = profile?.id ?? uid();
      const base: Profile = {
        id,
        name: name.trim() || (mode === 'xtream' ? (() => { try { return new URL(normalizeServer(server)).hostname; } catch { return 'Xtream'; } })() : file?.name.replace(/\.m3u8?$/i, '') || 'My playlist'),
        type: mode === 'xtream' ? 'xtream' : 'm3u',
        output,
        color,
        createdAt: profile?.createdAt ?? Date.now(),
        epgUrl: epgUrl.trim() || undefined,
        userAgent: userAgent.trim() || undefined,
      };
      // Only the name or colour changed: saved as it is, nothing to reconnect.
      if (profile && !file) {
        const sameSource =
          (mode === 'xtream' ? profile.type === 'xtream' && normalizeServer(server) === profile.server && username.trim() === profile.username && password === profile.password : mode === 'm3u-url' ? m3uUrl.trim() === profile.m3uUrl : profile.type === 'm3u' && !profile.m3uUrl) &&
          (epgUrl.trim() || undefined) === profile.epgUrl &&
          (userAgent.trim() || undefined) === profile.userAgent &&
          output === profile.output;
        if (sameSource) {
          update(profile.id, { name: base.name, color });
          toast.success(`Saved ${base.name}`);
          onClose();
          onSaved(false);
          return;
        }
      }
      if (mode === 'xtream') {
        if (!server.trim() || !username.trim()) throw new Error('Server, username and password are required.');
        Object.assign(base, { server: normalizeServer(server), username: username.trim(), password });
      } else if (mode === 'm3u-url') {
        if (!/^https?:\/\//i.test(m3uUrl.trim())) throw new Error('Enter a valid http(s) playlist URL.');
        base.m3uUrl = m3uUrl.trim();
      } else {
        if (!file && !profile) throw new Error('Choose an .m3u file.');
        if (file) {
          const text = await file.text();
          await idbSet(`m3u:${id}`, text);
          base.m3uFileName = file.name;
        } else {
          base.m3uFileName = profile?.m3uFileName;
        }
      }
      // Validate by actually loading the catalog. Channels arrive first; on big providers the movie
      // list takes far longer, so the dialog closes on channels and movies/series follow in the background.
      let onChannels!: (v: { catalog: Catalog; account: AccountInfo | null }) => void;
      const channelsFirst = new Promise<{ catalog: Catalog; account: AccountInfo | null }>((r) => (onChannels = r));
      const full = fetchCatalog(base, undefined, (catalog, account) => onChannels({ catalog, account }));
      full.catch(() => {}); // a later failure is handled by the catalogue store
      let first = await Promise.race([channelsFirst, full]);
      if (first.catalog.libraryPending && !first.catalog.channels.length) first = await full; // nothing to show yet
      const { catalog } = first;
      const total = catalog.channels.length + catalog.movies.length + catalog.series.length;
      if (!total && !catalog.libraryPending) throw new Error('Logged in, but the playlist is empty.');
      if (!catalog.libraryPending) await saveCatalog(id, catalog).catch(() => {});
      else void full.then((r) => saveCatalog(id, r.catalog)).catch(() => {});
      if (profile) update(profile.id, base);
      else add(base);
      // A new user, or the one in use, is switched to; editing another user leaves you where you are.
      const switchTo = !profile || profile.id === activeId;
      if (!switchTo) {
        toast.success(`Saved ${base.name}: ${catalog.channels.length.toLocaleString()} channels`);
        onClose();
        onSaved(false);
        return;
      }
      useCatalog.getState().clear();
      if (catalog.libraryPending) useCatalog.getState().adopt(id, first, full);
      useProfiles.getState().setActive(id);
      toast.success(
        catalog.libraryPending
          ? `${base.name}: ${catalog.channels.length.toLocaleString()} channels. Movies and series are still loading.`
          : `${base.name}: ${catalog.channels.length} channels, ${catalog.movies.length} movies, ${catalog.series.length} series`,
      );
      onClose();
      onSaved(true);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={profile ? `Edit ${profile.name}` : 'Add user'} onClose={onClose} wide>
      <form className="form" onSubmit={submit}>
        <Segmented<Mode>
          value={mode}
          onChange={setMode}
          options={[
            { value: 'xtream', label: <><Server size={16} /> Xtream Codes</> },
            { value: 'm3u-url', label: <><Link2 size={16} /> M3U URL</> },
            { value: 'm3u-file', label: <><FileUp size={16} /> M3U file</> },
          ]}
        />
        <label className="field">
          <span>Name</span>
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Steve, Living room, Mum" />
        </label>
        <div className="field">
          <span>Colour</span>
          <div className="color-swatches" role="radiogroup" aria-label="Colour">
            {PROFILE_COLORS.map((c, i) => (
              <button
                key={c}
                type="button"
                role="radio"
                aria-checked={color === c}
                aria-label={COLOR_NAMES[i] ?? c}
                className={`swatch ${color === c ? 'on' : ''}`}
                style={{ background: c }}
                onClick={() => setColor(c)}
              >
                {color === c && <Check size={16} aria-hidden />}
              </button>
            ))}
          </div>
        </div>
        {mode === 'xtream' && (
          <>
            <label className="field">
              <span>Server URL</span>
              <input className="input" value={server} onChange={(e) => {
                const x = parseXtreamLink(e.target.value);
                if (x) {
                  setServer(x.server);
                  setUsername(x.username);
                  setPassword(x.password);
                } else setServer(e.target.value);
              }} placeholder="http://provider.example:8080" autoComplete="url" required />
              <small className="hint">Tip: paste a full get.php link and the fields fill themselves.</small>
            </label>
            <div className="field-row">
              <label className="field">
                <span>Username</span>
                <input className="input" value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" required />
              </label>
              <label className="field">
                <span>Password</span>
                <input className="input" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required />
              </label>
            </div>
            <label className="field">
              <span>Live stream format</span>
              <Segmented<'m3u8' | 'ts'> size="small" value={output} onChange={setOutput} options={[{ value: 'm3u8', label: 'HLS (.m3u8)' }, { value: 'ts', label: 'MPEG-TS (.ts)' }]} />
              <small className="hint">The other format is tried automatically if one fails.</small>
            </label>
          </>
        )}
        {mode === 'm3u-url' && (
          <label className="field">
            <span>Playlist URL</span>
            <input className="input" value={m3uUrl} onChange={(e) => onUrlPaste(e.target.value)} placeholder="https://example.com/playlist.m3u" required />
          </label>
        )}
        {mode === 'm3u-file' && (
          <label className="field">
            <span>Playlist file {profile?.m3uFileName && <em className="muted">(current: {profile.m3uFileName})</em>}</span>
            <input className="input" type="file" accept=".m3u,.m3u8,audio/x-mpegurl,application/vnd.apple.mpegurl,text/plain" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
          </label>
        )}
        <button type="button" className="link-btn" onClick={() => setAdvanced((a) => !a)}>
          {advanced ? 'Hide' : 'Show'} advanced options
        </button>
        {advanced && (
          <>
            <label className="field">
              <span>EPG (XMLTV) URL override</span>
              <input className="input" value={epgUrl} onChange={(e) => setEpgUrl(e.target.value)} placeholder={mode === 'xtream' ? 'Defaults to the provider xmltv.php' : 'Defaults to url-tvg from the playlist'} />
            </label>
            <label className="field">
              <span>Custom User-Agent</span>
              <input className="input" value={userAgent} onChange={(e) => setUserAgent(e.target.value)} placeholder="Some providers require e.g. IPTVSmartersPro or VLC/3.0" />
            </label>
          </>
        )}
        {error && <div className="error-box">{error}</div>}
        <div className="row gap end">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" disabled={busy}>
            {busy ? 'Connecting…' : profile ? 'Save' : 'Add & connect'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
