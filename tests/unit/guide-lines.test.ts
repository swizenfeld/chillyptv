import { describe, expect, it } from 'vitest';
import { guideFromLines, guideFromStream, guideToLines } from '../../shared/guideLines';
import type { EpgData } from '../../shared/xmltv';

describe('guide as lines (server → web app)', () => {
  it('round-trips every channel, listing and field', async () => {
    const data: EpgData = {
      fetchedAt: 1,
      counts: { a: 2, b: 1, c: 7 },
      forPlaylist: '3:abc',
      channels: Object.fromEntries(Array.from({ length: 2500 }, (_, i) => [`ch${i}`, { id: `ch${i}`, name: `Channel ${i}`, ...(i % 2 ? { icon: 'x.png' } : {}) }])),
      programmes: {
        a: [[0, 1, 'News', 'Desc with\nnewline', '', 'News', 'S1E1'], [1, 2, 'Más fútbol']],
        b: [[5, 6, 'Late "show"']],
      },
    };
    const text = guideToLines(data);
    expect(text.split('\n').length).toBe(1 + 3 + 2); // meta, 3 channel batches, 2 listing lines
    expect(await guideFromLines(text)).toEqual(data);
    // Read as it arrives, in awkward chunks (mid-line, mid-character: "Más fútbol").
    const bytes = new TextEncoder().encode(text);
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        for (let i = 0; i < bytes.length; i += 997) c.enqueue(bytes.slice(i, i + 997));
        c.close();
      },
    });
    expect(await guideFromStream(stream)).toEqual(data);
  });
});
