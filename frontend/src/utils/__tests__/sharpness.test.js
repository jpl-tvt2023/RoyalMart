import { describe, expect, test } from 'vitest';
import { BLURRY_BELOW, laplacianVariance } from '../sharpness';

// The blurry-photo hint the bill camera shows (a copy of RAMS's sharpness.js).
const image = (w, h, grey) => {
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const v = grey(x, y);
      rgba.set([v, v, v, 255], (y * w + x) * 4);
    }
  }
  return rgba;
};

describe('sharpness', () => {
  test('a flat page has no edges: no variance, so it reads as blurry', () => {
    expect(laplacianVariance(image(20, 20, () => 128), 20, 20)).toBe(0);
  });

  test('sharp black-on-white strokes score far above the blurry line', () => {
    const stripes = image(40, 40, (x) => (x % 4 < 2 ? 0 : 255));
    expect(laplacianVariance(stripes, 40, 40)).toBeGreaterThan(BLURRY_BELOW * 100);
  });

  test('a smooth gradient, like a smeared photo, scores below it', () => {
    const smooth = image(40, 40, (x) => x * 6);
    expect(laplacianVariance(smooth, 40, 40)).toBeLessThan(BLURRY_BELOW);
  });

  test('an image too small to measure scores 0', () => {
    expect(laplacianVariance(image(2, 2, () => 0), 2, 2)).toBe(0);
  });
});
