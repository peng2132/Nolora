import * as THREE from 'three';
import { seeded, gauss, linear } from './util.js';

/*
 * One particle system, two bodies. The same points form a two-armed spiral galaxy and, as
 * uMorph rises, fall into a thin Keplerian accretion disk around a black hole. Everything that
 * moves is computed in the vertex shader; the CPU only advances a few uniforms per frame.
 */

const vertex = /* glsl */ `
  uniform float uTime;
  uniform float uSpin;
  uniform float uDiskTime;
  uniform float uMorph;
  uniform float uFade;
  uniform float uSize;
  uniform float uPixelRatio;
  uniform float uSuck;
  uniform vec3 uMouse;
  uniform float uMouseOn;
  uniform vec3 uPulse;
  uniform float uPulseAge;
  uniform vec3 uCamLocal;

  attribute vec3 aGal;      // radius, angle, height
  attribute vec4 aRand;
  attribute vec3 aColor;
  attribute float aSize;

  varying vec3 vColor;
  varying float vAlpha;

  vec2 rot(vec2 p, float a) { float c = cos(a), s = sin(a); return vec2(c * p.x - s * p.y, s * p.x + c * p.y); }

  void main() {
    // Galaxy: the arm pattern turns rigidly, each star wobbles a little on its own orbit.
    float ga = aGal.y + uSpin;
    vec3 gal = vec3(cos(ga) * aGal.x, aGal.z, sin(ga) * aGal.x);
    gal.xz += vec2(sin(uTime * 0.31 + aRand.x * 40.0), cos(uTime * 0.27 + aRand.y * 40.0)) * 0.025;

    // Accretion disk: Keplerian speeds, a share of the matter spiralling in for good.
    float r = 1.38 + pow(aRand.x, 1.7) * 3.1;
    float infall = step(0.72, aRand.w);
    float phase = fract(aRand.y * 7.0 + uDiskTime * (0.035 + aRand.z * 0.05));
    r = mix(r, mix(4.3, 1.06, phase * phase), infall);
    r *= 1.0 - uSuck * 0.1 * (1.0 - infall);
    float omega = 1.9 / pow(r, 1.5);
    float da = aRand.y * 6.2831853 + uDiskTime * omega;
    float thick = (aRand.z - 0.5) * (0.035 + 0.02 * r) * (1.0 - infall * 0.6);
    vec3 disk = vec3(cos(da) * r, thick, sin(da) * r);

    float m = smoothstep(aRand.z * 0.4, aRand.z * 0.4 + 0.6, uMorph);
    vec3 pos = mix(gal, disk, m);
    // While changing shape the matter lifts off the plane, so the transition reads as a storm.
    pos.y += sin(m * 3.14159) * (aRand.x - 0.5) * 2.2;
    pos.xz = rot(pos.xz, sin(m * 3.14159) * (aRand.y - 0.5) * 1.4);

    float boost = 0.0;

    // Cursor vortex: stars near the pointer are twisted round it and drawn slightly in.
    vec2 toM = pos.xz - uMouse.xz;
    float dm = length(toM);
    float pull = uMouseOn * (1.0 - smoothstep(0.0, 1.9, dm));
    pull *= pull;
    toM = rot(toM, pull * (2.1 + sin(uTime * 0.8) * 0.3));
    toM *= 1.0 - pull * 0.22;
    pos.xz = uMouse.xz + toM;
    pos.y += pull * (aRand.x - 0.5) * 0.9;
    boost += pull * 0.25;

    // Click: a shock ring runs outwards from the click point.
    float age = uPulseAge;
    float pd = length(pos.xz - uPulse.xz);
    float front = age * 5.2;
    float band = exp(-pow((pd - front) * 2.4, 2.0)) * exp(-age * 0.85) * step(age, 6.0);
    pos.y += band * 0.55 * (0.6 + aRand.x);
    pos.xz += normalize(pos.xz - uPulse.xz + 1e-4) * band * 0.3;
    boost += band * 0.7;

    vec4 mv = modelViewMatrix * vec4(pos, 1.0);
    gl_Position = projectionMatrix * mv;

    // Colour: the galaxy's own palette, then the disk's thermal ramp with Doppler beaming.
    vec3 hot = mix(vec3(1.0, 0.86, 0.62), vec3(1.0, 0.97, 0.9), smoothstep(2.2, 1.2, r));
    vec3 cool = vec3(0.62, 0.2, 0.06);
    vec3 diskColor = mix(hot, cool, smoothstep(1.6, 4.3, r)) * (0.3 + 0.5 * smoothstep(2.4, 1.2, r));
    vec3 tangent = vec3(-sin(da), 0.0, cos(da));
    float beam = dot(tangent, normalize(uCamLocal - disk));
    diskColor *= 0.35 + 1.0 * smoothstep(-0.9, 0.9, beam);
    vColor = mix(aColor, diskColor, m) * (1.0 + boost);

    float twinkle = 0.78 + 0.22 * sin(uTime * (0.8 + aRand.y * 2.6) + aRand.x * 60.0);
    float fadeInfall = mix(1.0, smoothstep(0.0, 0.12, phase) * smoothstep(1.0, 0.75, phase), infall * m);
    float rim = mix(1.0, smoothstep(4.5, 2.6, r), m);
    vAlpha = uFade * mix(twinkle, 1.0, m) * fadeInfall * rim * (1.0 - pull * 0.35);

    float size = aSize * mix(1.0, 0.8 + aRand.w * 0.5, m) * (1.0 + boost * 0.35);
    gl_PointSize = min(size * uSize * uPixelRatio / -mv.z, 48.0 * uPixelRatio);
  }
`;

const fragment = /* glsl */ `
  varying vec3 vColor;
  varying float vAlpha;
  void main() {
    float d = length(gl_PointCoord - 0.5);
    float a = smoothstep(0.5, 0.0, d);
    a = a * a * (0.6 + 0.4 * a);
    if (a < 0.01) discard;
    gl_FragColor = vec4(vColor, a * vAlpha);
  }
`;

/** Soft clouds along the arms: star-forming regions and dust light. */
const puffVertex = /* glsl */ `
  uniform float uSpin;
  uniform float uFade;
  uniform float uMorph;
  uniform float uSize;
  uniform float uPixelRatio;
  attribute vec3 aGal;
  attribute vec3 aColor;
  attribute float aSize;
  varying vec3 vColor;
  varying float vAlpha;
  void main() {
    float ga = aGal.y + uSpin;
    vec3 pos = vec3(cos(ga) * aGal.x, aGal.z, sin(ga) * aGal.x);
    pos *= 1.0 + uMorph * 0.6;
    vec4 mv = modelViewMatrix * vec4(pos, 1.0);
    gl_Position = projectionMatrix * mv;
    vColor = aColor;
    vAlpha = uFade * (1.0 - smoothstep(0.0, 0.5, uMorph));
    gl_PointSize = min(aSize * uSize * uPixelRatio / -mv.z, 240.0 * uPixelRatio);
  }
`;
const puffFragment = /* glsl */ `
  varying vec3 vColor;
  varying float vAlpha;
  void main() {
    float d = length(gl_PointCoord - 0.5) * 2.0;
    float a = exp(-d * d * 4.0) * (1.0 - d);
    if (a <= 0.003) discard;
    gl_FragColor = vec4(vColor, a * vAlpha);
  }
`;

const ARMS = 2;
const RMAX = 8.2;
const PITCH = 3.1;

const palette = {
  gold: [1.0, 0.757, 0.467],
  cream: [0.965, 0.91, 0.82],
  paleBlue: [0.71, 0.83, 0.98],
  blue: [0.57, 0.76, 1.0],
  teal: [0.52, 0.85, 0.8],
  sage: [0.66, 0.78, 0.64],
  lilac: [0.76, 0.65, 0.93],
  rose: [0.93, 0.67, 0.72],
};

function mixColor(a, b, t) { return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]; }

export function createGalaxy({ count, puffCount }) {
  const random = seeded(20261129);
  const g = () => gauss(random);

  const gal = new Float32Array(count * 3);
  const rnd = new Float32Array(count * 4);
  const col = new Float32Array(count * 3);
  const size = new Float32Array(count);

  for (let i = 0; i < count; i++) {
    const kind = random();
    let x, y, z, color, s, light;
    if (kind < 0.17) {
      // Bulge: a warm, dense ellipsoid.
      const k = Math.pow(random(), 1.6);
      x = g() * 1.05 * k; z = g() * 1.05 * k; y = g() * 0.36 * k;
      const r = Math.hypot(x, z);
      color = mixColor(palette.gold, palette.cream, Math.min(1, r * 0.6 + random() * 0.3));
      light = 0.13 + random() * 0.16;
      s = 0.7 + random() * 0.6;
    } else if (kind < 0.84) {
      // Arms: logarithmic spirals, wider and bluer further out.
      const r0 = 0.45 + -Math.log(1 - random() * 0.985) * 1.85;
      const r = Math.min(RMAX, r0 + g() * 0.12);
      const arm = Math.floor(random() * ARMS);
      const base = arm * (Math.PI * 2 / ARMS) + Math.log(r + 0.2) * PITCH;
      const width = 0.22 + 0.07 * r;
      const off = g();
      const theta = base + (off * width) / Math.max(r, 0.6);
      x = Math.cos(theta) * r + g() * 0.06 * r;
      z = Math.sin(theta) * r + g() * 0.06 * r;
      y = g() * (0.05 + 0.012 * r);
      const t = r / RMAX;
      const centre = Math.exp(-off * off * 0.9);
      color = mixColor(palette.cream, palette.paleBlue, Math.min(1, Math.max(0, (t - 0.12) * 1.5)));
      const roll = random();
      if (roll < 0.1) color = palette.sage;
      else if (roll < 0.15) color = palette.teal;
      else if (roll < 0.19) color = palette.lilac;
      else if (roll < 0.235 && t > 0.2) color = palette.rose;
      else if (roll < 0.3) color = palette.blue;
      light = (0.16 + 0.42 * centre) * (1.05 - t * 0.35);
      s = 0.75 + random() * 0.7;
      if (random() < 0.018) { s = 2.2 + random() * 2.2; light = 0.85; color = mixColor(palette.paleBlue, [1, 1, 1], random()); }
    } else {
      // Field stars between the arms and a faint halo.
      const r = 0.4 + -Math.log(1 - random() * 0.97) * 2.5;
      const theta = random() * Math.PI * 2;
      x = Math.cos(theta) * r; z = Math.sin(theta) * r; y = g() * (0.1 + 0.03 * r);
      color = mixColor(palette.cream, palette.gold, random() * 0.5);
      light = 0.08 + random() * 0.12;
      s = 0.6 + random() * 0.6;
    }
    const lin = linear(color);
    gal[i * 3] = Math.hypot(x, z);
    gal[i * 3 + 1] = Math.atan2(z, x);
    gal[i * 3 + 2] = y;
    rnd[i * 4] = random(); rnd[i * 4 + 1] = random(); rnd[i * 4 + 2] = random(); rnd[i * 4 + 3] = random();
    col[i * 3] = lin[0] * light; col[i * 3 + 1] = lin[1] * light; col[i * 3 + 2] = lin[2] * light;
    size[i] = s;
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(count * 3), 3));
  geometry.setAttribute('aGal', new THREE.BufferAttribute(gal, 3));
  geometry.setAttribute('aRand', new THREE.BufferAttribute(rnd, 4));
  geometry.setAttribute('aColor', new THREE.BufferAttribute(col, 3));
  geometry.setAttribute('aSize', new THREE.BufferAttribute(size, 1));

  const uniforms = {
    uTime: { value: 0 },
    uSpin: { value: 0 },
    uDiskTime: { value: 0 },
    uMorph: { value: 0 },
    uFade: { value: 1 },
    uSize: { value: 26 },
    uPixelRatio: { value: 1 },
    uSuck: { value: 0 },
    uMouse: { value: new THREE.Vector3(999, 0, 999) },
    uMouseOn: { value: 0 },
    uPulse: { value: new THREE.Vector3() },
    uPulseAge: { value: 99 },
    uCamLocal: { value: new THREE.Vector3(0, 1, 10) },
  };
  const material = new THREE.ShaderMaterial({
    uniforms, vertexShader: vertex, fragmentShader: fragment,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  });
  const points = new THREE.Points(geometry, material);
  points.frustumCulled = false;

  // Nebula puffs follow the arms.
  const pg = new Float32Array(puffCount * 3);
  const pc = new Float32Array(puffCount * 3);
  const ps = new Float32Array(puffCount);
  const tints = [palette.sage, palette.rose, palette.gold, palette.paleBlue, palette.teal, palette.lilac];
  for (let i = 0; i < puffCount; i++) {
    const r = 0.8 + Math.pow(random(), 0.8) * 6.4;
    const arm = Math.floor(random() * ARMS);
    const theta = arm * (Math.PI * 2 / ARMS) + Math.log(r + 0.2) * PITCH + g() * 0.18;
    pg[i * 3] = r; pg[i * 3 + 1] = theta; pg[i * 3 + 2] = g() * 0.08;
    const tint = r < 1.6 ? palette.gold : tints[Math.floor(random() * tints.length)];
    const lin = linear(tint);
    const light = 0.022 + random() * 0.03;
    pc[i * 3] = lin[0] * light; pc[i * 3 + 1] = lin[1] * light; pc[i * 3 + 2] = lin[2] * light;
    ps[i] = 26 + random() * 40;
  }
  // A broad warm glow sits on the core.
  pg[0] = 0.01; pg[1] = 0; pg[2] = 0; ps[0] = 120;
  const coreGlow = linear(palette.gold);
  pc[0] = coreGlow[0] * 0.09; pc[1] = coreGlow[1] * 0.09; pc[2] = coreGlow[2] * 0.09;

  const puffGeometry = new THREE.BufferGeometry();
  puffGeometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(puffCount * 3), 3));
  puffGeometry.setAttribute('aGal', new THREE.BufferAttribute(pg, 3));
  puffGeometry.setAttribute('aColor', new THREE.BufferAttribute(pc, 3));
  puffGeometry.setAttribute('aSize', new THREE.BufferAttribute(ps, 1));
  const puffUniforms = {
    uSpin: uniforms.uSpin, uFade: { value: 1 }, uMorph: uniforms.uMorph,
    uSize: { value: 26 }, uPixelRatio: uniforms.uPixelRatio,
  };
  const puffs = new THREE.Points(puffGeometry, new THREE.ShaderMaterial({
    uniforms: puffUniforms, vertexShader: puffVertex, fragmentShader: puffFragment,
    transparent: true, depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending,
  }));
  puffs.frustumCulled = false;
  puffs.renderOrder = -1;

  const group = new THREE.Group();
  group.add(puffs, points);

  return { group, uniforms, puffUniforms };
}
