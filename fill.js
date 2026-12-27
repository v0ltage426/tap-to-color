// Pure coloring logic, no DOM: shared by app.js and fill.test.mjs.

// Dark pixels are "walls" (the printed lines) that a fill can't cross.
export function wallMask(rgba, threshold = 160) {
  const n = rgba.length / 4, walls = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const p = i * 4;
    const lum = 0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2];
    walls[i] = rgba[p + 3] > 0 && lum < threshold ? 1 : 0;
  }
  return walls;
}

// Thickens walls by r pixels (square kernel), so gaps up to ~2r wide in a
// scanned line no longer let color leak through.
export function dilate(mask, w, h, r) {
  const tmp = new Uint8Array(mask.length), out = new Uint8Array(mask.length);
  for (let y = 0; y < h; y++) {
    let count = 0;
    for (let x = -r; x < w; x++) {
      if (x + r < w && mask[y * w + x + r]) count++;
      if (x - r - 1 >= 0 && mask[y * w + x - r - 1]) count--;
      if (x >= 0) tmp[y * w + x] = count > 0 ? 1 : 0;
    }
  }
  for (let x = 0; x < w; x++) {
    let count = 0;
    for (let y = -r; y < h; y++) {
      if (y + r < h && tmp[(y + r) * w + x]) count++;
      if (y - r - 1 >= 0 && tmp[(y - r - 1) * w + x]) count--;
      if (y >= 0) out[y * w + x] = count > 0 ? 1 : 0;
    }
  }
  return out;
}

const neighbors = (i, w, n) => {
  const px = i % w;
  return [px > 0 ? i - 1 : -1, px < w - 1 ? i + 1 : -1, i - w, i + w].filter(j => j >= 0 && j < n);
};

// Fills the area under (x, y) with color.
// walls: the real lines; closed: dilate(walls) (pass walls itself to disable gap closing).
// colors: Uint32Array, one packed color per pixel (0 = uncolored).
// The fill runs inside `closed`, then grows `grow` px back toward the real lines
// so the color still meets them. Returns {idx, prev} for undo, or null.
export function floodFill(walls, closed, colors, w, h, x, y, color, grow = 0) {
  const n = w * h, start = y * w + x;
  if (x < 0 || y < 0 || x >= w || y >= h || walls[start] || colors[start] === color) return null;
  // A tap inside a spot thinner than the gap-closing (a tiny detail) falls back to the real lines.
  const block = closed[start] ? walls : closed;
  const target = colors[start], seen = new Uint8Array(n), idx = [start];
  seen[start] = 1;
  for (let k = 0; k < idx.length; k++) {
    for (const j of neighbors(idx[k], w, n)) {
      if (!seen[j] && !block[j] && colors[j] === target) { seen[j] = 1; idx.push(j); }
    }
  }
  if (block === closed) {
    let frontier = idx.slice();
    for (let ring = 0; ring < grow && frontier.length; ring++) {
      const next = [];
      for (const i of frontier) for (const j of neighbors(i, w, n)) {
        // only inside the thickened band, so growing can never cross into the next area
        if (!seen[j] && closed[j] && !walls[j] && colors[j] === target) { seen[j] = 1; next.push(j); }
      }
      for (const j of next) idx.push(j);
      frontier = next;
    }
  }
  const ids = Uint32Array.from(idx), prev = new Uint32Array(ids.length);
  for (let k = 0; k < ids.length; k++) { prev[k] = colors[ids[k]]; colors[ids[k]] = color; }
  return { idx: ids, prev };
}

export function undo(colors, step) {
  for (let k = 0; k < step.idx.length; k++) colors[step.idx[k]] = step.prev[k];
}

// Pixel = fill color multiplied by the original page, so anti-aliased line
// edges stay dark instead of leaving a white halo.
function shade(rgba, colors, out, i) {
  const p = i * 4, c = colors[i];
  out[p] = c ? (rgba[p] * ((c >> 16) & 255)) / 255 : rgba[p];
  out[p + 1] = c ? (rgba[p + 1] * ((c >> 8) & 255)) / 255 : rgba[p + 1];
  out[p + 2] = c ? (rgba[p + 2] * (c & 255)) / 255 : rgba[p + 2];
  out[p + 3] = 255;
}

export function composite(rgba, colors, out) {
  for (let i = 0; i < colors.length; i++) shade(rgba, colors, out, i);
}

// Same as composite, only for the listed pixels (used by the fill animation).
export function compositeIdx(rgba, colors, out, idx, from = 0, to = idx.length) {
  for (let k = from; k < to; k++) shade(rgba, colors, out, idx[k]);
}

// Run-length encoding for saving a page's colors: flat areas compress to a few KB.
export function rleEncode(colors) {
  const out = [];
  for (let i = 0; i < colors.length;) {
    let j = i + 1;
    while (j < colors.length && colors[j] === colors[i]) j++;
    out.push(colors[i], j - i);
    i = j;
  }
  return Uint32Array.from(out);
}

export function rleDecode(rle, n) {
  const colors = new Uint32Array(n);
  let p = 0;
  for (let k = 0; k < rle.length && p < n; k += 2) {
    colors.fill(rle[k], p, Math.min(n, p + rle[k + 1]));
    p += rle[k + 1];
  }
  return colors;
}

export const hex = (s) => parseInt(s.slice(1), 16) | 0x1000000; // keep nonzero even for black
