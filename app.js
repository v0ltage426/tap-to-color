import { wallMask, dilate, floodFill, undo, composite, compositeIdx, rleEncode, rleDecode, hex } from './fill.js';

const PENCILS = [
  ['Red', '#e63e44'], ['Orange', '#fa8440'], ['Yellow', '#ffcf3f'], ['Lime', '#a9d24b'],
  ['Green', '#3aa45c'], ['Teal', '#1fa59f'], ['Sky blue', '#6cc3f2'], ['Blue', '#3a68d8'],
  ['Purple', '#8359c9'], ['Pink', '#ff86b5'], ['Peach', '#ffc7a2'], ['Brown', '#8d5b3d'],
  ['Tan', '#d9b487'], ['Grey', '#a5abb9'], ['Black', '#2b2a35'], ['White', '#ffffff'],
];
const FIRST = 6; // sky blue
const MAX_SIDE = 1600; // shortcut: caps resolution for phone speed; raise for print-quality exports
const GAP = 2;         // closes breaks in lines up to ~4px at MAX_SIDE
const MAX_ZOOM = 6;
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
const $ = (id) => document.getElementById(id);
const canvas = $('c'), ctx = canvas.getContext('2d', { willReadFrequently: true });

// ---------- state ----------
let book = { key: '', title: '', pages: [] }; // pages: () => Promise<drawable>
let pageNo = 0, page, walls, closed, colors, img, steps = [], current = hex(PENCILS[FIRST][1]);
let soundOn = localStorage.getItem('ttc-sound') !== 'off';

// ---------- pencils ----------
const pencils = $('pencils');
// viewBox is much longer than any pencil shown: "xMax slice" keeps the tip and crops the tail.
const pencilSvg = (name) => `<svg viewBox="0 0 600 40" preserveAspectRatio="xMaxYMid slice" aria-hidden="true">
  <path fill="var(--wood)" d="M530 0 592 17.5Q598 20 592 22.5L530 40Z"/><path fill="#0000001a" d="M530 29 592 21 Q596 21 592 22.5L530 40Z"/>
  <path fill="var(--c)" d="M574 12.4 592 17.5Q598 20 592 22.5L574 27.6Q569 20 574 12.4Z"/>
  <path fill="color-mix(in oklab, var(--c), #fff 30%)" d="M0 0H532Q544 5.5 534 11H0Z"/>
  <path fill="var(--c)" d="M0 11H534Q552 20 534 29H0Z"/>
  <path fill="color-mix(in oklab, var(--c), #1c1a2b 18%)" d="M0 29H534Q544 34.5 532 40H0Z"/>
  <text x="526" y="25.5" fill="var(--print)">${name}</text></svg>`;
const luminance = (n) => (0.299 * (n >> 16 & 255) + 0.587 * (n >> 8 & 255) + 0.114 * (n & 255));
function pick(b, c) {
  current = hex(c);
  document.documentElement.style.setProperty('--hold', c);
  pencils.querySelectorAll('.pencil').forEach(p => p.setAttribute('aria-pressed', p === b));
}
PENCILS.forEach(([name, c], i) => {
  const b = document.createElement('button');
  b.className = 'pencil'; b.title = name; b.setAttribute('aria-label', name);
  b.style.setProperty('--c', c); b.style.setProperty('--print', luminance(hex(c)) > 125 ? '#1c1a2b' : '#fff');
  b.innerHTML = pencilSvg(name);
  b.onclick = () => pick(b, c);
  pencils.append(b);
  if (i === FIRST) pick(b, c);
});

// ---------- saving progress on this device (IndexedDB) ----------
const db = new Promise((ok, fail) => {
  const r = indexedDB.open('tap-to-color', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('pages');
  r.onsuccess = () => ok(r.result); r.onerror = () => fail(r.error);
});
async function store(mode, fn) {
  const t = (await db).transaction('pages', mode);
  return new Promise((ok, fail) => { const r = fn(t.objectStore('pages')); r.onsuccess = () => ok(r.result); r.onerror = () => fail(r.error); });
}
const pageKey = () => `${book.key}#${pageNo}`;
let saveTimer;
function saveSoon() {
  clearTimeout(saveTimer);
  const key = pageKey(), data = colors;
  saveTimer = setTimeout(() => store('readwrite', s => s.put(rleEncode(data).buffer, key)).catch(() => {}), 400);
}

// ---------- page loading ----------
function fitCanvas() {
  const st = $('stage'), cs = getComputedStyle(st);
  const aw = st.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
  const ah = st.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
  const s = Math.min(aw / canvas.width, ah / canvas.height);
  canvas.style.width = `${Math.floor(canvas.width * s)}px`;
  canvas.style.height = `${Math.floor(canvas.height * s)}px`;
}
addEventListener('resize', () => { fitCanvas(); setZoom(1, 0, 0); });

async function showPage(n, dir = 0) {
  const sheet = $('paperStack');
  if (dir && !reduceMotion) {
    sheet.className = dir > 0 ? 'turn-out-left' : 'turn-out-right';
    await new Promise(r => setTimeout(r, 220));
  }
  pageNo = n;
  const src = await book.pages[n]();
  const w = src.naturalWidth || src.width, h = src.naturalHeight || src.height;
  const s = Math.min(1, MAX_SIDE / Math.max(w, h));
  canvas.width = Math.round(w * s); canvas.height = Math.round(h * s);
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height); // transparent PNGs -> white paper
  ctx.drawImage(src, 0, 0, canvas.width, canvas.height);
  page = ctx.getImageData(0, 0, canvas.width, canvas.height).data.slice();
  walls = wallMask(page);
  closed = dilate(walls, canvas.width, canvas.height, GAP);
  const saved = await store('readonly', s => s.get(pageKey())).catch(() => null);
  colors = saved ? rleDecode(new Uint32Array(saved), canvas.width * canvas.height) : new Uint32Array(canvas.width * canvas.height);
  img = ctx.createImageData(canvas.width, canvas.height);
  steps = []; updateButtons();
  $('nav').hidden = book.pages.length < 2; // before fitting: the nav row takes space from the page
  $('pageLabel').textContent = `${n + 1} of ${book.pages.length}`;
  sheet.dataset.under = Math.min(2, book.pages.length - 1 - n);
  $('prev').disabled = n === 0; $('next').disabled = n === book.pages.length - 1;
  say('');
  draw(); fitCanvas(); setZoom(1, 0, 0);
  if (dir && !reduceMotion) sheet.className = dir > 0 ? 'turn-in-left' : 'turn-in-right';
}

function draw() { composite(page, colors, img.data); ctx.putImageData(img, 0, 0); }

// Covers the empty stage while a book loads, or explains why it didn't.
function say(text) { $('status').textContent = text; document.body.classList.toggle('busy', !!text); }
function open(promise) {
  say('Opening the book…');
  promise.catch((err) => { console.error(err); say('This book didn’t open. Check the link, or choose “Open a book” to pick a PDF or picture from this device.'); });
}

const loadImage = (url) => new Promise((ok, fail) => {
  const im = new Image(); im.crossOrigin = 'anonymous';
  im.onload = () => ok(im); im.onerror = () => fail(new Error(`Couldn't open ${url}`)); im.src = url;
});

async function openPdf(data, key, title, by) {
  const pdfjs = await import('https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.min.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.worker.min.mjs';
  const pdf = await pdfjs.getDocument(data).promise;
  const pages = Array.from({ length: pdf.numPages }, (_, i) => async () => {
    const p = await pdf.getPage(i + 1);
    const vp = p.getViewport({ scale: MAX_SIDE / Math.max(p.view[2], p.view[3]) });
    const off = Object.assign(document.createElement('canvas'), { width: Math.round(vp.width), height: Math.round(vp.height) });
    const octx = off.getContext('2d');
    octx.fillStyle = '#fff'; octx.fillRect(0, 0, off.width, off.height);
    await p.render({ canvasContext: octx, viewport: vp }).promise;
    return off;
  });
  return openBook({ key, title, by, pages });
}

function openBook(b) {
  book = b;
  $('title').textContent = b.title;
  $('author').textContent = b.by ? `by ${b.by}` : '';
  document.title = `${b.title} · Coloring time`;
  return showPage(0);
}

$('open').onclick = () => $('file').click();
$('file').onchange = (e) => {
  const f = e.target.files[0]; if (!f) return;
  e.target.value = ''; // so the same file can be picked again
  const key = `file:${f.name}:${f.size}`, title = f.name.replace(/\.[^.]+$/, '');
  if (f.type === 'application/pdf') return open(f.arrayBuffer().then(data => openPdf({ data }, key, title)));
  const url = URL.createObjectURL(f);
  open(openBook({ key, title, pages: [() => loadImage(url)] }));
};

$('prev').onclick = () => pageNo > 0 && showPage(pageNo - 1, -1);
$('next').onclick = () => pageNo < book.pages.length - 1 && showPage(pageNo + 1, 1);
addEventListener('keydown', (e) => {
  if (e.key === 'ArrowLeft') $('prev').click();
  if (e.key === 'ArrowRight') $('next').click();
  if ((e.ctrlKey || e.metaKey) && e.key === 'z') { e.preventDefault(); $('undo').click(); }
});

// ---------- coloring ----------
function updateButtons() { $('undo').disabled = steps.length === 0; }

function fillAt(x, y) {
  const step = floodFill(walls, closed, colors, canvas.width, canvas.height, x, y, current, 2 * GAP);
  if (!step) return;
  steps.push(step); if (steps.length > 50) steps.shift();
  updateButtons(); pop(); saveSoon();
  animateFill(step.idx, x, y);
}

// Color spreads out from the tap point: reveal the region in distance rings.
function animateFill(idx, x, y) {
  const w = canvas.width;
  let x0 = w, y0 = canvas.height, x1 = 0, y1 = 0, far = 1;
  const dist = new Float32Array(idx.length);
  for (let k = 0; k < idx.length; k++) {
    const px = idx[k] % w, py = (idx[k] / w) | 0;
    if (px < x0) x0 = px; if (px > x1) x1 = px; if (py < y0) y0 = py; if (py > y1) y1 = py;
    dist[k] = Math.hypot(px - x, py - y); if (dist[k] > far) far = dist[k];
  }
  const dirty = () => ctx.putImageData(img, 0, 0, x0, y0, x1 - x0 + 1, y1 - y0 + 1);
  if (reduceMotion || idx.length < 400) { compositeIdx(page, colors, img.data, idx); return dirty(); }
  // bucket by distance (counting sort): a full sort of millions of pixels lags on phones
  const RINGS = 32, start = new Uint32Array(RINGS + 1), ring = new Uint8Array(idx.length);
  for (let k = 0; k < idx.length; k++) { ring[k] = Math.min(RINGS - 1, (dist[k] / far * RINGS) | 0); start[ring[k] + 1]++; }
  for (let r = 0; r < RINGS; r++) start[r + 1] += start[r];
  const order = new Uint32Array(idx.length);
  for (let k = 0; k < idx.length; k++) order[start[ring[k]]++] = idx[k];
  const t0 = performance.now(), dur = 260;
  let done = 0;
  (function frame(now) {
    const t = Math.min(1, (now - t0) / dur), upto = Math.round(order.length * (1 - (1 - t) ** 2));
    compositeIdx(page, colors, img.data, order, done, upto); done = upto; dirty();
    if (t < 1) requestAnimationFrame(frame);
  })(t0);
}

$('undo').onclick = () => { const s = steps.pop(); if (s) { undo(colors, s); draw(); saveSoon(); } updateButtons(); };
$('clear').onclick = () => {
  if (!colors.some(Boolean)) return;
  const idx = [], prev = [];
  colors.forEach((c, i) => { if (c) { idx.push(i); prev.push(c); } });
  steps.push({ idx: Uint32Array.from(idx), prev: Uint32Array.from(prev) }); // so "start again" can be undone
  colors.fill(0); draw(); saveSoon(); updateButtons();
};
$('save').onclick = () => {
  const a = document.createElement('a');
  a.download = `${book.title} - page ${pageNo + 1}.png`; a.href = canvas.toDataURL(); a.click();
};

// ---------- sound: a soft synthesized "pop", no audio files ----------
let audio;
function pop() {
  if (!soundOn) return;
  audio ??= new AudioContext();
  const o = audio.createOscillator(), g = audio.createGain(), t = audio.currentTime;
  o.type = 'sine';
  o.frequency.setValueAtTime(520 + Math.random() * 160, t);
  o.frequency.exponentialRampToValueAtTime(180, t + 0.14);
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(0.25, t + 0.01);
  g.gain.exponentialRampToValueAtTime(0.0001, t + 0.18);
  o.connect(g).connect(audio.destination); o.start(t); o.stop(t + 0.2);
}
$('sound').setAttribute('aria-pressed', soundOn);
$('sound').onclick = () => {
  soundOn = !soundOn; localStorage.setItem('ttc-sound', soundOn ? 'on' : 'off');
  $('sound').setAttribute('aria-pressed', soundOn);
};

// ---------- zoom + pan (pinch, wheel, drag) and tap-to-fill ----------
const view = $('view'), sheet = $('sheet');
let zoom = 1, tx = 0, ty = 0;
function setZoom(z, ntx, nty) {
  zoom = Math.min(MAX_ZOOM, Math.max(1, z));
  if (zoom === 1) { ntx = 0; nty = 0; }
  // keep the page covering the sheet: no panning past its edges
  const W = sheet.clientWidth, H = sheet.clientHeight;
  tx = Math.min(0, Math.max(W - W * zoom, ntx));
  ty = Math.min(0, Math.max(H - H * zoom, nty));
  view.style.transform = `translate(${tx}px, ${ty}px) scale(${zoom})`;
  $('fit').hidden = zoom === 1;
}
$('fit').onclick = () => setZoom(1, 0, 0);

const local = (e) => { const r = sheet.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
function zoomAround(p, z) { const wx = (p.x - tx) / zoom, wy = (p.y - ty) / zoom; const nz = Math.min(MAX_ZOOM, Math.max(1, z)); setZoom(nz, p.x - wx * nz, p.y - wy * nz); }

sheet.addEventListener('wheel', (e) => { e.preventDefault(); zoomAround(local(e), zoom * Math.exp(-e.deltaY * 0.0015)); }, { passive: false });

const pointers = new Map();
let gesture = null; // {type:'tap'|'pan'|'pinch', ...}
sheet.addEventListener('pointerdown', (e) => {
  if (e.target.closest('#fit')) return;
  sheet.setPointerCapture(e.pointerId);
  pointers.set(e.pointerId, local(e));
  if (pointers.size === 1) gesture = { type: 'tap', start: local(e), tx, ty };
  else if (pointers.size === 2) {
    const [a, b] = [...pointers.values()];
    gesture = { type: 'pinch', d: Math.hypot(a.x - b.x, a.y - b.y), mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, zoom, tx, ty };
  }
});
sheet.addEventListener('pointermove', (e) => {
  if (!pointers.has(e.pointerId) || !gesture) return;
  const p = local(e); pointers.set(e.pointerId, p);
  if (gesture.type === 'pinch' && pointers.size === 2) {
    const [a, b] = [...pointers.values()];
    const d = Math.hypot(a.x - b.x, a.y - b.y), mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    const nz = Math.min(MAX_ZOOM, Math.max(1, gesture.zoom * d / gesture.d));
    const wx = (gesture.mid.x - gesture.tx) / gesture.zoom, wy = (gesture.mid.y - gesture.ty) / gesture.zoom;
    setZoom(nz, mid.x - wx * nz, mid.y - wy * nz);
  } else if (gesture.type !== 'pinch') {
    const dx = p.x - gesture.start.x, dy = p.y - gesture.start.y;
    if (gesture.type === 'tap' && Math.hypot(dx, dy) > 10) gesture.type = 'pan';
    if (gesture.type === 'pan') setZoom(zoom, gesture.tx + dx, gesture.ty + dy);
  }
});
function endPointer(e) {
  if (!pointers.delete(e.pointerId)) return;
  if (gesture?.type === 'tap' && pointers.size === 0 && e.type === 'pointerup') {
    const r = canvas.getBoundingClientRect();
    const x = Math.floor((e.clientX - r.left) * canvas.width / r.width);
    const y = Math.floor((e.clientY - r.top) * canvas.height / r.height);
    fillAt(x, y);
  }
  if (pointers.size === 0) gesture = null;
  else if (gesture?.type === 'pinch') gesture = { type: 'pan-after-pinch' }; // lifting one finger never fills
}
sheet.addEventListener('pointerup', endPointer);
sheet.addEventListener('pointercancel', endPointer);

// ---------- start: ?book=<pdf url> or ?page=<image url>, plus &title= and &by=, lets you send an author a link with their own pages ----------
const q = new URLSearchParams(location.search);
const title = q.get('title') || 'My coloring book', by = q.get('by');
if (q.get('book')) open(openPdf({ url: q.get('book') }, `url:${q.get('book')}`, title, by));
else if (q.get('page')) open(openBook({ key: `url:${q.get('page')}`, title, by, pages: [() => loadImage(q.get('page'))] }));
else open(openBook({ key: 'garden', title: 'Little Garden Friends', pages: ['sample.svg', 'sample2.svg'].map(u => () => loadImage(u)) }));
