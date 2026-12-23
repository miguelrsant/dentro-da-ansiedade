import * as THREE from 'three';

// The people's clothes. A solver (scripts/cloth) hung every garment on every pose of the story, and walked every body
// through a stride with its clothes on. What it found is kept point by point, as small differences from the models:
//
//   public/v2/cloth/<scene>.cloth       for each posed person: the way from the model to the cloth (bind space), which way
//                                       the cloth faces, the light that reaches it and how free it is to stir in the air
//   public/v2/cloth/walk-<name>.cloth   how the clothes swing with the stride: two harmonics of its phase
//
// Both are gzipped: a line of JSON, then planes of bytes, each byte the step from the point before. Here they become vertex
// attributes; src/three/personMaterial.js wears them. (A model on its own already wears the mean of its walk.)

const BASE = import.meta.env.BASE_URL;

async function read(file) {
  if (typeof DecompressionStream === 'undefined') return [];
  const r = await fetch(`${BASE}v2/cloth/${file}.cloth`);
  if (!r.ok || (r.headers.get('content-type') || '').includes('text/html')) return [];
  const raw = new Uint8Array(await new Response(r.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
  const len = new DataView(raw.buffer).getUint32(0, true), head = JSON.parse(new TextDecoder().decode(raw.subarray(4, 4 + len)));
  const own = head.people.map(p => ({ ...p, bytes: raw.subarray(4 + len + p.at) }));
  // a scene set in the same place as another: whoever has not moved is kept in the first one's file
  return head.also ? [...own, ...(await read(head.also)).filter(p => !own.some(o => o.k === p.k))] : own;
}
const once = (map, key, make) => { if (!map.has(key)) map.set(key, make().catch(e => { console.warn('cloth', key, e); return []; })); return map.get(key); };

// The bedclothes of a scene, simulated in Blender: a duvet of two layers full of air dropped over whoever lies there, and
// two pillows blown up under his head. Each is a grid of points, its top wrapped round the rim, in whole millimetres.
// public/v2/cloth/bed-<scene>.cloth -> [{ geometry, tone }], or null where it cannot be read.
export async function loadBed(id) {
  if (typeof DecompressionStream === 'undefined') return null;
  const r = await fetch(`${BASE}v2/cloth/bed-${id}.cloth`).catch(() => null);
  if (!r?.ok || (r.headers.get('content-type') || '').includes('text/html')) return null;
  const raw = new Uint8Array(await new Response(r.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
  const len = new DataView(raw.buffer).getUint32(0, true), { g } = JSON.parse(new TextDecoder().decode(raw.subarray(4, 4 + len)));
  let at = 4 + len;
  return g.map(({ w, h, o, t }) => {
    const n = w * h, pos = new Float32Array(n * 3), idx = [];
    for (let c = 0; c < 3; c++, at += 2 * n) for (let j = 0, first = 0; j < h; j++) for (let i = 0, a = 0; i < w; i++) {
      const k = j * w + i, u = raw[at + k] | (raw[at + n + k] << 8), d = (u >>> 1) ^ -(u & 1);
      a = i ? a + d : (first += d);
      pos[k * 3 + c] = (a + o[c]) / 1000;
    }
    for (let j = 0; j < h - 1; j++) for (let i = 0; i < w - 1; i++) { const a = j * w + i, b = a + 1, c = a + w, d = c + 1; idx.push(a, b, c, b, d, c); }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geometry.setIndex(idx); geometry.computeVertexNormals();
    return { geometry, tone: t };
  });
}

const poses = new Map(), strides = new Map();
export const loadDrape = id => once(poses, id, () => read(id));
const loadStride = name => once(strides, name, () => read(`walk-${name}`));

function posed({ n, unit, bytes }) {
  const drape = new Int16Array(n * 4), fold = new Int8Array(n * 4), f = unit * 4 * 32767;
  for (let c = 0; c < 3; c++) {
    const lo = c * 2 * n, hi = lo + n, nr = (6 + c) * n;
    for (let i = 0, a = 0, b = 0; i < n; i++) {
      const u = bytes[lo + i] | (bytes[hi + i] << 8);
      a += (u >>> 1) ^ -(u & 1);
      b = ((b + bytes[nr + i]) << 24) >> 24;
      drape[i * 4 + c] = a * f;
      fold[i * 4 + c] = b;
    }
  }
  for (let i = 0, a = 0, b = 0; i < n; i++) {
    a = (a + bytes[9 * n + i]) & 255; b = (b + bytes[10 * n + i]) & 255;
    drape[i * 4 + 3] = a * 128.498; fold[i * 4 + 3] = -(b >> 1);
  }
  return { aDrape: new THREE.BufferAttribute(drape, 4, true), aFold: new THREE.BufferAttribute(fold, 4, true) };
}
// 24 planes, in the order the shader reads them
function striding({ n, bytes }) {
  const out = {};
  for (let k = 0; k < 6; k++) {
    const v = new Int8Array(n * 4);
    for (let c = 0; c < 4; c++) for (let i = 0, a = 0, o = (k * 4 + c) * n; i < n; i++) { a = ((a + bytes[o + i]) << 24) >> 24; v[i * 4 + c] = a; }
    out[`aSwing${k}`] = new THREE.BufferAttribute(v, 4, true);
  }
  return out;
}
// a geometry that shares everything with another but adds attributes of its own
function wearing(geometry, extra) {
  const g = new THREE.BufferGeometry();
  g.setIndex(geometry.index);
  for (const [name, a] of Object.entries({ ...geometry.attributes, ...extra })) g.setAttribute(name, a);
  return g;
}
const dress = (p, n, make) => p.model.traverse(o => { if (o.isSkinnedMesh && o.geometry.attributes.position.count === n) o.geometry = make(o.geometry); });

const walking = new Map(); // one geometry for everyone who walks in the same body
export async function hang(r) {
  for (const d of await loadDrape(r.id)) {
    const p = r.people.find(q => q.k === d.k);
    if (p?.name === d.name) dress(p, d.n, g => wearing(g, posed(d)));
  }
  poses.delete(r.id);
  for (const p of r.people) if (p.walks) for (const d of await loadStride(p.name)) dress(p, d.n, g => {
    if (g.attributes.aDrape) return wearing(g, striding(d)); // somebody who walks up and stays: both, and nobody else's
    if (!walking.has(p.name)) walking.set(p.name, wearing(g, striding(d)));
    return walking.get(p.name);
  });
}
