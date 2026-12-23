import * as THREE from 'three';
import { stageUniformsGLSL, stageFunctionsGLSL } from './stage.glsl.js';
import { lightUniformsGLSL, lightFunctionsGLSL, lightDefines } from './light.glsl.js';

// The people. Their own scans drive the picture (skin, eyes, stubble, hair strands, weave and folds), but every
// surface is painted with the stage's colours: a blue ramp for clothes and hair, a pale pink-lavender one for skin,
// a pink light from behind on the edges. One key light with a soft shadow, no three.js lights.
//
// uSheet: r, g = tangent-space normal, b = value (how light the material is), a = cavity (0.62 flat, less in creases,
//         more on ridges). uMask: r = skin, g = hair, b = blush (0.35 = the person's own skin tone, more is pinker).
// Vertex colours: r = AO (30 cm), g = AO (110 cm), b = how loose the cloth hangs, a = 1 on the eyeballs.

// The clothes hang on the scan as they fell in each pose (src/v2/drape.js), swing with a walker's stride and stir a
// little in the air where they stand off the body.
export const personVertexPars = /* glsl */ `
#include <common>
#include <skinning_pars_vertex>
attribute vec4 aDrape;  // xyz = the way from the model to the cloth in this pose, w = the light that reaches it
attribute vec4 aFold;   // xyz = the cloth's normal (0 = the model's own), w = -how free it is to stir (1 = no pose of its own)
attribute vec4 aSwing0; // how a walker's clothes move over one stride: two harmonics, place (xyz) and normal
attribute vec4 aSwing1;
attribute vec4 aSwing2;
attribute vec4 aSwing3;
attribute vec4 aSwing4;
attribute vec4 aSwing5;
uniform vec4 uStride;   // cosine and sine of the stride's phase and of twice it (0 = not walking)
uniform float uWorn;    // how far the clothes have settled into this pose (below 1 only while somebody walks up to it)
vec3 clothPlace() {
  return position + aDrape.xyz * (0.25 * uWorn) + mat4x3(aSwing0.xyz, aSwing1.xyz, aSwing2.xyz, aSwing3.xyz) * uStride * 0.06;
}
`;

const vertexShader = /* glsl */ `
${personVertexPars}
uniform float uAoPow;
uniform float uAoMix;
uniform vec4 uAir; // the phases of two ripples running down loose cloth, and how far they lift it (model units)
uniform vec3 uCrown;    // where the hair grows from: the middle of the head,
uniform mat3 uCrownDir; // and round which axis it falls (the crown, or the knot it is tied in)
varying vec3 vHair;
varying vec3 vRound;
varying vec3 vAxis;
varying vec3 vViewPosition;
varying vec3 vWorldPosition;
varying vec3 vViewNormal;
varying float vAo;
varying float vEye;
varying vec2 vUv;
void main() {
  vUv = uv;
  #include <beginnormal_vertex>
  if (dot(aFold.xyz, aFold.xyz) > 0.1) objectNormal = mix(objectNormal, aFold.xyz, uWorn);
  objectNormal = normalize(objectNormal + mat4x3(vec3(aSwing0.w, aSwing1.w, aSwing2.w), vec3(aSwing3.w, aSwing4.xy), vec3(aSwing4.zw, aSwing5.x), aSwing5.yzw) * uStride);
  vec3 cloth = clothPlace();
  vHair = uCrownDir * (position - uCrown);
  float posed = aFold.w > 0.5 ? 0.0 : uWorn; // 0 = no pose of its own to hang in
  float stir = mix(color.b, -aFold.w, posed) * uAir.z;
  if (stir > 0.0) {
    const vec3 A = vec3(14.0, -34.0, 12.0), B = vec3(-17.0, -12.0, 15.0);
    vec2 ph = vec2(dot(cloth, A), dot(cloth, B)) + uAir.xy;
    vec3 slope = stir * (0.6 * cos(ph.x) * A + 0.4 * cos(ph.y) * B);
    cloth += objectNormal * stir * (0.6 * sin(ph.x) + 0.4 * sin(ph.y));
    objectNormal = normalize(objectNormal - slope + dot(slope, objectNormal) * objectNormal);
  }
  #include <skinbase_vertex>
  #include <skinnormal_vertex>
  #include <defaultnormal_vertex>
#ifdef USE_SKINNING
  mat3 carried = mat3(modelMatrix) * mat3(skinMatrix);
#else
  mat3 carried = mat3(modelMatrix);
#endif
  vRound = carried * (position - uCrown);
  vAxis = carried * vec3(uCrownDir[0].z, uCrownDir[1].z, uCrownDir[2].z);
  vec3 transformed = cloth;
  #include <skinning_vertex>
  vec4 worldPosition = modelMatrix * vec4(transformed, 1.0);
  vec4 mvPosition = viewMatrix * worldPosition;
  gl_Position = projectionMatrix * mvPosition;
  vViewPosition = -mvPosition.xyz;
  vWorldPosition = worldPosition.xyz;
  vViewNormal = normalize(transformedNormal);
  vAo = pow(clamp(mix(color.g, mix(color.r, aDrape.w, posed), uAoMix), 0.0, 1.0), uAoPow);
  vEye = color.a;
}
`;

const fragmentShader = /* glsl */ `
uniform vec3 uColorDark;
uniform vec3 uColorBright;
uniform vec3 uColorFresnel;
uniform vec3 uHairDark;
uniform vec3 uHairBright;
uniform float uWash; // how light the darkest cloth is: 0 = as the scan, 1 = all cloth alike
uniform vec3 uSkinDeep;
uniform vec3 uSkinMid;
uniform vec3 uSkinBright;
uniform float uFogNear;
uniform float uFogFar;
uniform vec3 uGlowColor;
uniform vec3 uGlowPos;
uniform float uGlowAmt;
uniform float uGlowRadius;
uniform float uRim;
uniform float uSatin;
uniform float uLight;
uniform float uDetailCloth;
uniform float uDetailSkin;
uniform float uDetailHair;
uniform float uStrands;
uniform float uScalp;
uniform sampler2D uSheet;
uniform sampler2D uMask;
${stageUniformsGLSL}
${lightUniformsGLSL}
varying vec3 vHair;
varying vec3 vRound;
varying vec3 vAxis;
varying vec3 vViewPosition;
varying vec3 vWorldPosition;
varying vec3 vViewNormal;
varying float vAo;
varying float vEye;
varying vec2 vUv;
${stageFunctionsGLSL}
${lightFunctionsGLSL}
// Interpolated normals on the crumpled hair scans can pass through zero; normalize() would give NaN
// there and the blur passes smear it into black specks.
vec3 safeNormalize(vec3 v) { return v * inversesqrt(max(dot(v, v), 1e-8)); }
// normal mapping without tangents, from screen-space derivatives (three's perturbNormal2Arb)
vec3 perturbNormal(vec3 surfPos, vec3 surfNorm, vec2 uv, vec3 mapN) {
  vec3 q0 = dFdx(surfPos), q1 = dFdy(surfPos);
  vec2 st0 = dFdx(uv), st1 = dFdy(uv);
  vec3 q1perp = cross(q1, surfNorm), q0perp = cross(surfNorm, q0);
  vec3 T = q1perp * st0.x + q0perp * st1.x;
  vec3 B = q1perp * st0.y + q0perp * st1.y;
  float det = max(dot(T, T), dot(B, B));
  float scale = det == 0.0 ? 0.0 : inversesqrt(det);
  // where the picture is stretched (the skin right under a cut hem) its relief means nothing: smooth skin instead
  scale *= smoothstep(0.06, 0.2, sqrt(det) / max(length(cross(q0, q1)), 1e-12));
  return safeNormalize(T * (mapN.x * scale) + B * (mapN.y * scale) + surfNorm * mapN.z);
}
// three stops: deep in the folds, the colour itself, the colour in the light
vec3 ramp3(vec3 a, vec3 b, vec3 c, float t, float m) {
  return t < m ? mix(a, b, smoothstep(0.0, m, t)) : mix(b, c, smoothstep(m, 1.0, t));
}
// The strands of the hair, finer than any picture: lines that run away from the crown, bent the way the scan's own locks
// bend. h: from the middle of the head; turn: how much of a turn one pixel covers (lines thinner than that fade out).
float hash21(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
float strands(vec3 h, float bend, float turn) {
  float a = atan(h.y, h.x) * 0.15915494 + bend, along = length(h) * 2.2, n = 230.0, s = 0.0, much = 0.4;
  for (int i = 0; i < 3; i++) {
    vec2 p = vec2(a * n, along + float(i) * 7.3), c = floor(p), f = p - c;
    f *= f * (3.0 - 2.0 * f);
    float x0 = mod(c.x, n), x1 = mod(c.x + 1.0, n);
    s += (mix(mix(hash21(vec2(x0, c.y)), hash21(vec2(x1, c.y)), f.x), mix(hash21(vec2(x0, c.y + 1.0)), hash21(vec2(x1, c.y + 1.0)), f.x), f.y) - 0.5) * much * (1.0 - smoothstep(0.25, 0.7, turn * n));
    n = floor(n * 2.3);
    much = 0.9;
  }
  return s;
}
void main() {
  float faceDirection = gl_FrontFacing ? 1.0 : -1.0;
  vec3 n0 = safeNormalize(vViewNormal) * faceDirection;
  vec4 sheet = texture2D(uSheet, vUv, SHEET_BIAS);
  vec3 mask = texture2D(uMask, vUv).rgb;
  float eye = step(0.5, vEye);
  // clothes end sharply; between hair and skin every pixel is as much of each as the photograph says
  float body = smoothstep(0.3, 0.7, mask.r + mask.g) * (1.0 - eye);
  float hair = body * mask.g / max(mask.r + mask.g, 1e-3), skin = body - hair;
  float cloth = 1.0 - max(body, eye);
  float value = sheet.b;
  vec2 nxy = sheet.rg * 2.0 - 1.0;
  float turn = max(length(dFdx(vHair.xy)), length(dFdy(vHair.xy))) / max(length(vHair.xy), 1e-3) * 0.15915494;
  // which way the lock leans, without its small bumps: read from a picture of about sixty points across, however near we are
  vec2 lock = textureLod(uSheet, vUv, log2(float(textureSize(uSheet, 0).x)) - 6.0).rb;
  // where hair thins out over skin the picture holds a mixture of both: take each one's own shade back out of it
  float valueH = clamp((value - skin * 0.7) / max(hair, 0.12), 0.05, 1.0), valueS = clamp((value - hair * 0.25) / max(skin, 0.12), 0.05, 1.0);
  if (hair > 0.02) valueH = max(0.03, valueH * (1.0 + uStrands * strands(vHair, (lock.x - 0.5) * 0.05 + lock.y * 0.03, turn)));
  vec3 mapN = vec3(nxy * (uDetailCloth * cloth + uDetailSkin * skin + uDetailHair * hair), sqrt(max(0.05, 1.0 - dot(nxy, nxy))));
  vec3 viewNormal = perturbNormal(-vViewPosition, n0, vUv, mapN);
  vec3 N = safeNormalize((vec4(viewNormal, 0.0) * viewMatrix).xyz);
  vec3 N0 = safeNormalize((vec4(n0, 0.0) * viewMatrix).xyz);
  vec3 V = normalize(cameraPosition - vWorldPosition);
  float crease = clamp(sheet.a / 0.62, 0.0, 1.0), ridge = clamp((sheet.a - 0.62) / 0.38, 0.0, 1.0);

  // the key from the upper left, wrapped round the forms, and a dim sky above
  float ndl = dot(N, uKeyDir);
  float shade = keyShadow(vWorldPosition, N0);
  float sky = 0.5 + 0.5 * N.y;
  float ao = vAo * (gl_FrontFacing ? 1.0 : 0.55); // the inside of a sleeve or a hem
  float edge = 1.0 - clamp(abs(dot(N, V)), 0.0, 1.0); // 0 facing the camera, 1 at the silhouette
  vec3 H = normalize(uKeyDir + V);
  float ndh = max(0.0, dot(N, H));
  // the pink light behind them, stronger on the side away from the key
  float back = clamp(dot(N, normalize(vec3(0.8, 0.2, -0.55))) * 0.5 + 0.5, 0.0, 1.0);
  float rim = pow(edge, 1.9) * (0.35 + 0.95 * back) * (0.35 + 0.65 * ao) * uRim;

  vec3 deep = uColorDark * vec3(0.46, 0.44, 0.66);

  // clothes: matt cloth, dark in the folds, a soft fuzz of light on the edges
  float wrapC = clamp((ndl + 0.30) / 1.30, 0.0, 1.0);
  float lightC = (0.24 + 0.24 * sky) * ao * mix(0.55, 1.0, crease) + (0.86 * wrapC * mix(0.12, 1.0, shade) * mix(0.6, 1.0, ao)) * mix(0.72, 1.0, crease);
  float tC = (0.16 + 0.98 * mix(value, 0.62, uWash)) * lightC * uLight * (1.0 + 0.16 * ridge);
  vec3 color = ramp3(deep, uColorDark, uColorBright, tC, 0.34);
  color = mix(color, vec3(1.0), smoothstep(0.9, 1.4, tC) * 0.55);
  color += uColorBright * pow(edge, 3.0) * 0.14 * (0.4 + value) * ao;
  color += mix(uColorBright, vec3(1.0), 0.4) * pow(ndh, 12.0) * uSatin * 0.12 * shade * ao * (0.5 + 0.5 * crease);

  // hair: strands from the scan, a band of light that follows them
  // (on the scalp the light goes by the round of the head: the scan's lumps would make it look like clay)
  float scalp = uScalp * (1.0 - smoothstep(1.15, 1.75, length(vHair)));
  vec3 NH = safeNormalize(mix(N, safeNormalize(vRound), scalp));
  float ndlH = dot(NH, uKeyDir), creaseH = mix(mix(0.6, 0.93, scalp), 1.0, crease);
  float wrapH = clamp((ndlH + 0.4) / 1.4, 0.0, 1.0);
  float tH = valueH * ((0.3 + 0.3 * (0.5 + 0.5 * NH.y)) * ao + 0.95 * wrapH * mix(0.2, 1.0, shade)) * creaseH * (1.0 + 0.35 * ridge * (1.0 - scalp)) * uLight;
  vec3 deepH = uHairDark * vec3(0.46, 0.44, 0.66);
  vec3 colorH = ramp3(deepH * 0.62, mix(deepH, uHairDark, 0.68), mix(uHairDark, uHairBright, 0.82), tH, 0.4);
  vec3 fall = mix(vec3(0.0, 1.0, 0.0), safeNormalize(vAxis), scalp), T = safeNormalize(fall - NH * dot(NH, fall));
  float dth = dot(T, H) + (valueH - 0.35) * 0.35;
  colorH += mix(uHairBright, vec3(1.0), 0.35) * pow(max(0.0, 1.0 - dth * dth), 42.0) * 0.4 * (0.3 + 1.2 * valueH) * shade * ao * creaseH;
  color = mix(color, colorH, hair / max(1.0 - skin, 1e-3));

  // skin: light goes a little way in and comes out pink where the shadow starts
  float wrapS = clamp((ndl + 0.5) / 1.5, 0.0, 1.0);
  float shS = mix(0.22, 1.0, shade);
  float lightS = (0.26 + 0.22 * sky) * ao * mix(0.6, 1.0, crease) + 0.78 * wrapS * shS * mix(0.7, 1.0, ao) * mix(0.85, 1.0, crease);
  float tS = valueS / 0.7 * lightS * uLight * (1.0 + 0.05 * ridge);
  vec3 colorS = ramp3(uSkinDeep, uSkinMid, uSkinBright, tS * 0.94, 0.5);
  float blush = (mask.b - 0.35) * 1.5;
  colorS = mix(colorS, colorS * mix(vec3(1.0), uColorFresnel, 0.75) * 1.02, clamp(blush, 0.0, 0.8));
  float term = exp(-pow((ndl * shade + 0.02) / 0.3, 2.0));
  colorS += uColorFresnel * term * 0.10 * ao;
  float sheen = pow(ndh, 14.0) * 0.08 + pow(ndh, 70.0) * 0.09;
  colorS += vec3(1.0) * sheen * shade * mix(0.35, 1.0, crease) * smoothstep(0.25, 0.7, valueS);
  color = mix(color, colorS, skin);

  color = mix(color, uColorFresnel, clamp(rim * mix(0.62, 0.4, hair), 0.0, 0.7));
  color += uColorFresnel * min(rim, 0.7) * 0.16;

  // eyes: the scan's iris under a wet surface
  if (eye > 0.5) {
    float lid = mix(0.74, 1.0, ao) * mix(0.66, 1.0, shade);
    vec3 iris = mix(deep * 0.3, mix(uColorDark, uColorBright, 0.45), smoothstep(0.03, 0.4, value));
    vec3 e = mix(iris, mix(uSkinBright, vec3(1.0), 0.55) * 0.96, smoothstep(0.34, 0.54, value)) * mix(vec3(0.5, 0.47, 0.72), vec3(1.0), lid);
    // the window in the wet of the eye: always a little of it towards whoever looks
    float g = pow(max(0.0, dot(N0, H)), 260.0) * 0.9 + pow(max(0.0, dot(N0, normalize(V + uKeyDir * 0.42))), 420.0) * 0.85;
    color = e + vec3(g) * mix(0.45, 1.0, shade);
  }

  // inner light (chest or head)
  float gd = length(vWorldPosition - uGlowPos);
  color += uGlowColor * uGlowAmt * exp(-gd * gd / (uGlowRadius * uGlowRadius));

  // distance haze into whatever the stage shows behind this pixel
  vec3 rd = -V;
  float fogF = smoothstep(uFogNear, uFogFar, length(vWorldPosition - cameraPosition));
  color = mix(color, envColor(cameraPosition, rd), fogF);
  color = mix(uColorDark * 0.5, color, smoothstep(-0.05, 0.05, vWorldPosition.y));
  gl_FragColor = vec4(clamp(color, 0.0, 8.0), 1.0);
}
`;

export function createSharedUniforms() {
  return {
    uColorDark: { value: new THREE.Color('#4a55d8') },
    uColorBright: { value: new THREE.Color('#9fb0ff') },
    uColorFresnel: { value: new THREE.Color('#ff8fd8') },
    uHairDark: { value: new THREE.Color('#4a55d8') },
    uHairBright: { value: new THREE.Color('#9fb0ff') },
    uWash: { value: 0.5 },
    uSkinDeep: { value: new THREE.Color('#5a49a8') },
    uSkinMid: { value: new THREE.Color('#c3a9ea') },
    uSkinBright: { value: new THREE.Color('#f4e8fb') },
    uBgNear: { value: new THREE.Color('#c2c1ef') },
    uBgMid: { value: new THREE.Color('#b6b5ea') },
    uBgFar: { value: new THREE.Color('#b3b2e7') },
    uStageRadius: { value: 30 },
    uKeyDir: { value: new THREE.Vector3(-0.55, 0.65, 0.5).normalize() },
    uShadowMap: { value: null },
    uShadowMatrix: { value: new THREE.Matrix4() },
    uShadow: { value: new THREE.Vector4(1 / 2048, 9, 0.012, 1) },
    uLight: { value: 1 },
    uAoPow: { value: 1.7 },
    uAoMix: { value: 0.45 },
    uFogNear: { value: 16 },
    uFogFar: { value: 46 },
    uRim: { value: 0.6 },
    uSatin: { value: 0.5 },
    uDetailCloth: { value: 1.15 },
    uDetailSkin: { value: 1.0 },
    uDetailHair: { value: 0.3 },
    uStrands: { value: 0.95 },
    uScalp: { value: 0.75 },
  };
}

export function createPersonMaterial(shared, own = {}) {
  const uniforms = {
    ...shared,
    uStride: { value: new THREE.Vector4(0, 0, 0, 0) },
    uWorn: { value: 1 },
    uAir: { value: new THREE.Vector4(0, 0, 0, 0) },
    uGlowColor: { value: new THREE.Color('#ffe6f4') },
    uGlowPos: { value: new THREE.Vector3(0, -10, 0) },
    uGlowAmt: { value: 0 },
    uGlowRadius: { value: 0.18 },
    uCrown: { value: new THREE.Vector3() },
    uCrownDir: { value: new THREE.Matrix3() },
    ...own,
  };
  return new THREE.ShaderMaterial({ uniforms, defines: { ...lightDefines }, vertexShader, fragmentShader, vertexColors: true, side: THREE.DoubleSide });
}
