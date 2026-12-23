import * as THREE from 'three';

// The faces of the rigged scans: upper lids that close, the corners of the mouth, the brows and the jaw. Everything is
// kept in the head's own frame, measured once per person on the scan as it came (looking along +z, their left +x).

const D2R = Math.PI / 180;
// how far each person's upper lid turns to meet the lower one, in degrees
const SHUT = { nathan: 31, eric: 31, manuel: 31, claudia: 31, carla: 31, sophia: 31 };
const RIG = {};
function rigOf(models, name) {
  if (RIG[name]) return RIG[name];
  const scene = models[name].scene, R = {};
  scene.updateMatrixWorld(true);
  const q = new THREE.Quaternion(), s = new THREE.Vector3();
  for (const n of ['eyelid_l', 'eyelid_r', 'eyebrow_l', 'eyebrow_r', 'mouth_l', 'mouth_r', 'jaw']) {
    const b = scene.getObjectByName(n);
    if (!b) continue;
    b.parent.getWorldQuaternion(q).invert(); b.parent.getWorldScale(s);
    const dir = (x, y, z) => new THREE.Vector3(x, y, z).applyQuaternion(q);
    R[n] = { q: b.quaternion.clone(), p: b.position.clone(), left: dir(1, 0, 0), up: dir(0, 1, 0), mm: 0.001 / s.y };
  }
  return (RIG[name] = R);
}

const turn = new THREE.Quaternion();
// mouth: the corners up (+) or down (−), in millimetres; brows the same; lids: 0 open .. 1 shut; jaw: degrees open.
// `lidsOnly` leaves the rest as it is (a blink).
export function setFace(models, p, { mouth = 0, brows = 0, lids = 0, jaw = 0 } = {}, lidsOnly = false) {
  const R = rigOf(models, p.name);
  for (const s of ['l', 'r']) {
    const lid = R[`eyelid_${s}`], b = p.bones[`eyelid_${s}`];
    if (lid && b) b.quaternion.copy(lid.q).premultiply(turn.setFromAxisAngle(lid.left, lids * SHUT[p.name] * D2R));
    if (lidsOnly) continue;
    for (const [n, v] of [['mouth', mouth], ['eyebrow', brows]]) {
      const r = R[`${n}_${s}`], o = p.bones[`${n}_${s}`];
      if (r && o) o.position.copy(r.p).addScaledVector(r.up, v * r.mm);
    }
  }
  if (!lidsOnly && R.jaw && p.bones.jaw) p.bones.jaw.quaternion.copy(R.jaw.q).premultiply(turn.setFromAxisAngle(R.jaw.left, jaw * D2R));
}
