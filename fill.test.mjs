// Run: node fill.test.mjs
import assert from 'node:assert/strict';
import { findAreas, fillArea, undo, composite, compositeIdx, rleEncode, rleDecode, hex } from './fill.js';

// draw(x, y) returns the grey level of a pixel (0 black, 255 white)
function page(w, h, draw) {
  const rgba = new Uint8ClampedArray(w * h * 4).fill(255);
  for (let i = 0; i < w * h; i++) rgba.fill(draw(i % w, (i / w) | 0) ?? 255, i * 4, i * 4 + 3);
  return rgba;
}
const red = hex('#ff0000'), blue = hex('#0000ff');

{ // a page split by a full black line
  const w = 41, h = 20, rgba = page(w, h, (x) => (x === 20 ? 0 : 255));
  const areas = findAreas(rgba, w, h), colors = new Uint32Array(w * h);
  assert.ok(areas.every(Boolean), 'every pixel belongs to an area, lines included');
  const step = fillArea(areas, colors, w, 0, 0, red);
  assert.equal(colors[19], red, 'left side fills up to the line');
  assert.equal(colors[21], 0, 'right side untouched');
  assert.equal(fillArea(areas, colors, w, 1, 1, red), null, 'same color twice is a no-op');
  assert.equal(fillArea(areas, colors, w, -1, 0, red), null, 'off the page is a no-op');
  assert.equal(fillArea(areas, colors, w, 3, h, red), null, 'below the page is a no-op');
  undo(colors, fillArea(areas, colors, w, 1, 1, blue));
  assert.equal(colors[0], red, 'undo restores previous color');
  const out = new Uint8ClampedArray(rgba.length), px = (o, x) => [...o.slice(x * 4, x * 4 + 4)];
  composite(rgba, colors, out);
  assert.deepEqual(px(out, 0), [255, 0, 0, 255], 'red pixel');
  assert.deepEqual(px(out, 20), [0, 0, 0, 255], 'line stays black');
  assert.deepEqual(px(out, 30), [255, 255, 255, 255], 'uncolored stays white');
  const out2 = new Uint8ClampedArray(rgba.length);
  compositeIdx(rgba, colors, out2, step.idx);
  assert.deepEqual(px(out2, 0), [255, 0, 0, 255], 'partial composite paints listed pixels');
}

{ // a small break in a line does not leak, and a thin pale line still counts as a line
  const w = 41, h = 30;
  for (const [name, draw] of [['2px break', (x, y) => (x === 20 && y !== 14 && y !== 15 ? 0 : 255)], ['pale line', (x) => (x === 20 ? 200 : 255)]]) {
    const areas = findAreas(page(w, h, draw), w, h);
    assert.notEqual(areas[5 * w + 5], areas[5 * w + 35], `${name}: the two sides are separate areas`);
  }
}

{ // disco ball: grey tiles with white gaps between them and no outline
  const w = 600, h = 500, mid = 250, r = 80, from = (x, y) => Math.hypot(x - mid, y - mid);
  const shades = [20, 170, 243, 90, 200];
  const tile = (x, y) => from(x, y) < r && x % 12 > 1 && y % 12 > 1;
  const areas = findAreas(page(w, h, (x, y) => (tile(x, y) ? shades[(((x / 12) | 0) + 2 * ((y / 12) | 0)) % 5] : 255)), w, h);
  const colors = new Uint32Array(w * h);
  fillArea(areas, colors, w, 5, 5, blue);
  let leaked = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (from(x, y) < r - 12 && colors[y * w + x]) leaked++;
  assert.equal(leaked, 0, 'coloring the background leaves the ball alone');
  fillArea(areas, colors, w, mid, mid, red);
  const ball = colors.filter((c) => c === red).length / (Math.PI * r ** 2);
  assert.ok(ball > 0.85 && ball < 1.1, `one tap colors the whole ball, not one tile (${ball.toFixed(2)})`);
}

{ // a small closed detail is its own area
  const w = 60, h = 60, areas = findAreas(page(w, h, (x, y) => (Math.max(Math.abs(x - 30), Math.abs(y - 30)) === 5 ? 0 : 255)), w, h);
  assert.notEqual(areas[30 * w + 30], areas[0]);
}

{ // run-length save round trip
  const c = new Uint32Array([0, 0, 0, red, red, blue, 0]);
  assert.deepEqual([...rleDecode(rleEncode(c), c.length)], [...c]);
  assert.equal(rleEncode(new Uint32Array(1e6)).length, 2, 'blank page encodes tiny');
}

assert.notEqual(hex('#000000'), 0, 'black is a real color, not "uncolored"');
console.log('ok');
