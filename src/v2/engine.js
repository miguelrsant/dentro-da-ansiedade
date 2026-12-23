import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import * as SkeletonUtils from 'three/examples/jsm/utils/SkeletonUtils.js';
import { EffectComposer, RenderPass, EffectPass, DepthOfFieldEffect, EffectAttribute, FXAAEffect, BloomEffect, VignetteEffect, MaskFunction } from 'postprocessing';
import { N8AOPostPass } from 'n8ao';
import { createSharedUniforms, createPersonMaterial, personVertexPars } from '../three/personMaterial.js';
import { createBackdrop } from '../three/backdrop.js';
import { GrainEffect } from '../three/GrainEffect.js';
import { stageUniformsGLSL, stageFunctionsGLSL } from '../three/stage.glsl.js';
import { lightUniformsGLSL, lightFunctionsGLSL, lightDefines } from '../three/light.glsl.js';
import { setFace } from './face.js';
import { seated } from './posing.js';
export { seated };

// The storyboard renderer, for the site: the same unlit people, props and post effects as the approved
// storyboard frames, one scene at a time. Poses come baked (public/v2/poses.json), so the site needs no
// motion-capture files or IK: every person() call takes the next baked pose of the scene being built.

THREE.ColorManagement.enabled = false;

const BASE = import.meta.env.BASE_URL;
export const PEOPLE = ['claudia', 'carla', 'eric', 'sophia', 'nathan', 'manuel'];
// posed scans without a skeleton: Dennis in a suit, Mei with a binder, Fabienne holding Percy
export const STATUES = ['dennis', 'mei', 'fabienne'];
export const HERO = 'nathan';

export const shared = createSharedUniforms();
shared.uPropDark = { value: new THREE.Color('#5b62c8') };
shared.uPropBright = { value: new THREE.Color('#c9cdf6') };

export const world = new THREE.Scene();
export const camera = new THREE.PerspectiveCamera(30, 16 / 9, 0.1, 200);
world.add(createBackdrop(shared));
// a real floor at y = 0 with the stage gradient: it takes the people's shadows, and gives the AO pass a surface to darken
const floor = new THREE.Mesh(new THREE.PlaneGeometry(400, 400).rotateX(-Math.PI / 2), new THREE.ShaderMaterial({
  uniforms: shared,
  defines: lightDefines,
  vertexShader: 'varying vec3 vWorld; void main(){ vec4 wp = modelMatrix * vec4(position, 1.0); vWorld = wp.xyz; gl_Position = projectionMatrix * viewMatrix * wp; }',
  fragmentShader: `${stageUniformsGLSL}
    ${lightUniformsGLSL}
    uniform vec3 uColorDark;
    varying vec3 vWorld;
    ${stageFunctionsGLSL}
    ${lightFunctionsGLSL}
    void main(){
      vec3 rd = normalize(vWorld - cameraPosition);
      vec3 c = envColor(cameraPosition, rd);
      float s = 1.0 - keyShadow(vWorld, vec3(0.0, 1.0, 0.0));
      gl_FragColor = vec4(mix(c, c * mix(vec3(1.0), uColorDark, 0.55) * 0.78, s * 0.8), 1.0);
    }`,
}));
floor.renderOrder = -9;
world.add(floor);

// ---------- renderer and post effects ----------

// The library adds the blurred background on top of the sharp picture, which drew a bright outline round whoever is in
// focus and a line across the floor. Here the background's colour is averaged over the background only and then mixed in.
function cleanEdges(effect) {
  effect.maskFunction = MaskFunction.MULTIPLY_RGB_SET_ALPHA;
  effect.setFragmentShader(/* glsl */ `
    uniform mediump sampler2D nearColorBuffer;
    uniform mediump sampler2D farColorBuffer;
    uniform lowp sampler2D nearCoCBuffer;
    uniform lowp sampler2D farCoCBuffer;
    uniform float scale;
    void mainImage(const in vec4 inputColor, const in vec2 uv, const in float depth, out vec4 outputColor) {
      vec2 h = texelSize * 0.5;
      float far = texture2D(farCoCBuffer, uv + h).g + texture2D(farCoCBuffer, uv - h).g
        + texture2D(farCoCBuffer, uv + vec2(h.x, -h.y)).g + texture2D(farCoCBuffer, uv + vec2(-h.x, h.y)).g;
      vec4 back = texture2D(farColorBuffer, uv);
      vec3 c = mix(inputColor.rgb, back.rgb / max(back.a, 0.01), min(far * 0.25 * scale, 1.0) * smoothstep(0.01, 0.05, back.a));
      outputColor = vec4(mix(c, texture2D(nearColorBuffer, uv).rgb, min(texture2D(nearCoCBuffer, uv).r * scale, 1.0)), inputColor.a);
    }`);
}

let renderer, composer, ao, dof, baseRatio = 1, bokehMul = 1, phone = false;
export function createRenderer(canvas, { mobile = false } = {}) {
  phone = mobile;
  renderer = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: false, stencil: false, powerPreference: 'high-performance' });
  baseRatio = Math.min(devicePixelRatio, mobile ? 1.25 : 1.5);
  bokehMul = mobile ? 0.6 : 1; // the half-resolution blur on phones shows halos at full strength
  renderer.setPixelRatio(baseRatio);
  renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
  renderer.toneMapping = THREE.NoToneMapping;
  composer = new EffectComposer(renderer, { frameBufferType: THREE.HalfFloatType, multisampling: mobile ? 0 : 4 });
  composer.addPass(new RenderPass(world, camera));
  ao = new N8AOPostPass(world, camera, 2, 2);
  ao.configuration.aoRadius = 0.6;
  ao.configuration.distanceFalloff = 0.6;
  ao.configuration.intensity = 2.0;
  ao.configuration.color = new THREE.Color('#2a2f80');
  ao.configuration.halfRes = mobile;
  ao.setQualityMode(mobile ? 'Low' : 'Medium');
  ao.autoDetectTransparency = false; // nothing here is: do not look through the whole scene for it in every frame
  composer.addPass(ao);
  dof = new DepthOfFieldEffect(camera, { worldFocusDistance: 4, worldFocusRange: 1.2, bokehScale: 4, resolutionScale: mobile ? 0.5 : 0.75 });
  cleanEdges(dof);
  const bloom = new BloomEffect({ intensity: 0.6, luminanceThreshold: 0.93, luminanceSmoothing: 0.12, mipmapBlur: true, radius: 0.75 });
  const vignette = new VignetteEffect({ offset: 0.32, darkness: 0.3 });
  const grain = new GrainEffect({ opacity: 0.06 });
  // one pass after the AO, drawn straight to the screen: a second pass that reads depth would draw into the
  // buffer that holds the depth texture when there is no multisampling (phones), and WebGL drops that draw
  const effects = [dof, bloom, vignette, grain];
  if (mobile) { // no multisampling there: smooth the outlines instead, before the blur (the pass sorts by this attribute)
    const outlines = new FXAAEffect();
    outlines.setAttributes(EffectAttribute.CONVOLUTION);
    effects.unshift(outlines);
  }
  composer.addPass(new EffectPass(camera, ...effects));
  createShadow(mobile);
  world.matrixWorldAutoUpdate = false; // once a frame, in renderFrame, and not again for each pass
  return renderer;
}
export function setSize(w, h) {
  renderer.setSize(w, h, false);
  composer.setSize(w, h);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}
let frame = 0, shaded = null;
export function renderFrame(dt) {
  frame++;
  if (shown?.folk) thin(shown.folk);
  world.updateMatrixWorld();
  // a breath hardly moves a shadow: draw it anew for every second frame where people walk, every fourth where they do not
  if (shown && (shown !== shaded || frame % (shown.people.some(p => p.walks) ? 2 : 4) === 0)) { drawShadow(shown); shaded = shown; }
  composer.render(dt);
}
// a fraction of the starting pixel ratio, for slow machines
export function setPixelScale(f) {
  renderer.setPixelRatio(baseRatio * f);
  const s = renderer.getSize(new THREE.Vector2());
  setSize(s.x, s.y);
}
export function setFocus(distance, range, bokeh) {
  dof.cocMaterial.worldFocusDistance = distance;
  dof.cocMaterial.worldFocusRange = range;
  dof.bokehScale = bokeh * bokehMul;
}

// ---------- the key light's shadow ----------

// One orthographic depth map, seen from the key light, over the part of the set where the story happens. Everything on
// layer 1 casts (people and furniture; the cut-away walls and ceilings would only put the whole room in the shade).
const shadowCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.5, 40);
shadowCam.layers.set(1);
const depthMat = new THREE.ShaderMaterial({
  side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1.5, polygonOffsetUnits: 2,
  uniforms: { uStride: { value: new THREE.Vector4(0, 0, 0, 0) }, uWorn: { value: 1 } },
  vertexShader: personVertexPars + 'void main(){\n#include <skinbase_vertex>\nvec3 transformed = clothPlace();\n#include <skinning_vertex>\ngl_Position = projectionMatrix * modelViewMatrix * vec4(transformed, 1.0); }',
  fragmentShader: 'void main(){ gl_FragColor = vec4(1.0); }',
});
let shadowRT = null;
function createShadow(mobile) {
  const n = mobile ? 1024 : 2048;
  lightDefines.SHADOW_TAPS = mobile ? 7 : 9;
  lightDefines.SHEET_BIAS = mobile ? '0.25' : '-0.35'; // a weave read too sharply on a phone turns into dots
  const depth = new THREE.DepthTexture(n, n, THREE.UnsignedIntType);
  depth.compareFunction = THREE.LessEqualCompare;
  depth.minFilter = depth.magFilter = THREE.LinearFilter;
  shadowRT = new THREE.WebGLRenderTarget(n, n, { format: THREE.RedFormat, depthTexture: depth, generateMipmaps: false });
  shared.uShadowMap.value = depth;
  shared.uShadow.value.x = 1 / n;
}
const toUv = new THREE.Matrix4().set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1);
function drawShadow(r) {
  const { at, size } = r.light;
  shadowCam.position.copy(at).addScaledVector(shared.uKeyDir.value, 14);
  shadowCam.lookAt(at);
  shadowCam.left = shadowCam.bottom = -size; shadowCam.right = shadowCam.top = size;
  shadowCam.updateProjectionMatrix(); shadowCam.updateMatrixWorld();
  shared.uShadowMatrix.value.copy(toUv).multiply(shadowCam.projectionMatrix).multiply(shadowCam.matrixWorldInverse);
  // the same softness in metres whatever the size of the map's area
  shared.uShadow.value.y = Math.min(16, 0.035 / (2 * size * shared.uShadow.value.x));
  world.overrideMaterial = depthMat;
  renderer.setRenderTarget(shadowRT);
  renderer.clear();
  renderer.render(world, shadowCam);
  renderer.setRenderTarget(null);
  world.overrideMaterial = null;
}

// ---------- assets ----------

const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
export const models = {};
export const mats = {};
const pixel = (...c) => { const t = new THREE.DataTexture(new Uint8Array(c), 1, 1); t.needsUpdate = true; return t; };
const plainSheet = pixel(128, 128, 150, 158), plainMask = pixel(0, 0, 0, 255); // flat, mid-tone cloth, until a person's own arrive
let progressCb = () => {};
export const onProgress = cb => { progressCb = cb; };

// Each person comes with two pictures (scripts/people): a grey sheet holding four planes side by side (normal x and y,
// value, cavity), so every plane keeps its full sharpness through WebP, and a small colour mask (skin, hair, blush).
// They are laid into GPU textures here once and the big decoded picture is let go.
const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), null);
quad.frustumCulled = false;
const quadCam = new THREE.Camera();
const layMat = planes => new THREE.ShaderMaterial({
  uniforms: { t: { value: null } }, depthTest: false, depthWrite: false,
  vertexShader: 'varying vec2 v; void main(){ v = vec2(uv.x, 1.0 - uv.y); gl_Position = vec4(position.xy, 0.0, 1.0); }',
  fragmentShader: planes
    ? 'uniform sampler2D t; varying vec2 v; void main(){ vec2 h = v * 0.5; gl_FragColor = vec4(texture2D(t, h).r, texture2D(t, h + vec2(0.5, 0.0)).r, texture2D(t, h + vec2(0.0, 0.5)).r, texture2D(t, h + 0.5).r); }'
    : 'uniform sampler2D t; varying vec2 v; void main(){ gl_FragColor = vec4(texture2D(t, v).rgb, 1.0); }',
});
const layers = { planes: layMat(true), mask: layMat(false) };
async function picture(url) {
  const blob = await (await fetch(url)).blob();
  let img;
  try { img = await createImageBitmap(blob, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' }); } catch {
    img = new Image(); img.src = URL.createObjectURL(blob); await img.decode();
  }
  return img;
}
async function lay(url, kind) {
  const img = await picture(url), planes = kind === 'planes', n = planes ? img.width / 2 : img.width;
  const src = new THREE.Texture(img);
  src.flipY = false; src.generateMipmaps = false; src.minFilter = src.magFilter = THREE.NearestFilter;
  if (planes) src.format = THREE.RedFormat;
  src.needsUpdate = true;
  const rt = new THREE.WebGLRenderTarget(n, n, { depthBuffer: false, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, anisotropy: phone ? 4 : 8 });
  layers[kind].uniforms.t.value = src;
  quad.material = layers[kind];
  const was = renderer.getRenderTarget();
  renderer.setRenderTarget(rt);
  renderer.render(quad, quadCam);
  renderer.setRenderTarget(was);
  layers[kind].uniforms.t.value = null;
  src.dispose(); img.close?.();
  return rt.texture;
}

// Where everyone's hair falls from: an axis out of the middle of the head, through the crown or through the knot it is tied in.
const CROWN = { carla: [0, 0.25, -1], claudia: [0, 0.1, -1], mei: [0, 0.5, -0.9], sophia: [0, 1, 0.05] };
function crown(n) {
  let g = null;
  models[n].scene.traverse(o => { if (o.isMesh && (!g || o.geometry.attributes.position.count > g.attributes.position.count)) g = o.geometry; });
  const p = g.attributes.position;
  g.computeBoundingBox();
  const top = g.boundingBox.max.y, m = (top - g.boundingBox.min.y) / 1.76, head = new THREE.Box3(), v = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) if (p.getY(i) > top - 0.2 * m) head.expandByPoint(v.fromBufferAttribute(p, i));
  const c = head.getCenter(new THREE.Vector3()); c.y = top - 0.12 * m;
  const z = new THREE.Vector3(...(CROWN[n] || [0, 0.92, -0.38])).normalize(), x = new THREE.Vector3(1, 0, 0), y = new THREE.Vector3().crossVectors(z, x);
  // the seam of the angle lies under the chin side, where there is no hair to see; one unit is ten centimetres
  return { uCrown: { value: c }, uCrownDir: { value: new THREE.Matrix3().set(x.x, x.y, x.z, y.x, y.y, y.z, z.x, z.y, z.z).multiplyScalar(10 / m) } };
}

// For each body a second, short index over the same points (scripts/far.mjs): the triangles that are enough from afar.
const short = new Map();
async function loadFar() {
  const r = await fetch(`${BASE}v2/far.bin`).catch(() => null);
  if (!r?.ok || (r.headers.get('content-type') || '').includes('text/html')) return;
  const raw = new Uint8Array(await r.arrayBuffer()), len = new DataView(raw.buffer).getUint32(0, true);
  let at = 4 + len;
  await MeshoptDecoder.ready;
  for (const [name, list] of Object.entries(JSON.parse(new TextDecoder().decode(raw.subarray(4, at))))) for (const [points, count, bytes] of list) {
    const index = new Uint32Array(count);
    MeshoptDecoder.decodeIndexBuffer(new Uint8Array(index.buffer), count, 4, raw.subarray(at, at += bytes));
    short.set(`${name}/${points}`, new THREE.BufferAttribute(points < 65536 ? Uint16Array.from(index) : index, 1));
  }
}

// The nine people: the bodies first, then the hero's pictures; the others' follow in the background.
// Phones get the pictures at half the size (people/m).
export async function loadPeople() {
  const names = [...PEOPLE, ...STATUES], from = `${BASE}people/${phone ? 'm/' : ''}`;
  let done = 0;
  await Promise.all(names.map(async n => {
    models[n] = await loader.loadAsync(`${BASE}models/${n}.glb`);
    mats[n] = createPersonMaterial(shared, { uSheet: { value: plainSheet }, uMask: { value: plainMask }, ...crown(n) });
    progressCb(++done / names.length);
  }));
  const dress = async n => {
    const u = mats[n].uniforms;
    [u.uSheet.value, u.uMask.value] = await Promise.all([lay(`${from}${n}.webp`, 'planes'), lay(`${from}${n}-mask.webp`, 'mask')]);
  };
  await Promise.all([dress(HERO), loadFar().catch(e => console.warn(e))]);
  rest = Promise.all(names.filter(n => n !== HERO).map(dress)).catch(e => console.warn(e));
}
let rest = null;
export const loadRest = () => rest; // resolves when everyone is dressed (tests)

let baked = null;
export const bakedPose = (id, i) => baked?.[id]?.[i];
export async function loadPoses() {
  baked = await (await fetch(`${BASE}v2/poses.json`)).json();
}

// ---------- building a scene ----------

// The scene being built: its own group, palette, glows, camera and hero. scenes.js adds to `scene`.
export let scene = null;
let rec = null, k = 0;
export function startBuild(id) {
  scene = new THREE.Group();
  rec = { id, group: scene, palette: null, glows: [], cam: null, light: null, hero: null, people: [], statues: [] };
  k = 0;
  return rec;
}
export const currentBuild = () => rec;

// Everyone in the same body shares its material: how each one's clothes swing and stir is set just before they are drawn.
const STILL = new THREE.Vector4(0, 0, 0, 0); // (a bare Vector4 has w = 1)
function stir(_, __, ___, geometry, material) {
  const p = this.userData.person, u = material.uniforms;
  u.uStride.value = geometry.attributes.aSwing0 ? p.swing : STILL;
  u.uWorn.value = p.worn;
  if (u.uAir) u.uAir.value = p.air;
  material.uniformsNeedUpdate = true;
}

// The bones go to the GPU once a frame, not once for each pass that draws them.
function once() {
  if (this.drawn === frame && frame) return;
  this.drawn = frame;
  THREE.Skeleton.prototype.update.call(this);
}

// A person in the baked pose of the k-th person() call of this scene.
export function person(name, { pos = [0, 0, 0], heading = 0, walkAt = null } = {}) {
  const root = new THREE.Group();
  const model = SkeletonUtils.clone(models[name].scene);
  root.add(model);
  const bones = {}, p = { root, model, bones, name, walkAt, pos: [...pos], heading, swing: new THREE.Vector4(0, 0, 0, 0), air: new THREE.Vector4(0, 0, 0, 0), worn: 1 };
  model.traverse(o => {
    if (o.isSkinnedMesh) { o.material = mats[name]; o.frustumCulled = false; o.userData = { person: p }; o.onBeforeRender = stir; o.skeleton.update = once; }
    if (o.isBone) {
      bones[o.name] = o;
      // eighty bones a person: the renderer need not look for meshes among them, nor anyone keep their Euler angles
      if (!o.parent.isBone) o.visible = false;
      o.quaternion._onChange(() => {});
    }
  });
  const b = baked?.[rec.id]?.[k++];
  if (b && b.name === name) {
    for (const [bn, q] of Object.entries(b.q)) bones[bn]?.quaternion.set(q[0], q[1], q[2], q[3]);
    bones.hip.position.set(b.hip[0], b.hip[1], b.hip[2]);
  } else console.warn('no baked pose for', rec.id, k - 1, name);
  root.position.set(...pos);
  root.rotation.y = heading;
  root.updateMatrixWorld(true);
  scene.add(root);
  // what motion.js needs to move them: which call of the scene this was, and where it stood
  Object.assign(p, { k: k - 1, face: b?.face || {} });
  setFace(models, p, p.face);
  rec.people.push(p);
  if (name === HERO && !rec.hero) rec.hero = p;
  return p;
}

// A posed scan (no skeleton), feet at its origin.
export function statue(name, { pos = [0, 0, 0], heading = 0 } = {}) {
  const root = models[name].scene.clone();
  root.traverse(o => { if (o.isMesh) o.material = mats[name]; });
  root.position.set(...pos);
  root.rotation.y = heading;
  scene.add(root);
  const s = { root, name, pos: [...pos], heading };
  rec.statues.push(s);
  return s;
}

// Once a scene stands: the room each person takes up, so that whoever is out of the frame is not drawn, and the light
// version of each body for when it is far away.
const SMALL = 330; // pixels a standing person is tall on the screen
const lightOnes = new WeakMap();
export function settle(r) {
  r.folk = [];
  const box = new THREE.Box3(), v = new THREE.Vector3(), inv = new THREE.Matrix4();
  for (const p of [...r.people, ...r.statues]) {
    if (p.bones) {
      p.root.updateMatrixWorld(true);
      box.makeEmpty();
      for (const b of Object.values(p.bones)) box.expandByPoint(v.setFromMatrixPosition(b.matrixWorld));
    }
    (p.model || p.root).traverse(o => {
      if (!o.isMesh) return;
      if (p.bones) {
        o.boundingSphere = box.getBoundingSphere(new THREE.Sphere());
        o.boundingSphere.radius += 0.5; // flesh, hair and clothes, and what the gestures reach
        o.boundingSphere.applyMatrix4(inv.copy(o.matrixWorld).invert());
        o.frustumCulled = true;
      }
      const near = o.geometry, index = short.get(`${p.name}/${near.attributes.position.count}`);
      if (!index) return;
      let far = lightOnes.get(near);
      if (!far) {
        far = new THREE.BufferGeometry();
        for (const [name, a] of Object.entries(near.attributes)) far.setAttribute(name, a);
        far.setIndex(index);
        lightOnes.set(near, far);
      }
      r.folk.push({ root: p.root, mesh: o, near, far });
    });
  }
}
function thin(folk) {
  const tall = renderer.domElement.height * 1.7 / (2 * Math.tan(camera.fov * Math.PI / 360));
  for (const f of folk) {
    const small = tall / f.root.position.distanceTo(camera.position) < SMALL * (f.mesh.geometry === f.far ? 1.08 : 1);
    f.mesh.geometry = small ? f.far : f.near;
  }
}

// World position of a bone (or a point offset from it, in the person's own frame).
export function boneAt(p, bone, off = [0, 0, 0]) {
  p.root.updateMatrixWorld(true);
  const q = p.root.getWorldQuaternion(new THREE.Quaternion());
  return p.bones[bone].getWorldPosition(new THREE.Vector3()).add(new THREE.Vector3(...off).applyQuaternion(q));
}

export function setPalette(p) {
  for (const [key, v] of Object.entries(p)) if (shared[key]) {
    if (shared[key].value.isColor) shared[key].value.set(v); else shared[key].value = v;
  }
}

// Shows a built scene: its group in the world, its palette and the glows on its people.
let shown = null;
export function show(r) {
  if (shown === r) return;
  if (!r.lit) { // who casts a shadow, and where the light's map lies: round the hero unless the scene says otherwise
    r.group.traverse(o => { if (o.isMesh && !o.userData.noCast) o.layers.enable(1); });
    r.light ??= {};
    r.light.at ??= new THREE.Vector3(...(r.cam?.target ?? [0, 0, 0])).setY(0.6);
    r.light.size ??= 3.2;
    r.lit = true;
  }
  if (shown) world.remove(shown.group);
  world.add(r.group);
  setPalette(r.palette);
  for (const m of Object.values(mats)) m.uniforms.uGlowAmt.value = 0;
  for (const g of r.glows) {
    const u = mats[g.name].uniforms;
    u.uGlowPos.value.copy(g.at); u.uGlowAmt.value = g.amt; u.uGlowRadius.value = g.radius; u.uGlowColor.value.set(g.color);
  }
  shown = r;
}
