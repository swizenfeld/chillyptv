import type { IncomingMessage, ServerResponse } from 'node:http';
import { gzipSync } from 'node:zlib';
import { XmltvParser, type EpgData } from '../shared/xmltv.js';
import { regionFromUrl, trimGuide, type GuideWant } from '../shared/guide.js';
import { GUIDE_LINES_TYPE, guideToLines } from '../shared/guideLines.js';
import { isHttpUrl, readBody, sendError, userAgentFrom } from './util.js';
import { assertAllowedTarget } from './guard.js';

interface CacheEntry {
  at: number;
  data: EpgData | null;
  promise?: Promise<EpgData>;
  /** The last refresh failed; `data` is the last good copy. Sent as X-Guide-Error. */
  error?: string;
}

const TTL_MS = Number(process.env.CHILLY_EPG_TTL_MIN ?? 180) * 60_000;
const cache = new Map<string, CacheEntry>();
/** Parsed guides are large (a 90 MB XMLTV is ~60 MB parsed); keep the most recent few. */
const MAX_ENTRIES = 4;

/** Downloads (optionally gzipped) XMLTV and streams it through the parser. */
export async function fetchXmltv(url: string, ua: string, opts: { pastDays: number; futureDays: number }): Promise<EpgData> {
  const res = await fetch(url, { headers: { 'User-Agent': ua, Accept: '*/*' }, redirect: 'follow' });
  if (!res.ok || !res.body) throw new Error(`EPG download failed: HTTP ${res.status}`);
  const now = Date.now();
  const parser = new XmltvParser({ from: now - opts.pastDays * 86_400_000, to: now + opts.futureDays * 86_400_000 });
  let stream: ReadableStream<Uint8Array> = res.body;
  const reader0 = stream.getReader();
  const first = await reader0.read();
  reader0.releaseLock();
  const head = first.value;
  // Re-assemble the stream with the sniffed first chunk.
  const rest = stream;
  stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      if (head) controller.enqueue(head);
      const r = rest.getReader();
      for (;;) {
        const { done, value } = await r.read();
        if (done) break;
        controller.enqueue(value);
      }
      controller.close();
    },
  });
  const gz = head && head[0] === 0x1f && head[1] === 0x8b;
  if (gz) stream = stream.pipeThrough(new DecompressionStream('gzip') as unknown as TransformStream<Uint8Array, Uint8Array>);
  const decoder = new TextDecoder();
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parser.push(decoder.decode(value, { stream: true }));
  }
  parser.push(decoder.decode());
  return parser.finish();
}

/**
 * GET  /api/epg?url=…           → the whole guide as JSON.
 * POST /api/epg?url=…  {wants: [[guideId, name, country?], …], keep: [guideId, …]}
 *                               → only listings for those channels (see trimGuide).
 * Both are gzipped when the client accepts it.
 */
export async function serveEpg(req: IncomingMessage, res: ServerResponse, params: URLSearchParams): Promise<void> {
  const url = params.get('url');
  if (!isHttpUrl(url)) return sendError(res, 400, 'Missing or invalid url parameter');
  try {
    await assertAllowedTarget(url);
  } catch (e) {
    return sendError(res, 403, (e as Error).message);
  }
  let wants: GuideWant[] | null = null;
  let keep: string[] = [];
  if (req.method === 'POST') {
    try {
      const body = JSON.parse(await readBody(req, 16 * 1024 * 1024)) as { wants?: unknown; keep?: unknown };
      wants = Array.isArray(body.wants) ? (body.wants as unknown[]).filter((w): w is GuideWant => Array.isArray(w) && typeof w[0] === 'string' && typeof w[1] === 'string' && (w[2] === undefined || w[2] === null || typeof w[2] === 'string')) : [];
      keep = Array.isArray(body.keep) ? (body.keep as unknown[]).filter((k): k is string => typeof k === 'string') : [];
    } catch {
      return sendError(res, 400, 'Invalid JSON body');
    }
  }
  const ua = userAgentFrom(params);
  const pastDays = Math.min(14, Math.max(0, Number(params.get('past') ?? 3)));
  const futureDays = Math.min(14, Math.max(1, Number(params.get('future') ?? 4)));
  const key = `${url}|${pastDays}|${futureDays}`;
  const force = params.get('refresh') === '1';

  let entry = cache.get(key);
  if (force || !entry?.data || Date.now() - entry.at > TTL_MS) {
    if (!entry?.promise) {
      const promise = fetchXmltv(url, ua, { pastDays, futureDays });
      entry = { at: entry?.at ?? 0, data: entry?.data ?? null, promise, error: entry?.error };
      cache.set(key, entry);
      promise
        .then((data) => {
          cache.delete(key);
          cache.set(key, { at: Date.now(), data });
          while (cache.size > MAX_ENTRIES) cache.delete(cache.keys().next().value!);
        })
        .catch((err: Error) => {
          const e = cache.get(key);
          if (e) {
            e.promise = undefined;
            e.error = err.message;
          }
        });
    }
    try {
      await entry.promise;
    } catch (e) {
      if (!entry.data) return sendError(res, 502, (e as Error).message);
      // Recorded here too: the .catch above runs a tick later, after this reply would have gone out.
      (cache.get(key) ?? entry).error = (e as Error).message;
    }
    entry = cache.get(key)!;
  }
  const data = wants ? trimGuide(entry.data!, wants, keep, regionFromUrl(url)) : entry.data!;
  // format=lines: one line per guide channel, which the app decodes a slice at a time.
  const lines = params.get('format') === 'lines';
  const json = Buffer.from(lines ? guideToLines(data) : JSON.stringify(data));
  const acceptsGzip = /\bgzip\b/.test(String(req.headers['accept-encoding'] ?? ''));
  const body = acceptsGzip ? gzipSync(json, { level: 6 }) : json;
  res.writeHead(200, {
    'Content-Type': `${lines ? GUIDE_LINES_TYPE : 'application/json'}; charset=utf-8`,
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    'X-Guide-Listings': String(Object.keys(data.programmes).length),
    ...(entry.error ? { 'X-Guide-Error': entry.error.slice(0, 200) } : {}),
    'Access-Control-Expose-Headers': 'X-Guide-Error, X-Guide-Listings',
    ...(acceptsGzip ? { 'Content-Encoding': 'gzip' } : {}),
  });
  res.end(body);
}
