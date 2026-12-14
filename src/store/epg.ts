import { create } from 'zustand';
import { useEffect, useState } from 'react';
import { del as idbDel, get as idbGet, keys as idbKeys, set as idbSet } from 'idb-keyval';
import { GUIDE_LINES_TYPE, guideFromLines, guideFromStream } from '../../shared/guideLines';
import { parseXmltv, type EpgData, type EpgProgrammeTuple } from '../../shared/xmltv';
import { backendHealth, epgEndpoint, fetchUpstreamText, proxyActive } from '../lib/api';
import { normalize, matchScore } from '../lib/search';
import { XtreamClient } from '../lib/xtream';
import type { Catalog, Channel, Profile, Programme } from '../lib/types';
import { useSettings } from './settings';
import { useLibrary } from './library';
import { useCatalog } from './catalog';
import { autoGuideKey, buildGuideResolverInSlices, guideChannelRegion, listingCount, regionFromUrl, trimGuide, type GuideResolver, type GuideWant } from '../../shared/guide';
import { eventListing } from '../../shared/events';
import { isNativeApp } from '../native/player';
import { loadGuideNatively } from '../native/guide';
import { channelTags } from '../lib/channelTags';

const STALE_MS = 6 * 60 * 60 * 1000;

export interface EpgSourceStatus {
  url: string;
  ok: boolean;
  channels: number;
  error?: string;
}

export interface GuideOutage {
  since: number;
  error: string;
}

const outageKey = (profileId: string) => `chilly.guideOutage.${profileId}`;
function readOutage(profileId: string): GuideOutage | null {
  try {
    return JSON.parse(localStorage.getItem(outageKey(profileId)) ?? 'null') as GuideOutage | null;
  } catch {
    return null;
  }
}
function writeOutage(profileId: string, o: GuideOutage | null): void {
  try {
    if (o) localStorage.setItem(outageKey(profileId), JSON.stringify(o));
    else localStorage.removeItem(outageKey(profileId));
  } catch {
    /* private mode */
  }
}

/** While the guide is down, try again this often (and on every app start). */
const OUTAGE_RETRY_MS = 60 * 60 * 1000;
let lastAttempt = 0;

interface EpgState {
  profileId: string | null;
  data: EpgData | null;
  status: 'idle' | 'loading' | 'ready' | 'error';
  error: string | null;
  version: number;
  /** Result of the last download, per guide source. */
  sources: EpgSourceStatus[];
  /** Set while the guide can't be downloaded: since when, and why. Cleared by the next success. */
  outage: GuideOutage | null;
  /** Forget resolved channel → guide links (after a manual fix). */
  invalidate: () => void;
  /** `force` re-downloads on the server too; `refetch` only skips the "still fresh" check. */
  load: (profile: Profile, catalog: Catalog, opts?: { force?: boolean; refetch?: boolean }) => Promise<void>;
}

let resolver: GuideResolver | null = null;
let loadGeneration = 0;
// Keyed by channel id; the channel object is kept so a playlist refresh (new event names) recomputes.
const resolvedCache = new Map<string, { ch: Channel; list: Programme[] }>();

/** Switches to a guide's index. Built in slices beforehand (buildGuideResolverInSlices). */
function applyResolver(r: GuideResolver): void {
  resolver = r;
  resolvedCache.clear();
}

/** Guide channel key for a catalogue channel: manual fix first, then id, name and cleaned name. */
export function resolveGuideKey(ch: Channel, depth = 0): string | undefined {
  if (!resolver) return undefined;
  const profileId = useEpg.getState().profileId;
  const override = profileId ? useLibrary.getState().epgOverrides[profileId]?.[ch.id] : undefined;
  if (override?.startsWith('x:')) return override.slice(2);
  if (override?.startsWith('c:') && depth < 3) {
    const other = useCatalog.getState().index?.channelById.get(override.slice(2));
    if (other) return resolveGuideKey(other, depth + 1);
  }
  // The automatic link only changes with the guide (a new resolver): cached per channel object.
  const hit = autoKeys.get(ch);
  if (hit && hit.resolver === resolver) return hit.key;
  const tags = channelTags(ch);
  const key = autoGuideKey(resolver, ch.epgId, ch.name, tags.base, tags.region ?? '');
  // (Before the categories are indexed the channel's country may still be unknown: not kept.)
  if (useCatalog.getState().index) autoKeys.set(ch, { resolver, key });
  return key;
}

const autoKeys = new WeakMap<Channel, { resolver: GuideResolver; key: string | undefined }>();

/** How the channel's guide was found, for the "Fix guide" dialog. */
export function guideLinkKind(ch: Channel): 'manual' | 'borrowed' | 'auto' | 'none' {
  const profileId = useEpg.getState().profileId;
  const override = profileId ? useLibrary.getState().epgOverrides[profileId]?.[ch.id] : undefined;
  if (override?.startsWith('x:')) return 'manual';
  if (override?.startsWith('c:')) return 'borrowed';
  return resolveGuideKey(ch) ? 'auto' : 'none';
}

function toProgramme(t: EpgProgrammeTuple, shiftMs: number): Programme {
  return { start: t[0] + shiftMs, end: t[1] + shiftMs, title: t[2], desc: t[3] || undefined, subtitle: t[4] || undefined, category: t[5] || undefined, episode: t[6] || undefined };
}

/**
 * What the guide must cover: every playlist channel ([guide id, name]) and the guide channels
 * picked by hand in "Fix guide". Everything else is dropped — on a big provider most of the guide
 * describes channels the playlist doesn't have.
 */
function guideWants(profile: Profile, catalog: Catalog): { wants: GuideWant[]; keep: string[] } {
  const overrides = useLibrary.getState().epgOverrides[profile.id] ?? {};
  return {
    wants: catalog.channels.map((c) => {
      const region = channelTags(c).region;
      return region ? [c.epgId ?? '', c.name, region] : [c.epgId ?? '', c.name];
    }),
    keep: Object.values(overrides).filter((v) => v.startsWith('x:')).map((v) => v.slice(2)),
  };
}

// ------------------------------------------------------------- saved copy ---
// The guide (a few hundred thousand listings on a big provider) is saved in parts of 300 guide
// channels: as one record, reading it back at start-up froze a Fire TV stick for a second.

const GUIDE_PART = 300;
const pause = () => new Promise<void>((r) => setTimeout(r, 0));

async function saveGuide(profileId: string, data: EpgData): Promise<void> {
  const ids = Object.keys(data.programmes);
  const parts = Math.ceil(ids.length / GUIDE_PART);
  for (let i = 0; i < parts; i++) {
    const part: EpgData['programmes'] = {};
    for (const id of ids.slice(i * GUIDE_PART, (i + 1) * GUIDE_PART)) part[id] = data.programmes[id];
    await idbSet(`epg:${profileId}:p${i}`, part);
    await pause();
  }
  // The main record last: until it's written, the previous one still describes complete parts.
  await idbSet(`epg:${profileId}`, { ...data, programmes: {}, guideParts: parts });
  for (const k of await idbKeys()) {
    const m = typeof k === 'string' && k.startsWith(`epg:${profileId}:p`) ? Number(k.slice(`epg:${profileId}:p`.length)) : NaN;
    if (m >= parts) await idbDel(k);
  }
}

async function loadSavedGuide(profileId: string): Promise<EpgData | undefined> {
  const main = await idbGet<EpgData>(`epg:${profileId}`);
  if (!main?.guideParts) return main; // saved by an older version: one record
  const programmes: EpgData['programmes'] = {};
  for (let i = 0; i < main.guideParts; i++) {
    await pause();
    const part = await idbGet<EpgData['programmes']>(`epg:${profileId}:p${i}`);
    if (!part) return undefined; // incomplete: download it again
    Object.assign(programmes, part);
  }
  return { ...main, programmes, guideParts: undefined };
}

/** Removes every saved part of a profile's guide. */
export async function forgetGuide(profileId: string): Promise<void> {
  const prefix = `epg:${profileId}`;
  for (const k of await idbKeys()) if (typeof k === 'string' && (k === prefix || k.startsWith(`${prefix}:`))) await idbDel(k);
}

/** Fingerprint of the playlist's channels as the guide trimming sees them (id, guide id, name). */
const sigs = new WeakMap<Catalog, string>();
function playlistSig(catalog: Catalog): string {
  let s = sigs.get(catalog);
  if (s === undefined) {
    let h = 0x811c9dc5;
    for (const c of catalog.channels) {
      const k = `${c.id}\u0001${c.epgId ?? ''}\u0001${c.name}\u0002`;
      for (let i = 0; i < k.length; i++) h = Math.imul(h ^ k.charCodeAt(i), 0x01000193);
    }
    s = `${catalog.channels.length}:${(h >>> 0).toString(36)}`;
    sigs.set(catalog, s);
  }
  return s;
}

/** A guide plus, when the server could only serve its last good copy, why the refresh failed. */
type Download = EpgData & { staleError?: string };

/**
 * A country guide's channels carry its country ("ESPN 2" in an Argentina guide is Argentina's),
 * so the combined guide still knows it once merged with the provider's.
 */
function tagSourceRegion<T extends EpgData>(data: T, url: string): T {
  const region = regionFromUrl(url);
  if (!region) return data;
  for (const ch of Object.values(data.channels)) if (!ch.region && guideChannelRegion(ch.id, ch.name) === undefined) ch.region = region;
  return data;
}

async function downloadEpg(url: string, profile: Profile, catalog: Catalog, force: boolean): Promise<Download> {
  return tagSourceRegion(await fetchGuide(url, profile, catalog, force), url);
}

async function fetchGuide(url: string, profile: Profile, catalog: Catalog, force: boolean): Promise<Download> {
  const s = useSettings.getState();
  const { wants, keep } = guideWants(profile, catalog);
  if (proxyActive() && backendHealth()?.ok) {
    const res = await fetch(epgEndpoint(url, { ua: profile.userAgent, past: s.epgPastDays, future: s.epgFutureDays, refresh: force, lines: true }), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ wants, keep }),
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      throw new Error((body as { error?: string }).error ?? `EPG HTTP ${res.status}`);
    }
    // Line by line, decoded a slice at a time (an older server answers with one JSON value).
    const lines = (res.headers.get('Content-Type') ?? '').includes(GUIDE_LINES_TYPE);
    const data = (lines ? await (res.body ? guideFromStream(res.body) : res.text().then(guideFromLines)) : await res.json()) as Download;
    const stale = res.headers.get('X-Guide-Error');
    if (stale) data.staleError = stale;
    return data;
  }
  const now = Date.now();
  // The Android / Fire TV app reads the guide natively and only keeps what the playlist needs.
  if (isNativeApp()) return loadGuideNatively(url, profile.userAgent, wants, keep, { from: now - s.epgPastDays * 86_400_000, to: now + s.epgFutureDays * 86_400_000 });
  const text = await fetchUpstreamText(url, { ua: profile.userAgent });
  return trimGuide(parseXmltv(text, { from: now - s.epgPastDays * 86_400_000, to: now + s.epgFutureDays * 86_400_000 }), wants, keep, regionFromUrl(url));
}

/** `a` (earlier source) wins for channels both have; `b` fills the rest. */
function merge(a: EpgData, b: EpgData): EpgData {
  const programmes = { ...a.programmes };
  for (const [id, list] of Object.entries(b.programmes)) if (!programmes[id]?.length) programmes[id] = list;
  const counts = a.counts || b.counts ? { ...(b.counts ?? {}), ...(a.counts ?? {}) } : undefined;
  return { channels: { ...b.channels, ...a.channels }, programmes, fetchedAt: Math.min(a.fetchedAt, b.fetchedAt), ...(counts ? { counts } : {}) };
}

export const useEpg = create<EpgState>()((set, get) => ({
  profileId: null,
  data: null,
  status: 'idle',
  error: null,
  version: 0,
  sources: [],
  outage: null,
  invalidate: () => {
    resolvedCache.clear();
    set({ version: get().version + 1 });
  },
  load: async (profile, catalog, opts = {}) => {
    const switching = get().profileId !== profile.id;
    if (switching) {
      resolver = null;
      resolvedCache.clear();
      xtreamCache.clear();
      set({ profileId: profile.id, data: null, status: 'loading', error: null, version: get().version + 1, outage: readOutage(profile.id) });
      lastAttempt = 0;
      const cached = await loadSavedGuide(profile.id).catch(() => undefined);
      if (get().profileId !== profile.id) return;
      if (cached) {
        const r = await buildGuideResolverInSlices(cached);
        if (get().profileId !== profile.id) return;
        applyResolver(r);
        set({ data: cached, status: 'ready', version: get().version + 1 });
      }
    }
    const current = get().data;
    // A trimmed guide must be fetched again when the playlist gains channels it has no listings for.
    // Checking means linking every channel to the guide (seconds on a Fire TV stick with 15,000
    // channels), so it only happens when the channel list differs from the one the guide was saved for.
    const sig = playlistSig(catalog);
    const missing = () => {
      if (!current?.counts || current.forPlaylist === sig) return false;
      const gap = catalog.channels.some((ch) => {
        const k = resolveGuideKey(ch);
        return !!k && !current.programmes[k] && (current.counts![k] ?? 0) > 0;
      });
      if (!gap) current.forPlaylist = sig;
      return gap;
    };
    const fresh = current && Date.now() - current.fetchedAt < STALE_MS && !missing();
    // During an outage the saved copy may still be "fresh", but the provider is retried hourly.
    const retryDue = !!get().outage && Date.now() - lastAttempt > OUTAGE_RETRY_MS;
    if (!opts.force && !opts.refetch && ((fresh && !retryDue) || (get().outage && !retryDue && lastAttempt))) return;
    lastAttempt = Date.now();
    // Provider guide first; extra sources only fill channels it lacks.
    const urls = [...new Set([...catalog.epgUrls, ...(profile.extraEpgUrls ?? [])].map((u) => u.trim()).filter(Boolean))];
    if (!urls.length) {
      set({ status: current ? 'ready' : 'idle' });
      return;
    }
    set({ status: current ? 'ready' : 'loading', error: null });
    // Only the newest download may land: an older one (started before a guide channel was linked
    // by hand) finishing last would drop that channel's listings.
    const gen = ++loadGeneration;
    try {
      let merged: EpgData | null = null;
      const sources: EpgSourceStatus[] = [];
      for (const [i, url] of urls.slice(0, 8).entries()) {
        try {
          const d = await downloadEpg(url, profile, catalog, !!opts.force || retryDue);
          const { staleError, ...guide } = d;
          merged = merged ? merge(merged, guide) : guide;
          // A last-good copy keeps the listings but still counts as the source being down.
          sources.push({ url, ok: !staleError, channels: Object.keys(d.counts ?? d.programmes).length, ...(staleError ? { error: staleError } : {}) });
        } catch (e) {
          // The provider's guide failed this time: its last listings stay (the extra sources fill
          // around them) rather than the guide shrinking to the extra sources alone.
          if (i === 0 && current) {
            merged = current;
            sources.push({ url, ok: false, channels: Object.keys(current.counts ?? current.programmes).length, error: `${(e as Error).message}. Showing the last listings` });
          } else sources.push({ url, ok: false, channels: 0, error: (e as Error).message });
        }
      }
      if (get().profileId !== profile.id || gen !== loadGeneration) return;
      if (!merged) {
        set({ sources });
        throw new Error(sources.find((x) => x.error)?.error ?? 'EPG unavailable');
      }
      // Resolver and data must change together: a render in between would resolve against the
      // new guide's keys but read the old guide's listings, and cache an empty list. The index is
      // built in slices first (tens of thousands of guide channels), then both switch at once.
      const r = await buildGuideResolverInSlices(merged);
      if (get().profileId !== profile.id || gen !== loadGeneration) return;
      applyResolver(r);
      // The provider's own guide is the first source; extra sources alone don't end an outage.
      const providerOk = sources[0]?.ok ?? true;
      const outage = providerOk ? null : (get().outage ?? { since: Date.now(), error: sources[0].error ?? 'unavailable' });
      writeOutage(profile.id, outage);
      set({ data: merged, status: 'ready', error: null, sources, version: get().version + 1, outage });
      // Only a fresh provider guide vouches for this channel list (a kept last copy may predate it).
      merged.forPlaylist = providerOk ? playlistSig(catalog) : undefined;
      await saveGuide(profile.id, merged).catch(() => {});
    } catch (e) {
      if (get().profileId !== profile.id || gen !== loadGeneration) return;
      const outage = get().outage ?? { since: Date.now(), error: (e as Error).message };
      writeOutage(profile.id, outage);
      set({ status: current ? 'ready' : 'error', error: (e as Error).message, outage });
    }
  },
}));

const eventCache = new WeakMap<Channel, Programme[]>();

/**
 * A listing built from an event channel's own name ("US (ESPN+ 166) | Green Bay vs. Milwaukee
 * (2026-10-31 14:03:05)"). Keyed by channel object: a playlist refresh brings new names.
 */
function eventProgrammes(ch: Channel): Programme[] {
  let list = eventCache.get(ch);
  if (!list) {
    const e = eventListing(ch.name);
    list = e ? [{ start: e.start, end: e.end, title: e.title, category: e.category, fromName: true }] : [];
    eventCache.set(ch, list);
  }
  return list;
}

/** Resolves programmes for a channel from the loaded XMLTV, or from its name for event channels (sync, cached). */
export function programmesFor(ch: Channel | undefined): Programme[] {
  if (!ch) return [];
  const data = useEpg.getState().data;
  if (!data || !resolver) return eventProgrammes(ch);
  const cached = resolvedCache.get(ch.id);
  if (cached?.ch === ch) return cached.list;
  const key = resolveGuideKey(ch);
  const shift = useSettings.getState().epgShiftHours * 3_600_000;
  let list = key ? (data.programmes[key] ?? []).map((t) => toProgramme(t, shift)) : [];
  if (!list.length) list = eventProgrammes(ch);
  resolvedCache.set(ch.id, { ch, list });
  return list;
}

/**
 * A channel's listings overlapping [from, to), read straight from the guide data: today's matches
 * need a day of listings, not every guided channel's whole guide turned into objects.
 */
export function programmesBetween(ch: Channel, from: number, to: number): Programme[] {
  const within = (list: Programme[]) => list.filter((p) => p.end > from && p.start < to);
  const data = useEpg.getState().data;
  if (!data || !resolver) return within(eventProgrammes(ch));
  const cached = resolvedCache.get(ch.id);
  if (cached?.ch === ch) return within(cached.list);
  const key = resolveGuideKey(ch);
  const tuples = key ? data.programmes[key] : undefined;
  if (!tuples?.length) return within(eventProgrammes(ch));
  const shift = useSettings.getState().epgShiftHours * 3_600_000;
  const out: Programme[] = [];
  for (const t of tuples) if (t[1] + shift > from && t[0] + shift < to) out.push(toProgramme(t, shift));
  return out;
}

/**
 * Listings for an event channel (its name gives the event), else nothing: what the Events list
 * needs, without loading every channel's guide (programmesFor on 15,000 channels is slow).
 */
export function eventProgrammesFor(ch: Channel): Programme[] {
  const ev = eventProgrammes(ch);
  return ev.length ? programmesFor(ch) : ev;
}

/**
 * Prepares each channel's guide link, tags and event listing a little at a time while the app is
 * idle, so the first visit to Live TV or Sports today doesn't stall doing it for 15,000 channels.
 * Returns a cancel function.
 */
export function warmChannels(channels: Channel[]): () => void {
  let i = 0;
  let timer = 0;
  const step = () => {
    const t0 = performance.now();
    while (i < channels.length && performance.now() - t0 < 8) {
      const ch = channels[i++];
      resolveGuideKey(ch);
      eventProgrammes(ch);
    }
    if (i < channels.length) timer = window.setTimeout(step, 16);
  };
  timer = window.setTimeout(step, 1500);
  return () => window.clearTimeout(timer);
}

/** Guide channels with listings, for the manual "Fix guide" picker. */
export function guideChannelHasListings(id: string): boolean {
  const data = useEpg.getState().data;
  return !!data && listingCount(data, id) > 0;
}

export function nowNext(list: Programme[], now = Date.now()): { now?: Programme; next?: Programme } {
  let lo = 0;
  let hi = list.length - 1;
  let idx = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (list[mid].start <= now) {
      idx = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  const cur = idx >= 0 && list[idx].end > now ? list[idx] : undefined;
  const next = list[idx + 1] ?? (idx < 0 ? list[0] : undefined);
  return { now: cur, next };
}

// ---- Xtream per-channel fallback ---------------------------------------------
const xtreamCache = new Map<string, { at: number; list: Programme[]; promise?: Promise<Programme[]> }>();

export function fetchXtreamEpg(profile: Profile, ch: Channel): Promise<Programme[]> {
  const key = `${profile.id}:${ch.id}`;
  const hit = xtreamCache.get(key);
  if (hit && (hit.promise || Date.now() - hit.at < 10 * 60_000)) return hit.promise ?? Promise.resolve(hit.list);
  const promise = new XtreamClient(profile)
    .channelEpg(ch.id)
    .catch(() => new XtreamClient(profile).shortEpg(ch.id, 10))
    .catch(() => [] as Programme[])
    .then((list) => {
      xtreamCache.set(key, { at: Date.now(), list });
      return list;
    });
  xtreamCache.set(key, { at: Date.now(), list: hit?.list ?? [], promise });
  return promise;
}

/**
 * Programmes for a channel: XMLTV first, falling back to the Xtream API.
 * Re-renders when the EPG store changes.
 */
export function useChannelProgrammes(profile: Profile | null, ch: Channel | undefined, opts: { needArchive?: boolean } = {}): { list: Programme[]; loading: boolean } {
  const version = useEpg((s) => s.version);
  const [extra, setExtra] = useState<{ id: string; list: Programme[] } | null>(null);
  const [loading, setLoading] = useState(false);
  const xml = programmesFor(ch);
  void version;
  const wantXtream = !!profile && profile.type === 'xtream' && !!ch && (xml.length === 0 || !!(opts.needArchive && ch.archive));
  useEffect(() => {
    if (!wantXtream || !profile || !ch) return;
    let alive = true;
    setLoading(true);
    fetchXtreamEpg(profile, ch).then((list) => {
      if (!alive) return;
      setExtra({ id: ch.id, list });
      setLoading(false);
    });
    return () => {
      alive = false;
    };
  }, [wantXtream, profile, ch]);
  if (wantXtream && extra?.id === ch?.id && extra.list.length) {
    if (!xml.length) return { list: extra.list, loading: false };
    // Combine: XMLTV for details, Xtream for archive flags.
    const archived = new Set(extra.list.filter((p) => p.archive).map((p) => p.start));
    return { list: xml.map((p) => (archived.has(p.start) ? { ...p, archive: true } : p)), loading: false };
  }
  return { list: xml, loading: wantXtream && loading };
}

export interface EpgSearchHit {
  channel: Channel;
  programme: Programme;
  score: number;
}

/** Full-text search across all loaded programmes ("where is the match on?"). */
export function searchProgrammes(channels: Channel[], query: string, limit = 80): EpgSearchHit[] {
  if (!normalize(query)) return [];
  const now = Date.now();
  const hits: EpgSearchHit[] = [];
  for (const ch of channels) {
    for (const p of programmesFor(ch)) {
      if (p.end < now - 3 * 86_400_000) continue;
      const score = matchScore(query, p.title) || matchScore(query, `${p.title} ${p.subtitle ?? ''} ${p.category ?? ''}`) * 0.5;
      if (score > 0) hits.push({ channel: ch, programme: p, score: score + (p.end > now ? 50 : 0) - Math.abs(p.start - now) / 3_600_000 });
    }
  }
  hits.sort((a, b) => b.score - a.score);
  return hits.slice(0, limit);
}
