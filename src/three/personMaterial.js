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

export const personVertexPars = /* glsl */ `
#include <common>
#include <skinning_pars_vertex>
`;

const vertexShader = /* glsl */ `
${personVertexPars}
uniform float uAoPow;
uniform float uAoMix;
varying vec3 vViewPosition;
varying vec3 vWorldPosition;
varying vec3 vViewNormal;
varying float vAo;
varying float vEye;
varying vec2 vUv;
void main() {
  vUv = uv;
  #include <beginnormal_vertex>
  #include <skinbase_vertex>
  #include <skinnormal_vertex>
  #include <defaultnormal_vertex>
  #include <begin_vertex>
  #include <skinning_vertex>
  vec4 worldPosition = modelMatrix * vec4(transformed, 1.0);
  vec4 mvPosition = viewMatrix * worldPosition;
  gl_Position = projectionMatrix * mvPosition;
  vViewPosition = -mvPosition.xyz;
  vWorldPosition = worldPosition.xyz;
  vViewNormal = normalize(transformedNormal);
  vAo = pow(clamp(mix(color.g, color.r, uAoMix), 0.0, 1.0), uAoPow);
  vEye = color.a;
}
`;

const fragmentShader = /* glsl */ `
uniform vec3 uColorDark;
uniform vec3 uColorBright;
uniform vec3 uColorFresnel;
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
uniform sampler2D uSheet;
uniform sampler2D uMask;
${stageUniformsGLSL}
${lightUniformsGLSL}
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
  return safeNormalize(T * (mapN.x * scale) + B * (mapN.y * scale) + surfNorm * mapN.z);
}
// three stops: deep in the folds, the colour itself, the colour in the light
vec3 ramp3(vec3 a, vec3 b, vec3 c, float t, float m) {
  return t < m ? mix(a, b, smoothstep(0.0, m, t)) : mix(b, c, smoothstep(m, 1.0, t));
}
void main() {
  float faceDirection = gl_FrontFacing ? 1.0 : -1.0;
  vec3 n0 = safeNormalize(vViewNormal) * faceDirection;
  vec4 sheet = texture2D(uSheet, vUv, -0.35);
  vec3 mask = texture2D(uMask, vUv).rgb;
  float eye = step(0.5, vEye);
  float skin = smoothstep(0.3, 0.7, mask.r) * (1.0 - eye);
  float hair = clamp(mask.g, 0.0, 1.0) * (1.0 - skin) * (1.0 - eye);
  float cloth = (1.0 - skin) * (1.0 - hair) * (1.0 - eye);
  float value = sheet.b;
  vec2 nxy = sheet.rg * 2.0 - 1.0;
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
  float ao = vAo;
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
  float tC = (0.16 + 0.98 * value) * lightC * uLight * (1.0 + 0.16 * ridge);
  vec3 color = ramp3(deep, uColorDark, uColorBright, tC, 0.34);
  color = mix(color, vec3(1.0), smoothstep(0.9, 1.4, tC) * 0.55);
  color += uColorBright * pow(edge, 3.0) * 0.14 * (0.4 + value) * ao;
  color += mix(uColorBright, vec3(1.0), 0.4) * pow(ndh, 12.0) * uSatin * 0.12 * shade * ao * (0.5 + 0.5 * crease);

  // hair: strands from the scan, a band of light that follows them
  float wrapH = clamp((ndl + 0.4) / 1.4, 0.0, 1.0);
  float tH = value * ((0.3 + 0.3 * sky) * ao + 0.95 * wrapH * mix(0.2, 1.0, shade)) * mix(0.45, 1.0, crease) * (1.0 + 0.5 * ridge) * uLight;
  vec3 colorH = ramp3(deep * 0.72, mix(deep, uColorDark, 0.9), uColorBright, tH, 0.36);
  vec3 T = safeNormalize(vec3(0.0, 1.0, 0.0) - N * N.y);
  float dth = dot(T, H) + (value - 0.35) * 0.35;
  colorH += mix(uColorBright, vec3(1.0), 0.35) * pow(max(0.0, 1.0 - dth * dth), 42.0) * 0.4 * (0.3 + 1.2 * value) * shade * ao * mix(0.3, 1.0, crease);
  color = mix(color, colorH, hair);

  // skin: light goes a little way in and comes out pink where the shadow starts
  float wrapS = clamp((ndl + 0.5) / 1.5, 0.0, 1.0);
  float shS = mix(0.22, 1.0, shade);
  float lightS = (0.26 + 0.22 * sky) * ao * mix(0.6, 1.0, crease) + 0.78 * wrapS * shS * mix(0.7, 1.0, ao) * mix(0.85, 1.0, crease);
  float tS = value / 0.7 * lightS * uLight * (1.0 + 0.05 * ridge);
  vec3 colorS = ramp3(uSkinDeep, uSkinMid, uSkinBright, tS * 0.94, 0.5);
  float blush = (mask.b - 0.35) * 1.5;
  colorS = mix(colorS, colorS * mix(vec3(1.0), uColorFresnel, 0.75) * 1.02, clamp(blush, 0.0, 0.8));
  float term = exp(-pow((ndl * shade + 0.02) / 0.3, 2.0));
  colorS += uColorFresnel * term * 0.10 * ao;
  float sheen = pow(ndh, 14.0) * 0.08 + pow(ndh, 70.0) * 0.09;
  colorS += vec3(1.0) * sheen * shade * mix(0.35, 1.0, crease) * smoothstep(0.25, 0.7, value);
  color = mix(color, colorS, skin);

  color = mix(color, uColorFresnel, clamp(rim * mix(0.62, 0.4, hair), 0.0, 0.7));
  color += uColorFresnel * min(rim, 0.7) * 0.16;

  // eyes: the scan's iris under a wet surface
  if (eye > 0.5) {
    float lid = mix(0.35, 1.0, ao) * mix(0.5, 1.0, shade);
    vec3 e = mix(deep * 0.35, mix(uSkinBright, vec3(1.0), 0.6), smoothstep(0.04, 0.8, value)) * lid;
    float g = pow(max(0.0, dot(N0, H)), 260.0) * 1.3 + pow(max(0.0, dot(N0, normalize(V + vec3(0.15, 0.55, 0.0)))), 60.0) * 0.18;
    color = e + vec3(g) * mix(0.35, 1.0, shade);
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
    uDetailHair: { value: 1.3 },
  };
}

export function createPersonMaterial(shared, own = {}) {
  const uniforms = {
    ...shared,
    uGlowColor: { value: new THREE.Color('#ffe6f4') },
    uGlowPos: { value: new THREE.Vector3(0, -10, 0) },
    uGlowAmt: { value: 0 },
    uGlowRadius: { value: 0.18 },
    ...own,
  };
  return new THREE.ShaderMaterial({ uniforms, defines: { ...lightDefines }, vertexShader, fragmentShader, vertexColors: true });
}
