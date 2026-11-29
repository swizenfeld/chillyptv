import { describe, expect, it } from 'vitest';
import { thumbUrl } from '../../src/lib/api';

describe('tile thumbnails', () => {
  it('asks TMDB for a tile-sized copy', () => {
    expect(thumbUrl('https://image.tmdb.org/t/p/original/abc.jpg', 'poster')).toBe('https://image.tmdb.org/t/p/w342/abc.jpg');
    expect(thumbUrl('https://image.tmdb.org/t/p/w600_and_h900_bestv2/abc.jpg', 'poster')).toBe('https://image.tmdb.org/t/p/w342/abc.jpg');
    expect(thumbUrl('http://image.tmdb.org/t/p/w1280/still.jpg', 'wide')).toBe('http://image.tmdb.org/t/p/w500/still.jpg');
  });
  it('leaves other hosts alone', () => {
    expect(thumbUrl('http://provider.example:8080/images/abc.jpg', 'poster')).toBe('http://provider.example:8080/images/abc.jpg');
    expect(thumbUrl(undefined, 'poster')).toBeUndefined();
  });
});
