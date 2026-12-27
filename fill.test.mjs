// Run: node fill.test.mjs
import assert from 'node:assert/strict';
import { wallMask, dilate, floodFill, undo, composite, compositeIdx, rleEncode, rleDecode, hex } from './fill.js';

function page(w, h, black) {
  const rgba = new Uint8ClampedArray(w * h * 4).fill(255);
  for (const [x, y] of black) rgba.fill(0, (y * w + x) * 4, (y * w + x) * 4 + 3);
  return rgba;
}
const red = hex('#ff0000'), blue = hex('#0000ff');

{ // 7x5 page split by a full black line at x=3, no gap closing
  const w = 7, h = 5, rgba = page(w, h, [0, 1, 2, 3, 4].map(y => [3, y]));
  const walls = wallMask(rgba), colors = new Uint32Array(w * h);
  assert.equal(floodFill(walls, walls, colors, w, h, 3, 2, red), null, 'tapping a line does nothing');
  const step = floodFill(walls, walls, colors, w, h, 0, 0, red);
  assert.equal(step.idx.length, 15, 'left area is 3x5');
  assert.equal(colors[6], 0, 'right area untouched (no wrap across row edge)');
  assert.equal(floodFill(walls, walls, colors, w, h, 1, 1, red), null, 'same color twice is a no-op');
  const step2 = floodFill(walls, walls, colors, w, h, 1, 1, blue);
  undo(colors, step2);
  assert.equal(colors[0], red, 'undo restores previous color');
  const out = new Uint8ClampedArray(rgba.length);
  composite(rgba, colors, out);
  assert.deepEqual([...out.slice(0, 4)], [255, 0, 0, 255], 'red pixel');
  assert.deepEqual([...out.slice(12, 16)], [0, 0, 0, 255], 'line stays black');
  assert.deepEqual([...out.slice(24, 28)], [255, 255, 255, 255], 'uncolored stays white');
  const out2 = new Uint8ClampedArray(rgba.length);
  compositeIdx(rgba, colors, out2, step.idx);
  assert.deepEqual([...out2.slice(0, 4)], [255, 0, 0, 255], 'partial composite paints listed pixels');
}

{ // 21x9 page: vertical line at x=10 with a 2px gap at y=4..5
  const w = 21, h = 9, line = [0, 1, 2, 3, 6, 7, 8].map(y => [10, y]);
  const rgba = page(w, h, line), walls = wallMask(rgba);
  const leaky = new Uint32Array(w * h);
  floodFill(walls, walls, leaky, w, h, 0, 0, red);
  assert.equal(leaky[w - 1], red, 'without gap closing the color leaks to the right side');

  const closed = dilate(walls, w, h, 2), colors = new Uint32Array(w * h);
  floodFill(walls, closed, colors, w, h, 0, 0, red, 2);
  assert.equal(colors[w - 1], 0, 'with gap closing the right side stays uncolored');
  assert.equal(colors[9], red, 'color grows back to touch the line');
  floodFill(walls, closed, colors, w, h, w - 1, 0, blue, 2);
  assert.equal(colors[11], blue, 'right side fills up to the line too');
  assert.equal(colors.filter(c => c === 0).length, 7 + 2, 'only the line and the 2px gap itself stay uncolored');
}

{ // tiny detail thinner than the gap closing still fills (falls back to real lines)
  const w = 7, h = 7, ring = [];
  for (let i = 1; i <= 5; i++) ring.push([i, 1], [i, 5], [1, i], [5, i]);
  const rgba = page(w, h, ring), walls = wallMask(rgba), closed = dilate(walls, w, h, 2);
  const colors = new Uint32Array(w * h);
  const step = floodFill(walls, closed, colors, w, h, 3, 3, red, 2);
  assert.equal(step.idx.length, 9, '3x3 inside of a small box fills exactly');
}

{ // run-length save round trip
  const c = new Uint32Array([0, 0, 0, red, red, blue, 0]);
  assert.deepEqual([...rleDecode(rleEncode(c), c.length)], [...c]);
  assert.equal(rleEncode(new Uint32Array(1e6)).length, 2, 'blank page encodes tiny');
}

assert.notEqual(hex('#000000'), 0, 'black is a real color, not "uncolored"');
console.log('ok');
