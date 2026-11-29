import { Capacitor, registerPlugin } from '@capacitor/core';
import { autoGuideKey, buildGuideResolver, regionFromUrl, type GuideWant } from '../../shared/guide';
import type { EpgData } from '../../shared/xmltv';

interface NativeGuidePlugin {
  scan(o: { url: string; userAgent?: string }): Promise<{ file: string; channels: { id: string; name: string; icon?: string }[]; counts: Record<string, number> }>;
  programmes(o: { file: string; ids: string[]; from: number; to: number }): Promise<{ listings: string }>;
}

const NativeGuide = registerPlugin<NativeGuidePlugin>('NativeGuide');

/**
 * Loads an XMLTV guide on the device (Android / Fire TV app) keeping only the listings the playlist
 * needs: the native side scans the guide's channels, the shared resolver picks the ones linked to
 * playlist channels (or linked by hand), and only those listings come back to the web view.
 */
type Scan = Awaited<ReturnType<NativeGuidePlugin['scan']>>;

/** Guides being downloaded: a second request for the same guide (a refresh while one runs) waits for it. */
const scanning = new Map<string, Promise<Scan>>();

function scanGuide(url: string, ua: string | undefined): Promise<Scan> {
  let p = scanning.get(url);
  if (!p) {
    p = NativeGuide.scan({ url, userAgent: ua }).finally(() => scanning.delete(url));
    scanning.set(url, p);
  }
  return p;
}

export async function loadGuideNatively(url: string, ua: string | undefined, wants: GuideWant[], keep: string[], window: { from: number; to: number }): Promise<EpgData> {
  const scan = await scanGuide(url, ua);
  const channels: EpgData['channels'] = {};
  for (const c of scan.channels) if (c.id) channels[c.id] = { id: c.id, name: c.name, icon: c.icon };
  const skeleton: EpgData = { channels, programmes: {}, counts: scan.counts, fetchedAt: Date.now() };
  const resolver = buildGuideResolver(skeleton, regionFromUrl(url));
  const ids = new Set(keep.filter((id) => scan.counts[id]));
  // Linking 15,000 channels to the guide, and decoding the listings, happen in short slices so
  // the remote stays responsive while a guide refresh runs in the background.
  await inSlices(wants, ([epgId, name, region]) => {
    const k = autoGuideKey(resolver, epgId || undefined, name, undefined, region || undefined);
    if (k && scan.counts[k]) ids.add(k);
  });
  const { listings } = await NativeGuide.programmes({ file: scan.file, ids: [...ids], from: window.from, to: window.to });
  const text = await (await fetch(Capacitor.convertFileSrc(listings))).text();
  const programmes: EpgData['programmes'] = {};
  await inSlices(text.split('\n'), (line) => {
    if (!line) return;
    const [id, list] = JSON.parse(line) as [string, EpgData['programmes'][string]];
    programmes[id] = list;
  });
  return { ...skeleton, programmes };
}

/** Runs `fn` over `items` in ~10 ms slices with a pause between them. */
async function inSlices<T>(items: T[], fn: (item: T) => void): Promise<void> {
  let i = 0;
  while (i < items.length) {
    const t0 = performance.now();
    while (i < items.length && performance.now() - t0 < 10) fn(items[i++]);
    if (i < items.length) await new Promise<void>((r) => setTimeout(r, 0));
  }
}
