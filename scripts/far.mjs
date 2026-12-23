// People far from the camera are drawn with a fraction of their triangles. This picks which ones: a second index over the
// very same points of public/models/<name>.glb, so pose, clothes and pictures keep working. Run it after optimize.mjs.
// Usage: node scripts/far.mjs [share of the triangles] [largest error, as a share of the body's height]
// -> public/v2/far.bin: u32 length of a JSON line, the line { name: [[points, indices, bytes], ...] }, then the indices (meshopt)
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { MeshoptEncoder, MeshoptDecoder, MeshoptSimplifier } from 'meshoptimizer';
import fs from 'node:fs';

const share = +(process.argv[2] || 0.22), worst = +(process.argv[3] || 0.006);
await Promise.all([MeshoptEncoder.ready, MeshoptDecoder.ready, MeshoptSimplifier.ready]);
MeshoptSimplifier.useExperimentalFeatures = true;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.encoder': MeshoptEncoder, 'meshopt.decoder': MeshoptDecoder });
const head = {}, parts = [];
for (const f of fs.readdirSync('public/models').filter(f => f.endsWith('.glb'))) {
  const doc = await io.read('public/models/' + f), name = f.slice(0, -4);
  head[name] = [];
  for (const mesh of doc.getRoot().listMeshes()) for (const prim of mesh.listPrimitives()) {
    const P = prim.getAttribute('POSITION'), N = prim.getAttribute('NORMAL'), T = prim.getAttribute('TEXCOORD_0'), n = P.getCount(), idx = Uint32Array.from(prim.getIndices().getArray());
    const pos = new Float32Array(n * 3), att = new Float32Array(n * 5), a = [];
    for (let i = 0; i < n; i++) { P.getElement(i, a); pos.set(a.slice(0, 3), i * 3); N.getElement(i, a); att.set(a.slice(0, 3), i * 5); if (T) { T.getElement(i, a); att[i * 5 + 3] = a[0]; att[i * 5 + 4] = a[1]; } }
    const [far, error] = MeshoptSimplifier.simplifyWithAttributes(idx, pos, 3, att, 5, [0.25, 0.25, 0.25, 0.6, 0.6], null, Math.floor(idx.length * share / 3) * 3, worst);
    const bytes = MeshoptEncoder.encodeIndexBuffer(new Uint8Array(far.buffer, far.byteOffset, far.byteLength), far.length, 4);
    head[name].push([n, far.length, bytes.length]); parts.push(Buffer.from(bytes));
    console.log(name, `${idx.length / 3} -> ${far.length / 3} triangles, ${n} -> ${new Set(far).size} points, error ${(error * 100).toFixed(2)}%, ${(bytes.length / 1024).toFixed(1)} KB`);
  }
}
const line = Buffer.from(JSON.stringify(head)), len = Buffer.alloc(4); len.writeUInt32LE(line.length);
fs.writeFileSync('public/v2/far.bin', Buffer.concat([len, line, ...parts]));
console.log('far.bin', (fs.statSync('public/v2/far.bin').size / 1024).toFixed(0) + ' KB');
