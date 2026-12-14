/**
 * The guide as lines, the server's answer to the web app: decoding a 10-20 MB guide as one JSON
 * value froze the page (over half a second on a Fire TV stick), line by line it is decoded a slice
 * at a time. Line 1 holds everything but the channels and listings; then channel batches
 * (["C", [channel…]]) and one line per guide channel's listings (["P", id, [listing…]]).
 */
import { inSlices } from './slices.js';
import type { EpgData } from './xmltv.js';

export const GUIDE_LINES_TYPE = 'application/x-ndjson';

export function guideToLines(data: EpgData): string {
  const { channels, programmes, ...meta } = data;
  const out = [JSON.stringify(meta)];
  const list = Object.values(channels);
  for (let i = 0; i < list.length; i += 1000) out.push(JSON.stringify(['C', list.slice(i, i + 1000)]));
  for (const id of Object.keys(programmes)) out.push(JSON.stringify(['P', id, programmes[id]]));
  return out.join('\n');
}

type Line = ['C', EpgData['channels'][string][]] | ['P', string, EpgData['programmes'][string]];

function reader(): { data: EpgData; take: (line: string) => void } {
  const data = { channels: {}, programmes: {}, fetchedAt: 0 } as EpgData;
  let first = true;
  return {
    data,
    take: (line) => {
      if (!line) return;
      if (first) {
        first = false;
        Object.assign(data, JSON.parse(line));
        return;
      }
      const v = JSON.parse(line) as Line;
      if (v[0] === 'C') for (const ch of v[1]) data.channels[ch.id] = ch;
      else data.programmes[v[1]] = v[2];
    },
  };
}

export async function guideFromLines(text: string): Promise<EpgData> {
  const r = reader();
  await inSlices(text.split('\n'), r.take);
  return r.data;
}

/**
 * The same, read as it arrives: each chunk is decoded and its lines taken a slice at a time, so the
 * whole answer never sits in memory as one string (turning 12 MB into one string, and holding it,
 * froze the page for about a second on a Fire TV stick).
 */
export async function guideFromStream(body: ReadableStream<Uint8Array>): Promise<EpgData> {
  const r = reader();
  const decoder = new TextDecoder();
  const source = body.getReader();
  let rest = '';
  for (;;) {
    const { done, value } = await source.read();
    const text = rest + (value ? decoder.decode(value, { stream: !done }) : done ? decoder.decode() : '');
    const lines = text.split('\n');
    rest = done ? '' : (lines.pop() ?? '');
    await inSlices(lines, r.take);
    if (done) break;
  }
  return r.data;
}
