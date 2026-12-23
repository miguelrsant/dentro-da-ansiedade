import * as THREE from 'three';
import * as E from './engine.js';
import { setFace } from './face.js';
import { SCENES } from './story.js';

// What nobody notices until it is missing: people breathe, blink, look about and are never perfectly still, and their
// clothes stir with them. It runs on top of the poses and gestures of motion.js and, like them, is a pure function of
// the time since the scene came on. The hands stay exactly where they were (on the table, round a cup, on a rail): the
// elbows take up what the breath moves.

const D2R = Math.PI / 180, TAU = Math.PI * 2;
const smooth = x => { x = Math.min(1, Math.max(0, x)); return x * x * (3 - 2 * x); };
const seed = (k, n = 0) => { const x = Math.sin(k * 12.9898 + n * 78.233) * 43758.5453; return x - Math.floor(x); };

// 0 empty .. 1 full; in for two fifths of it, out for the rest
const breath = c => { c -= Math.floor(c); return c < 0.4 ? smooth(c / 0.4) : 1 - smooth((c - 0.4) / 0.6); };

// 0 open .. 1 shut: down in 70 ms, up again in 150. One blink in each stretch of `every` seconds, now and then two.
function blink(k, t, every) {
  const i = Math.floor(t / every), at = (0.12 + 0.76 * seed(k + i * 3.7, 11)) * every, f = t - i * every - at;
  const one = x => (x < 0 || x > 0.26 ? 0 : x < 0.07 ? smooth(x / 0.07) : x < 0.11 ? 1 : 1 - smooth((x - 0.11) / 0.15));
  return Math.max(one(f), seed(k + i, 12) < 0.18 ? one(f - 0.36) : 0);
}

// The eyes jump from one point to another and rest there. [yaw, pitch] in degrees.
const spot = (k, i, a) => (seed(k + i * 5.3, 21) < 0.4 ? [0, 0] : [(seed(k + i * 5.3, 22) - 0.5) * 2 * a, (seed(k + i * 5.3, 23) - 0.5) * a]);
function glance(k, t, every, a) {
  const i = Math.floor(t / every), at = seed(k + i * 2.9, 24) * 0.7 * every, w = smooth((t - i * every - at) / 0.05), p = spot(k, i - 1, a), q = spot(k, i, a);
  return [p[0] + (q[0] - p[0]) * w, p[1] + (q[1] - p[1]) * w];
}

const v = { h: new THREE.Vector3(), k: new THREE.Vector3(), a: new THREE.Vector3(), n: new THREE.Vector3(), u: new THREE.Vector3() };
const q = { p: new THREE.Quaternion(), r: new THREE.Quaternion(), w: new THREE.Quaternion() };
// turns a bone by a rotation given in the world
const turnWorld = (bone, r) => { bone.parent.getWorldQuaternion(q.p); bone.quaternion.premultiply(q.w.copy(q.p).invert().multiply(r).multiply(q.p)); };
// two bones (upper, lower) bend and swing so that the end reaches a point in the world; the end then turns as asked
function reach(up, lo, end, to, how) {
  const { h, k, a, n, u } = v;
  up.getWorldPosition(h); lo.getWorldPosition(k); end.getWorldPosition(a);
  const l1 = k.distanceTo(h), l2 = a.distanceTo(k);
  const inner = L => Math.acos(Math.min(1, Math.max(-1, (l1 * l1 + l2 * l2 - L * L) / (2 * l1 * l2))));
  const bend = inner(a.distanceTo(h)) - inner(Math.min(to.distanceTo(h), (l1 + l2) * 0.9995));
  n.subVectors(k, h).cross(u.subVectors(a, k));
  if (n.lengthSq() > 1e-8) {
    q.r.setFromAxisAngle(n.normalize(), bend);
    a.sub(k).applyQuaternion(q.r).add(k);
    turnWorld(lo, q.r);
  }
  q.r.setFromUnitVectors(u.subVectors(a, h).normalize(), n.subVectors(to, h).normalize());
  turnWorld(up, q.r);
  end.parent.getWorldQuaternion(q.p);
  end.quaternion.copy(q.p.invert().multiply(how));
}
function pinned(p, s, touch) {
  const [up, lo, end] = ['upperarm', 'lowerarm', 'hand'].map(n => { touch(p, `${n}_${s}`); return p.bones[`${n}_${s}`]; });
  const at = new THREE.Vector3(), how = new THREE.Quaternion();
  return { note: () => { end.getWorldPosition(at); end.getWorldQuaternion(how); }, hold: () => reach(up, lo, end, at, how) };
}

// How each place moves people and cloth: the air (metres the loose cloth lifts), and for the underground the sway of the train.
const PLACE = {
  s04: { air: 0.007, gust: true }, s05: { air: 0.003, train: true }, s09: { air: 0.003 }, s14: { air: 0.004 }, s15: { air: 0.008, gust: true }, s16: { air: 0.007, gust: true },
};
const NEAR = 9; // metres from the camera beyond which only the clothes stir

export function live(r, m, { turn, touch }) {
  const scene = SCENES.find(s => s.id === r.id), place = PLACE[r.id] || {}, cam = new THREE.Vector3(...r.cam.pos), parts = [], still = m.still || 0;
  for (const p of r.people) {
    if (!p.root.visible) continue;
    const k = p.k * 1.618 + 0.37, hero = p === r.hero, walks = !!p.walks;
    // the air in the clothes, in the model's own units
    let unit = 1;
    p.model.traverse(o => { if (o.isSkinnedMesh) unit = o.geometry.userData.metres ||= metres(o); });
    const amp = (place.air ?? 0.0022) / unit, w1 = TAU / (place.gust ? 1.7 : 3.1), w2 = TAU / (place.gust ? 2.6 : 4.7), a1 = seed(k, 1) * TAU, a2 = seed(k, 2) * TAU;
    parts.push(t => p.air.set(a1 - w1 * t, a2 - w2 * t, amp * (place.gust ? 0.65 + 0.35 * Math.sin(t * 0.9 + p.root.position.x * 0.7) : 1), 0));
    if (p.root.position.distanceTo(cam) > NEAR && !hero) continue;

    // blinks and glances; someone whose eyes are shut keeps them shut
    const lids = p.face.lids || 0, tense = hero ? smooth((scene.bpm - 74) / 60) : 0.15;
    if (lids < 0.8) {
      const every = 4.6 - 2.2 * tense + seed(k, 3), wide = p.face.lids > 0.25 ? 1.5 : 3.5;
      parts.push(t => setFace(E.models, p, { lids: lids + (1 - lids) * (Math.abs(t - still) < 0.3 ? 0 : blink(k, t, every)) }, true));
      const g = t => glance(k, t, 1.9 - 0.7 * tense, wide);
      for (const s of ['l', 'r']) if (p.bones[`eye_${s}`]) parts.push(turn(p, `eye_${s}`, [0, 1, 0], t => g(t)[0]), turn(p, `eye_${s}`, [1, 0, 0], t => g(t)[1]));
    }
    // the head is never quite still
    parts.push(
      turn(p, 'head', [0, 1, 0], t => 0.8 * Math.sin(TAU * (t / 6.7 + seed(k, 4))) + 0.4 * Math.sin(TAU * (t / 3.9 + seed(k, 5)))),
      turn(p, 'head', [1, 0, 0], t => 0.5 * Math.sin(TAU * (t / 5.3 + seed(k, 6)))),
    );
    if (walks) continue;

    // the breath: the chest opens and the shoulders rise, more in the shoulders the more afraid he is. The breathing scene
    // moves his chest itself, with the count on the screen.
    const arms = ['l', 'r'].map(s => pinned(p, s, touch));
    parts.push(() => arms.forEach(a => a.note()));
    if (!scene.breath) {
      const every = hero ? 4.8 - 2.5 * tense : 4 + seed(k, 7), b = t => breath(t / every + seed(k, 8)), chest = 1.15 - 0.35 * tense, high = 0.9 + 1.1 * tense;
      parts.push(
        turn(p, 'spine_02', [1, 0, 0], t => -0.55 * chest * b(t)), turn(p, 'spine_03', [1, 0, 0], t => -1.15 * chest * b(t)),
        turn(p, 'shoulder_l', [0, 0, 1], t => high * b(t)), turn(p, 'shoulder_r', [0, 0, 1], t => -high * b(t)),
        turn(p, 'neck', [1, 0, 0], t => 0.95 * chest * b(t)), turn(p, 'head', [1, 0, 0], t => 0.6 * chest * b(t)),
      );
    }
    // a slow shift of the weight; in the underground everyone goes with the train
    const lag = seed(k, 9) * 0.25, train = t => 0.6 * Math.sin((TAU * (t - lag)) / 2.7) + 0.4 * Math.sin((TAU * (t - lag)) / 1.63 + 1);
    const side = t => 0.35 * Math.sin(TAU * (t / 7.9 + seed(k, 10))) + (place.train ? 1.0 * train(t) : 0);
    parts.push(turn(p, 'spine_01', [0, 0, 1], side), turn(p, 'neck', [0, 0, 1], t => -0.6 * side(t)));
    parts.push(() => arms.forEach(a => a.hold()));
  }
  return parts;
}
// metres to one unit of a person's (quantised) mesh
function metres(o) {
  const s = new THREE.Vector3(), b = o.skeleton.bones[0], m = new THREE.Matrix4().multiplyMatrices(b.matrixWorld, o.skeleton.boneInverses[0]);
  return s.setFromMatrixScale(m).x;
}
