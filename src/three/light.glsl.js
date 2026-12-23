// The one key light of the stage, shared by people, furniture and floor: a direction and a soft shadow map.
// Shadows are what puts a person's weight on a chair and their feet on the ground.
// shadow taps per pixel: fewer on phones (engine.js sets it before any material is made)
export const lightDefines = { SHADOW_TAPS: 9, SHEET_BIAS: '-0.35' };

export const lightUniformsGLSL = /* glsl */ `
uniform vec3 uKeyDir;
uniform highp sampler2DShadow uShadowMap;
uniform mat4 uShadowMatrix;
uniform vec4 uShadow; // 1 / map size, blur radius (texels), offset along the normal (m), strength
`;

export const lightFunctionsGLSL = /* glsl */ `
// 1 in the light, 0 in the shade: a tight ring of taps for the contact and a wide one for the falloff
float keyShadow(vec3 wp, vec3 n) {
  vec4 sc = uShadowMatrix * vec4(wp + n * uShadow.z, 1.0);
  vec3 c = sc.xyz;
  vec2 q = abs(c.xy - 0.5);
  float inside = 1.0 - smoothstep(0.44, 0.5, max(q.x, q.y));
  if (inside <= 0.0 || c.z >= 1.0) return 1.0;
  float a0 = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) * 6.2831853;
  float tight = 0.0, wide = 0.0;
  for (int i = 0; i < SHADOW_TAPS; i++) {
    float f = float(i), a = f * 2.3999632 + a0;
    if (i < 4) tight += textureLod(uShadowMap, vec3(c.xy + vec2(cos(a), sin(a)) * sqrt((f + 0.5) / 4.0) * 1.7 * uShadow.x, c.z), 0.0);
    else { float r = sqrt((f - 3.5) / float(SHADOW_TAPS - 4)); wide += textureLod(uShadowMap, vec3(c.xy + vec2(cos(a), sin(a)) * r * uShadow.y * uShadow.x, c.z - 0.0004 * r), 0.0); }
  }
  float s = mix(wide / float(SHADOW_TAPS - 4), tight * 0.25, 0.4);
  return 1.0 - (1.0 - s) * inside * uShadow.w;
}
`;
