import { isNativeApp } from '../native/player';
import { feedName } from '../lib/channelTags';
import { EventsList } from '../components/EventsList';
import { buildEvents } from '../lib/events';
import { tidyView, versionLabel } from '../lib/tidy';
import { memo, startTransition, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useVirtualizer } from '@tanstack/react-virtual';
import { Archive, Bell, BellRing, CalendarRange, Clock, Heart, LayoutGrid, List, Maximize2, Play, Search, Star, Trophy, Tv, Wrench } from 'lucide-react';
import { useCatalog } from '../store/catalog';
import { useActiveProfile } from '../store/profiles';
import { useFavorites, useHistory, useLibrary } from '../store/library';
import { eventProgrammesFor, nowNext, programmesFor, useChannelProgrammes, useEpg } from '../store/epg';
import { useSettings, isCategoryLocked, isUnlocked } from '../store/settings';
import { liveSession, usePlay } from '../hooks/usePlay';
import { CategoryList } from '../components/CategoryList';
import { SportsToday } from '../components/SportsToday';
import { FixGuideDialog } from '../components/FixGuide';
import { useSports } from '../store/SportsProvider';
import { Empty, Img, ProgressBar, Spinner, useNow } from '../components/ui';
import { VideoPlayer } from '../player/VideoPlayer';
import { quickFilter } from '../lib/search';
import { formatClock, formatDay } from '../lib/format';
import { canCatchup } from '../lib/streams';
import { toast } from '../store/toast';
import type { Channel, Programme } from '../lib/types';

export function useVisibleChannels(cat: string, filter: string): Channel[] {
  const profile = useActiveProfile();
  const { catalog, index } = useCatalog();
  const favs = useFavorites(profile?.id, 'live');
  const history = useHistory(profile?.id);
  const settings = useSettings();
  // Favourites and history only matter to their own categories: watching something (which updates
  // the history) must not refilter 15,000 channels for every other category.
  const favDep = cat === '__fav' ? favs : null;
  const historyDep = cat === '__recent' ? history : null;
  const { hiddenCategories, channelSort, pin, lockedCategories, autoLockAdult } = settings;
  const view = useMemo(() => (catalog ? tidyView(catalog, settings) : null), [catalog, settings]);
  return useMemo(() => {
    if (!catalog || !index) return [];
    let list: Channel[];
    if (cat === '__fav') list = favs.map((f) => index.channelById.get(f.id)).filter(Boolean) as Channel[];
    else if (cat === '__recent') list = history.filter((h) => h.kind === 'live').map((h) => index.channelById.get(h.id)).filter(Boolean) as Channel[];
    else if (cat === '__archive') list = catalog.channels.filter((c) => c.archive);
    else if (cat === '__all') list = catalog.channels;
    else list = index.channelsByCategory.get(cat) ?? [];
    const hidden = new Set(settings.hiddenCategories);
    const unlocked = isUnlocked();
    if (cat.startsWith('__')) {
      list = list.filter((c) => {
        if (hidden.has(c.categoryId)) return false;
        const catName = index.categoryById.get(c.categoryId)?.name ?? '';
        return unlocked || !isCategoryLocked(settings, c.categoryId, catName);
      });
    }
    // Favourites and history show exactly what was saved; everything else uses the tidy view.
    if (cat !== '__fav' && cat !== '__recent' && view) list = list.filter((c) => !view.hidden.has(c.id));
    list = quickFilter(list, filter, (c) => `${c.num} ${c.name}`);
    if (cat !== '__fav' && cat !== '__recent') {
      if (settings.channelSort === 'name') list = [...list].sort((a, b) => a.name.localeCompare(b.name));
      else if (settings.channelSort === 'number') list = [...list].sort((a, b) => a.num - b.num);
    }
    return list;
  }, [catalog, index, cat, filter, favDep, historyDep, view, hiddenCategories, channelSort, pin, lockedCategories, autoLockAdult]); // eslint-disable-line react-hooks/exhaustive-deps
}

export function LiveTVPage() {
  const profile = useActiveProfile();
  const { catalog, index, status } = useCatalog();
  const [params, setParams] = useSearchParams();
  const cat = params.get('cat') ?? '__all';
  const [filter, setFilter] = useState('');
  const isSports = cat === '__sports';
  const isEvents = cat === '__events';
  const listChannels = useVisibleChannels(cat, filter);
  const allVisible = useVisibleChannels('__all', '');
  const sports = useSports();
  const epgVer = useEpg((s) => s.version);
  const minute = useNow(60_000);
  // Events of every sport, from event channels' own names. Recomputed each minute (live/soon move on).
  const events = useMemo(
    () => (index ? buildEvents(allVisible, eventProgrammesFor, (c) => index.categoryById.get(c.categoryId)?.name ?? '', minute) : []),
    [allVisible, index, epgVer, minute], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const eventChannels = useMemo(() => {
    const seen = new Set<string>();
    const out: Channel[] = [];
    for (const e of events) {
      if (e.end <= minute) continue;
      for (const f of e.feeds) {
        if (seen.has(f.channel.id)) continue;
        seen.add(f.channel.id);
        out.push(f.channel);
      }
    }
    return out;
  }, [events, minute]);
  // In "Sports today" and "Events" the zap/preview order is the channels carrying them.
  const channels = isSports ? sports.channels : isEvents ? eventChannels : listChannels;
  const favs = useFavorites(profile?.id, 'live');
  const history = useHistory(profile?.id);
  const settings = useSettings();
  const setSettings = useSettings((s) => s.set);
  const toggleFavorite = useLibrary((s) => s.toggleFavorite);
  const epgVersion = useEpg((s) => s.version);
  const play = usePlay();
  const navigate = useNavigate();
  const now = useNow(30000);
  const [selectedId, setSelectedId] = useState<string | null>(params.get('ch'));
  const selected = (selectedId && index?.channelById.get(selectedId)) || channels[0];
  // The info panel (guide, logo, buttons) follows once the selection settles: holding Down on a
  // Fire TV stick otherwise loads every channel's guide on the way.
  const [shownId, setShownId] = useState<string | undefined>(selected?.id);
  useEffect(() => {
    if (selected?.id === shownId) return;
    // Low priority: the next remote press interrupts drawing the panel instead of waiting for it.
    const t = window.setTimeout(() => startTransition(() => setShownId(selected?.id)), 220);
    return () => window.clearTimeout(t);
  }, [selected?.id, shownId]);
  const shown = (shownId && shownId !== selected?.id && index?.channelById.get(shownId)) || selected;
  const choose = (id: string) => {
    setSelectedId(id);
    setShownId(id);
  };
  const narrow = typeof window !== 'undefined' && window.matchMedia('(max-width: 900px)').matches;
  // The Android / Fire TV app plays full screen in the native player only (one provider connection).
  const previewOn = settings.livePreview && !isNativeApp();

  const view = useMemo(() => (catalog ? tidyView(catalog, settings) : null), [catalog, settings]);
  const counts = useMemo(() => {
    const m = new Map<string, number>();
    if (index && view) for (const [k, v] of index.channelsByCategory) m.set(k, v.filter((c) => !view.hidden.has(c.id)).length);
    return m;
  }, [index, view]);
  const versions = shown && view ? view.groups.get(view.repOf.get(shown.id) ?? '') : undefined;

  const parentRef = useRef<HTMLDivElement>(null);
  const virtualizer = useVirtualizer({ count: channels.length, getScrollElement: () => parentRef.current, estimateSize: () => 64, overscan: 8 });

  useEffect(() => {
    parentRef.current?.scrollTo({ top: 0 });
  }, [cat]);

  const previewSession = useMemo(() => (profile && shown && previewOn && !narrow ? liveSession(profile, shown) : null), [profile, shown, previewOn, narrow]);

  // Everything below is kept between key presses: moving through the channel list re-renders the
  // page, and with 15,000 channels any per-render pass over them is felt on a Fire TV stick.
  const zapIds = useMemo(() => channels.map((c) => c.id), [channels]);
  const openFull = (ch: Channel) => {
    // A channel showing one of today's matches plays with the match's other feeds as backups.
    const m = isSports ? sports.matches.find((x) => x.channels.some((c) => c.channel.id === ch.id)) : undefined;
    if (m) play.playMatch(m, ch);
    else play.playChannel(ch, zapIds);
  };
  const catchupCount = useMemo(() => (catalog ? catalog.channels.filter((c) => c.archive && !view?.hidden.has(c.id)).length : 0), [catalog, view]);
  const matchCount = useMemo(() => sports.matches.filter((m) => m.state !== 'post').length, [sports.matches]);
  const eventCount = useMemo(() => events.filter((e) => e.end > minute && e.start < minute + 24 * 3_600_000).length, [events, minute]);
  const recentCount = useMemo(() => history.filter((h) => h.kind === 'live').length, [history]);
  const allCount = (catalog?.channels.length ?? 0) - (view?.hidden.size ?? 0);
  const special = useMemo(
    () => [
      { id: '__all', name: 'All channels', icon: <Tv size={16} />, count: allCount },
      { id: '__sports', name: 'Sports today', icon: <Trophy size={16} />, count: matchCount },
      { id: '__events', name: 'Events', icon: <CalendarRange size={16} />, count: eventCount },
      { id: '__fav', name: 'Favourites', icon: <Star size={16} />, count: favs.length },
      { id: '__recent', name: 'Recently watched', icon: <Clock size={16} />, count: recentCount },
      { id: '__archive', name: 'With catch-up', icon: <Archive size={16} />, count: catchupCount },
    ],
    [allCount, matchCount, eventCount, favs.length, recentCount, catchupCount],
  );
  const onCategory = useCallback(
    (id: string) => {
      setParams({ cat: id });
      setFilter('');
    },
    [setParams],
  );
  const favIds = useMemo(() => new Set(favs.map((f) => f.id)), [favs]);
  // Row actions read the latest page state through a ref, so the rows themselves stay unchanged.
  const actions = useRef({ pick: (_ch: Channel) => {}, open: (_ch: Channel) => {}, fav: (_ch: Channel) => {} });
  actions.current = {
    pick: (ch) => (narrow || !previewOn ? openFull(ch) : choose(ch.id)),
    open: (ch) => openFull(ch),
    fav: (ch) => profile && toggleFavorite(profile.id, { kind: 'live', id: ch.id, name: ch.name, image: ch.logo }),
  };
  // Holding Down: repeats that arrive while the last step is still being drawn add up and land
  // together on the next frame, so the list keeps pace with the remote instead of lagging behind.
  const held = useRef({ busy: false, steps: 0, index: -1 });
  const rowActions = useMemo(() => ({ pick: (ch: Channel) => actions.current.pick(ch), open: (ch: Channel) => actions.current.open(ch), fav: (ch: Channel) => actions.current.fav(ch) }), []);

  if (status === 'loading' && !catalog) return <Spinner label="Loading channels…" />;
  if (!catalog || !index || !profile) return null;

  const stepTo = (ni: number) => {
    held.current.index = ni;
    setSelectedId(channels[ni].id);
    virtualizer.scrollToIndex(ni, { align: 'auto' });
  };
  const afterPaint = (fn: () => void) => requestAnimationFrame(() => window.setTimeout(fn, 0));
  const settle = () => {
    const h = held.current;
    if (h.steps) {
      const target = Math.max(0, Math.min(channels.length - 1, h.index + h.steps));
      h.steps = 0;
      if (target !== h.index) {
        stepTo(target);
        afterPaint(settle);
        return;
      }
    }
    h.busy = false;
  };
  const onListKey = (e: React.KeyboardEvent) => {
    if (!channels.length) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const d = e.key === 'ArrowDown' ? 1 : -1;
      const h = held.current;
      if (e.repeat && h.busy) {
        e.preventDefault();
        h.steps += d;
        return;
      }
      const i = h.busy && h.index >= 0 ? h.index : Math.max(0, channels.findIndex((c) => c.id === selected?.id));
      const ni = i + d;
      // Past either end the remote moves on (Up from the first channel reaches the search box).
      if (ni < 0 || ni >= channels.length) return;
      e.preventDefault();
      stepTo(ni);
      if (!h.busy) {
        h.busy = true;
        afterPaint(settle);
      }
    } else if (e.key === 'Enter' && selected) {
      openFull(selected);
    }
  };

  void epgVersion;

  return (
    <div className="browse live">
      <CategoryList
        categories={catalog.categories.live}
        counts={counts}
        value={cat}
        onChange={onCategory}
        special={special}
      />
      <section className="channel-col" data-nav-group="column">
        <div className="col-head">
          <div className="search-box">
            <Search size={16} />
            <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder={isSports ? 'Filter teams, leagues or channels' : isEvents ? 'Filter events, sports or channels' : `Filter ${channels.length} channels`} aria-label="Filter channels" />
          </div>
          {!isSports && !isEvents && <select className="select" value={settings.channelSort} onChange={(e) => setSettings({ channelSort: e.target.value as typeof settings.channelSort })} aria-label="Sort channels">
            <option value="default">Provider order</option>
            <option value="number">Number</option>
            <option value="name">A–Z</option>
          </select>}
        </div>
        {isSports ? (
          <SportsToday
            data={sports}
            filter={filter}
            selectedId={selected?.id}
            onSelect={(ch, m) => (narrow || !previewOn ? play.playMatch(m, ch) : choose(ch.id))}
            onOpen={(m, ch) => play.playMatch(m, ch)}
          />
        ) : isEvents ? (
          <EventsList
            events={events}
            filter={filter}
            now={minute}
            selectedId={selected?.id}
            onSelect={(ch) => (narrow || !previewOn ? play.playChannel(ch, zapIds) : choose(ch.id))}
            onOpen={(ch) => play.playChannel(ch, zapIds)}
          />
        ) : channels.length === 0 ? (
          <Empty icon={cat === '__fav' ? <Star size={36} /> : <List size={36} />} title={cat === '__fav' ? 'No favourite channels yet' : filter ? `No channels match “${filter}”` : 'No channels here'}>
            {cat === '__fav' && <p>Tap the heart next to a channel to add it.</p>}
          </Empty>
        ) : (
          <div className="v-list" ref={parentRef} tabIndex={0} onKeyDown={onListKey} role="listbox" aria-label="Channels" data-autofocus>
            <div style={{ height: virtualizer.getTotalSize(), position: 'relative' }}>
              {virtualizer.getVirtualItems().map((vi) => {
                const ch = channels[vi.index];
                // A city version picked in the panel keeps its group's row highlighted.
                const active = selected?.id === ch.id || (!!selected && view?.repOf.get(selected.id) === ch.id);
                return (
                  <ChannelRow
                    key={ch.id}
                    ch={ch}
                    active={active}
                    isFav={favIds.has(ch.id)}
                    now={now}
                    top={vi.start}
                    height={vi.size}
                    versions={view?.groups.get(ch.id)?.length ?? 0}
                    epgVersion={epgVersion}
                    actions={rowActions}
                  />
                );
              })}
            </div>
          </div>
        )}
      </section>
      {!narrow && shown && (
        <section className="preview-col" data-nav-group="column">
          {previewSession ? (
            <div className="preview-player">
              <VideoPlayer session={previewSession} variant="preview" channel={shown} onExpand={() => openFull(shown)} />
            </div>
          ) : (
            <div className="preview-placeholder">
              <Img src={shown.logo} alt={shown.name} className="big-logo" />
            </div>
          )}
          <div className="preview-actions">
            <h2 className="preview-title" title={shown.name}>
              <span className="ch-num">{shown.num}</span> {feedName(shown)}
            </h2>
            {versions && versions.length > 1 && (
              <label className="field version-pick">
                <span>City / version</span>
                <select className="select" value={shown.id} onChange={(e) => choose(e.target.value)}>
                  {versions.map((v) => (
                    <option key={v.id} value={v.id}>
                      {versionLabel(v)}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <div className="row gap wrap">
              <button className="btn primary" onClick={() => openFull(shown)}>
                {previewSession ? <Maximize2 size={16} /> : <Play size={16} />} {previewSession ? 'Full screen' : 'Watch'}
              </button>
              <button className="btn" onClick={() => toggleFavorite(profile.id, { kind: 'live', id: shown.id, name: shown.name, image: shown.logo })}>
                <Heart size={16} fill={favs.some((f) => f.id === shown.id) ? 'currentColor' : 'none'} /> Favourite
              </button>
              {!isNativeApp() && <button
                className="btn"
                onClick={() => {
                  const mv = useLibrary.getState().multiview[profile.id] ?? { layout: '4', slots: [null, null, null, null], audioSlot: 0 };
                  const slots = [...mv.slots];
                  const empty = slots.indexOf(null);
                  if (empty >= 0) slots[empty] = shown.id;
                  else slots[slots.length - 1] = shown.id;
                  useLibrary.getState().setMultiview(profile.id, { ...mv, slots });
                  navigate('/multiview');
                }}
              >
                <LayoutGrid size={16} /> Multi-View
              </button>}
            </div>
          </div>
          <ChannelEpg channel={shown} />
        </section>
      )}
    </div>
  );
}

/**
 * One row of the channel list. Memoised: moving the selection re-renders only the two rows whose
 * highlight changes, not the twenty on screen.
 */
const ChannelRow = memo(function ChannelRow({ ch, active, isFav, now, top, height, versions, actions }: {
  ch: Channel;
  active: boolean;
  isFav: boolean;
  now: number;
  top: number;
  height: number;
  versions: number;
  /** Changes when the guide does, so the row shows the new listing. */
  epgVersion: number;
  actions: { pick: (ch: Channel) => void; open: (ch: Channel) => void; fav: (ch: Channel) => void };
}) {
  const nn = nowNext(programmesFor(ch), now);
  return (
    <div
      role="option"
      aria-selected={active}
      className={`channel-row ${active ? 'active' : ''}`}
      style={{ transform: `translateY(${top}px)`, height }}
      onClick={() => actions.pick(ch)}
      onDoubleClick={() => actions.open(ch)}
    >
      <span className="ch-num">{ch.num}</span>
      <Img src={ch.logo} alt={ch.name} className="ch-logo" />
      <div className="ch-body">
        <div className="ch-name">
          {ch.name} {ch.archive && <Archive size={12} className="muted" aria-label="Catch-up available" />}
          {versions > 1 && <span className="chip subtle versions-chip">{versions} versions</span>}
        </div>
        {nn.now && (
          <div className="ch-now">
            <span className="now-title">{nn.now.title}</span>
            <ProgressBar value={(now - nn.now.start) / (nn.now.end - nn.now.start)} />
          </div>
        )}
      </div>
      <button
        className={`fav-inline ${isFav ? 'on' : ''}`}
        onClick={(e) => {
          e.stopPropagation();
          actions.fav(ch);
        }}
        aria-label={isFav ? 'Remove from favourites' : 'Add to favourites'}
      >
        <Heart size={16} fill={isFav ? 'currentColor' : 'none'} />
      </button>
    </div>
  );
});

/** Memoised: the Live TV page re-renders on every remote press while this shows one channel. */
export const ChannelEpg = memo(function ChannelEpg({ channel, compact }: { channel: Channel; compact?: boolean }) {
  const profile = useActiveProfile();
  const { list, loading } = useChannelProgrammes(profile, channel, { needArchive: true });
  const clock24 = useSettings((s) => s.clock24);
  const reminders = useLibrary((s) => s.reminders);
  const addReminder = useLibrary((s) => s.addReminder);
  const removeReminder = useLibrary((s) => s.removeReminder);
  const play = usePlay();
  const now = useNow(30000);
  const listRef = useRef<HTMLUListElement>(null);
  const [fixing, setFixing] = useState(false);

  const visible = useMemo(() => {
    const past = channel.archive ? list.filter((p) => p.end <= now && canCatchup(channel, p, now)).slice(-24) : [];
    const upcoming = list.filter((p) => p.end > now).slice(0, compact ? 6 : 30);
    return [...past, ...upcoming];
  }, [list, now, channel, compact]);

  useEffect(() => {
    const list = listRef.current;
    const current = list?.querySelector<HTMLElement>('.epg-item.now');
    // Keep a sliver of the previous programme visible so the archive is discoverable.
    if (list && current) list.scrollTop = Math.max(0, current.offsetTop - 56);
  }, [channel.id, loading, visible.length]);

  if (loading) return <Spinner size={20} label="Loading guide…" />;
  const fixDialog = fixing && <FixGuideDialog channel={channel} onClose={() => setFixing(false)} />;
  if (!visible.length)
    return (
      <div className="epg-missing">
        <p className="muted">No programme guide for this channel.</p>
        <button className="btn small" onClick={() => setFixing(true)}>
          <Wrench size={14} /> Fix guide
        </button>
        {fixDialog}
      </div>
    );

  const toggleReminder = (p: Programme) => {
    if (!profile) return;
    const id = `${profile.id}:${channel.id}:${p.start}`;
    if (reminders.some((r) => r.id === id)) {
      removeReminder(id);
      return;
    }
    if ('Notification' in window && Notification.permission === 'default') void Notification.requestPermission();
    addReminder({ id, profileId: profile.id, channelId: channel.id, channelName: channel.name, title: p.title, start: p.start, end: p.end });
    toast.success(`Reminder set for ${p.title}`);
  };

  let lastDay = '';
  return (
    <>
      <div className="epg-tools">
        <button className="link-btn small" onClick={() => setFixing(true)}>
          <Wrench size={13} /> Wrong guide? Fix it
        </button>
      </div>
      {fixDialog}
    <ul className="epg-list" ref={listRef}>
      {visible.map((p) => {
        const isNow = p.start <= now && p.end > now;
        const past = p.end <= now;
        const day = formatDay(p.start);
        const showDay = day !== lastDay;
        lastDay = day;
        const reminderOn = reminders.some((r) => r.id === `${profile?.id}:${channel.id}:${p.start}`);
        return (
          <li key={`${p.start}-${p.title}`} className={`epg-item ${isNow ? 'now' : ''} ${past ? 'past' : ''}`}>
            {showDay && <div className="epg-day">{day}</div>}
            <div className="epg-line">
              <span className="time">{formatClock(p.start, clock24)}</span>
              <div className="grow">
                <div className="epg-title">{p.title}</div>
                {isNow && <ProgressBar value={(now - p.start) / (p.end - p.start)} />}
                {p.desc && (isNow || !compact) && <div className="epg-desc">{p.desc}</div>}
              </div>
              {past && canCatchup(channel, p, now) && (
                <button className="btn small" onClick={() => play.playCatchup(channel, p)} title="Watch from archive">
                  <Archive size={14} /> Watch
                </button>
              )}
              {isNow && channel.archive && (
                <button className="btn small" onClick={() => play.playCatchup(channel, p)} title="Start this programme from the beginning">
                  <Play size={14} /> From start
                </button>
              )}
              {!past && !isNow && (
                <button className={`icon-btn ${reminderOn ? 'active' : ''}`} onClick={() => toggleReminder(p)} title={reminderOn ? 'Remove reminder' : 'Remind me'} aria-label={reminderOn ? `Remove reminder for ${p.title}` : `Remind me about ${p.title}`}>
                  {reminderOn ? <BellRing size={16} /> : <Bell size={16} />}
                </button>
              )}
            </div>
          </li>
        );
      })}
    </ul>
    </>
  );
});
