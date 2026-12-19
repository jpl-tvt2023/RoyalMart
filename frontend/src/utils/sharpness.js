// Is a photo of a bill sharp enough to read? A hint only (the camera shows
// "This may be blurry" and never stops the photo being used): the variance of
// the Laplacian -- how strongly brightness changes from one pixel to the next --
// over a small grey copy. Printed text gives sharp edges and a high figure; a
// shaken or out-of-focus photo smears them and gives a low one.
//
// A copy of RAMS's frontend/src/utils/sharpness.js (the two apps share one
// camera design, 2026-12-20): change one, change the other.

export const SAMPLE_SIDE = 640; // the long side of the copy that is measured
export const BLURRY_BELOW = 40;

// rgba: the ImageData's data (r, g, b, a per pixel), width x height pixels.
export function laplacianVariance(rgba, width, height) {
  if (width < 3 || height < 3) return 0;
  const grey = new Float32Array(width * height);
  for (let i = 0, p = 0; i < grey.length; i += 1, p += 4) {
    grey[i] = 0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2];
  }
  let sum = 0;
  let sumSq = 0;
  let n = 0;
  for (let y = 1; y < height - 1; y += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      const i = y * width + x;
      const lap = grey[i - width] + grey[i + width] + grey[i - 1] + grey[i + 1] - 4 * grey[i];
      sum += lap;
      sumSq += lap * lap;
      n += 1;
    }
  }
  const mean = sum / n;
  return sumSq / n - mean * mean;
}

// Whether a canvas holding the photo looks blurry. False when it can't tell.
export function looksBlurry(canvas) {
  try {
    const scale = Math.min(1, SAMPLE_SIDE / Math.max(canvas.width, canvas.height));
    const w = Math.max(1, Math.round(canvas.width * scale));
    const h = Math.max(1, Math.round(canvas.height * scale));
    const small = document.createElement('canvas');
    small.width = w;
    small.height = h;
    const ctx = small.getContext('2d');
    ctx.drawImage(canvas, 0, 0, w, h);
    return laplacianVariance(ctx.getImageData(0, 0, w, h).data, w, h) < BLURRY_BELOW;
  } catch {
    return false;
  }
}
