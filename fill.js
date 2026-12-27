// Pure coloring logic, no DOM: shared by app.js and fill.test.mjs.

const luminance = (rgba, i) => rgba[i * 4 + 3] ? 0.299 * rgba[i * 4] + 0.587 * rgba[i * 4 + 1] + 0.114 * rgba[i * 4 + 2] : 255;

// Thickens a mask by r pixels (square kernel), so gaps up to ~2r wide close up.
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

// Splits a page into the areas a person would color, and returns one area number per pixel.
// Flood filling from the tap is not enough: a shape drawn in greys with no outline (a disco ball)
// is full of holes, so the background would pour into it.
//   1. Barriers are dark lines plus solid grey shapes. Closing gaps of ~2*gap px between them
//      leaves the open areas; each grey shape is an area too.
//   2. Whatever is left is thinner than the gap: slivers in corners join the area they open onto,
//      but a mesh of many small pieces is a textured object and becomes one area of its own.
//   3. Lines go to the nearest area, so a tap on a line still colors something. Colors multiply,
//      so black stays black.
export function findAreas(rgba, w, h) {
  const n = w * h, side = Math.max(w, h);
  const gap = Math.max(1, Math.round(side / 530)); // 3px on a full-size page
  const lum = new Uint8Array(n), hist = new Uint32Array(256);
  for (let i = 0; i < n; i++) hist[lum[i] = luminance(rgba, i)]++;
  let paper = 255; // scans are rarely pure white
  for (let v = 254; v > 200; v--) if (hist[v] > hist[paper]) paper = v;

  const dark = new Uint8Array(n), notGrey = new Uint8Array(n);
  for (let i = 0; i < n; i++) { dark[i] = lum[i] < 160 ? 1 : 0; notGrey[i] = dark[i] || lum[i] >= paper - 6 ? 1 : 0; }
  // keep only grey that is solid: soft line edges and JPEG noise are too thin to survive this
  const r = gap > 1 ? 2 : 1, core = dilate(notGrey, w, h, r);
  for (let i = 0; i < n; i++) core[i] ^= 1;
  const solid = dilate(core, w, h, r), barrier = new Uint8Array(n);
  // thin pale lines are lines too; next to a dark line the same grey is only its soft edge
  const softEdge = dilate(dark, w, h, 2);
  for (let i = 0; i < n; i++) if (lum[i] < paper - 35 && !softEdge[i] && !solid[i]) dark[i] = 1;
  for (let i = 0; i < n; i++) barrier[i] = dark[i] | solid[i];
  const closed = dilate(barrier, w, h, gap);

  const area = new Int32Array(n), queue = new Int32Array(n), size = [0], thin = [false];
  let count = 0;
  const label = (free, isThin) => {
    for (let s = 0; s < n; s++) {
      if (area[s] || !free(s)) continue;
      let head = 0, tail = 0; queue[tail++] = s; area[s] = ++count;
      const add = (j) => { if (!area[j] && free(j)) { area[j] = count; queue[tail++] = j; } };
      while (head < tail) {
        const i = queue[head++], x = i % w;
        if (x > 0) add(i - 1); if (x < w - 1) add(i + 1); if (i >= w) add(i - w); if (i < n - w) add(i + w);
      }
      size[count] = tail; thin[count] = isThin;
    }
  };
  label((i) => !closed[i], false);
  label((i) => solid[i], false);

  // Spreads areas outward one ring at a time into pixels that `into` allows.
  const spread = (into, rings) => {
    let tail = 0;
    for (let i = 0; i < n; i++) if (area[i]) {
      const x = i % w;
      if ((x > 0 && !area[i - 1]) || (x < w - 1 && !area[i + 1]) || (i >= w && !area[i - w]) || (i < n - w && !area[i + w])) queue[tail++] = i;
    }
    for (let head = 0, ring = 0; ring < rings && head < tail; ring++) for (const end = tail; head < end; head++) {
      const i = queue[head], x = i % w, a = area[i];
      const add = (j) => { if (!area[j] && into(j)) { area[j] = a; size[a]++; queue[tail++] = j; } };
      if (x > 0) add(i - 1); if (x < w - 1) add(i + 1); if (i >= w) add(i - w); if (i < n - w) add(i + w);
    }
  };
  spread((i) => !dark[i], gap + 1);
  label((i) => !dark[i], true);

  // How much do areas touch with no line between them? Lists [a, b, pixels] once per pair.
  const touching = () => {
    const m = new Map();
    const meet = (i, j) => {
      const a = area[i], b = area[j];
      if (a === b || dark[i] || dark[j]) return;
      const k = Math.min(a, b) * (count + 1) + Math.max(a, b); m.set(k, (m.get(k) || 0) + 1);
    };
    for (let i = 0; i < n; i++) { if (i % w < w - 1) meet(i, i + 1); if (i < n - w) meet(i, i + w); }
    return [...m].map(([k, t]) => [Math.floor(k / (count + 1)), k % (count + 1), t]);
  };
  const relabel = (to) => {
    size.fill(0);
    for (let i = 0; i < n; i++) if (area[i]) size[area[i] = to[area[i]]]++;
  };
  // Average width of each area: its size divided by its longest side.
  const widths = () => {
    const x0 = new Float64Array(count + 1).fill(w), y0 = new Float64Array(count + 1).fill(h), x1 = new Float64Array(count + 1), y1 = new Float64Array(count + 1);
    for (let i = 0; i < n; i++) {
      const a = area[i], x = i % w, y = (i / w) | 0;
      if (x < x0[a]) x0[a] = x; if (x > x1[a]) x1[a] = x; if (y < y0[a]) y0[a] = y; if (y > y1[a]) y1[a] = y;
    }
    return x0.map((_, a) => size[a] / Math.max(x1[a] - x0[a] + 1, y1[a] - y0[a] + 1));
  };
  const same = () => Int32Array.from({ length: count + 1 }, (_, a) => a);
  // For each area `from` accepts: the neighbour `into` accepts that it touches most, and by how much.
  const closest = (pairs, from, into) => {
    const best = same(), most = new Uint32Array(count + 1);
    for (const [a, b, t] of pairs) for (const [me, other] of [[a, b], [b, a]])
      if (from(me) && into(other) && t > most[me]) { most[me] = t; best[me] = other; }
    return { best, most };
  };

  // Crumbs in corners and slivers that run along an area join that area.
  const along = closest(touching(), (a) => thin[a], (a) => !thin[a]), thickness = widths();
  relabel(along.best.map((b, a) => (size[a] < 60 * gap || along.most[a] > 0.5 * size[a] / thickness[a] ? b : a)));

  // Small pieces that share a real edge form one object, and so do lengths of the same thin strip.
  // A break in a line is narrower than either.
  const pairs = touching(), width = widths(), small = (a) => size[a] < n * 0.0015, group = same();
  const root = (a) => { while (group[a] !== a) a = group[a] = group[group[a]]; return a; };
  for (const [a, b, t] of pairs)
    if (small(a) && small(b) && ((t > 2 * gap && t > 0.6 * Math.sqrt(Math.min(size[a], size[b]))) || t > 0.8 * Math.min(width[a], width[b]))) group[root(a)] = root(b);
  const pieces = new Uint32Array(count + 1);
  for (let a = 1; a <= count; a++) if (size[a]) pieces[root(a)]++;
  // Many pieces: a textured object such as a disco ball. A few: just part of what surrounds them.
  const textured = (a) => pieces[root(a)] >= 8;
  const halves = pairs.filter(([a, b]) => textured(a) && textured(b)); // dark tiles can cut one object in two
  for (const [a, b] of halves) if (root(a) !== root(b)) { pieces[root(b)] += pieces[root(a)]; group[root(a)] = root(b); }
  const loose = closest(pairs, (a) => small(a) && !textured(a), (a) => !small(a));
  relabel(same().map((a) => {
    if (textured(a)) return root(a);
    return thin[a] || loose.most[a] > 1.4 * Math.sqrt(size[a]) ? loose.best[a] : a;
  }));

  // Specks too small to tap are left to the nearest area, like the lines.
  for (let i = 0; i < n; i++) if (size[area[i]] < 9 * gap * gap) area[i] = 0;
  spread(() => true, Infinity);
  return area;
}

// Colors the whole area under (x, y). Returns {idx, prev} for undo, or null if nothing changes.
export function fillArea(area, colors, w, x, y, color) {
  const a = area[y * w + x], all = new Uint32Array(area.length);
  if (x < 0 || x >= w || !a) return null; // !a also covers y off the page (undefined)
  let len = 0;
  for (let i = 0; i < area.length; i++) if (area[i] === a) all[len++] = i;
  const ids = all.slice(0, len), prev = ids.map((i) => colors[i]);
  if (prev.every((c) => c === color)) return null;
  for (const i of ids) colors[i] = color;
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
