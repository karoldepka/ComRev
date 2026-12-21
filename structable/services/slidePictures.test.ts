import { describe, expect, it } from 'vitest';
import { pictureSeed, pictureSizeFor, slidePictureUrl } from './slidePictures';

describe('slide pictures', () => {
  const size = { width: 1280, height: 720 };

  it('asks for a picture of the name’s words, the same one each time', () => {
    const url = slidePictureUrl('I  am\ncalm', 'node_a', 0, size);
    expect(url).toMatch(/^https:\/\/image\.pollinations\.ai\/prompt\/I%20am%20calm\./);
    expect(url).toContain('width=1280');
    expect(url).toContain('nologo=true');
    expect(slidePictureUrl('I am calm', 'node_a', 0, size)).toBe(url);
  });

  it('gives another picture for another variant or node', () => {
    expect(pictureSeed('node_a', 1)).not.toBe(pictureSeed('node_a', 0));
    expect(pictureSeed('node_b', 0)).not.toBe(pictureSeed('node_a', 0));
  });

  it('asks for nothing without words', () => {
    expect(slidePictureUrl('   ', 'node_a', 0, size)).toBeNull();
  });

  it('cuts a long name', () => {
    const url = slidePictureUrl('word '.repeat(400), 'node_a', 0, size) ?? '';
    expect(decodeURIComponent(url).length).toBeLessThan(500);
  });

  it('paints portrait pictures for portrait screens', () => {
    expect(pictureSizeFor(400, 800)).toEqual({ width: 720, height: 1280 });
    expect(pictureSizeFor(1600, 900)).toEqual({ width: 1280, height: 720 });
  });
});
