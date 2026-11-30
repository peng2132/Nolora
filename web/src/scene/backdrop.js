import * as THREE from 'three';
import { seeded, linear } from './util.js';

/*
 * Far sky: a twinkling star sphere and a nebula band. The nebula is noise-heavy, so it is
 * rendered once into an equirectangular texture at start-up instead of every frame.
 */

const nebulaBake = /* glsl */ `
  varying vec2 vUv;
  uniform vec3 uPine;
  uniform vec3 uTeal;
  uniform vec3 uGold;
  uniform vec3 uRose;

  float hash(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
  float noise(vec3 x) {
    vec3 i = floor(x), f = fract(x);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(mix(hash(i), hash(i + vec3(1,0,0)), f.x), mix(hash(i + vec3(0,1,0)), hash(i + vec3(1,1,0)), f.x), f.y),
               mix(mix(hash(i + vec3(0,0,1)), hash(i + vec3(1,0,1)), f.x), mix(hash(i + vec3(0,1,1)), hash(i + vec3(1,1,1)), f.x), f.y), f.z);
  }
  float fbm(vec3 p) {
    float v = 0.0, a = 0.5;
    for (int i = 0; i < 6; i++) { v += a * noise(p); p = p * 2.03 + vec3(1.7, 9.2, 3.1); a *= 0.5; }
    return v;
  }
  void main() {
    float lon = (vUv.x - 0.5) * 6.2831853;
    float lat = (vUv.y - 0.5) * 3.1415926;
    vec3 dir = vec3(cos(lat) * cos(lon), sin(lat), cos(lat) * sin(lon));

    // A milky band tilted across the sky.
    vec3 bandNormal = normalize(vec3(0.25, 1.0, 0.55));
    float h = dot(dir, bandNormal);
    float band = exp(-h * h / 0.06);
    float n = fbm(dir * 2.6);
    float n2 = fbm(dir * 6.0 + n * 1.5);
    float dust = smoothstep(0.42, 0.78, fbm(dir * 4.2 + 7.0));

    vec3 col = uPine * (0.25 + 0.9 * n) * (0.25 + band);
    col += uTeal * pow(n2, 3.0) * band * 0.55;
    col += uGold * pow(n2, 4.0) * band * 0.45;
    col += uRose * pow(fbm(dir * 3.4 + 3.0), 5.0) * 0.35;
    col *= 1.0 - dust * band * 0.65;
    gl_FragColor = vec4(col, 1.0);
  }
`;

function bakeNebula(renderer, width) {
  const target = new THREE.WebGLRenderTarget(width, width / 2, { type: THREE.HalfFloatType });
  const scene = new THREE.Scene();
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const color = hex => { const c = new THREE.Color(hex); return new THREE.Vector3(c.r, c.g, c.b); };
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
    vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: nebulaBake,
    uniforms: {
      uPine: { value: color('#123a2e') },
      uTeal: { value: color('#2d6b66') },
      uGold: { value: color('#a87a3e') },
      uRose: { value: color('#4a2a3a') },
    },
    depthTest: false, depthWrite: false,
  }));
  scene.add(quad);
  const previous = renderer.getRenderTarget();
  renderer.setRenderTarget(target);
  renderer.render(scene, camera);
  renderer.setRenderTarget(previous);
  quad.geometry.dispose();
  quad.material.dispose();
  return target;
}

const starVertex = /* glsl */ `
  uniform float uTime;
  uniform float uPixelRatio;
  attribute float aSize;
  attribute float aPhase;
  attribute vec3 aColor;
  varying vec3 vColor;
  varying float vAlpha;
  void main() {
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mv;
    vColor = aColor;
    vAlpha = 0.55 + 0.45 * sin(uTime * (0.6 + aPhase * 1.8) + aPhase * 50.0);
    gl_PointSize = aSize * uPixelRatio;
  }
`;
const starFragment = /* glsl */ `
  varying vec3 vColor;
  varying float vAlpha;
  void main() {
    float d = length(gl_PointCoord - 0.5);
    float a = smoothstep(0.5, 0.05, d);
    gl_FragColor = vec4(vColor, a * a * vAlpha);
  }
`;

export function createBackdrop(renderer, { stars, nebulaWidth }) {
  const group = new THREE.Group();

  const target = bakeNebula(renderer, nebulaWidth);
  const sky = new THREE.Mesh(
    new THREE.SphereGeometry(140, 48, 24),
    new THREE.MeshBasicMaterial({ map: target.texture, side: THREE.BackSide, depthWrite: false, toneMapped: false }),
  );
  sky.renderOrder = -10;
  group.add(sky);

  const random = seeded(73);
  const pos = new Float32Array(stars * 3);
  const size = new Float32Array(stars);
  const phase = new Float32Array(stars);
  const color = new Float32Array(stars * 3);
  const tints = [[1, 1, 1], [0.965, 0.91, 0.82], [0.71, 0.83, 0.98], [1.0, 0.82, 0.6], [0.8, 0.9, 0.86]];
  for (let i = 0; i < stars; i++) {
    const u = random() * 2 - 1, t = random() * Math.PI * 2;
    const r = 60 + random() * 60;
    const s = Math.sqrt(1 - u * u);
    pos[i * 3] = Math.cos(t) * s * r; pos[i * 3 + 1] = u * r; pos[i * 3 + 2] = Math.sin(t) * s * r;
    const bright = Math.pow(random(), 6);
    size[i] = 1.1 + bright * 3.4;
    phase[i] = random();
    const c = linear(tints[Math.floor(random() * tints.length)]);
    const light = 0.35 + bright * 1.2;
    color[i * 3] = c[0] * light; color[i * 3 + 1] = c[1] * light; color[i * 3 + 2] = c[2] * light;
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geometry.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
  geometry.setAttribute('aPhase', new THREE.BufferAttribute(phase, 1));
  geometry.setAttribute('aColor', new THREE.BufferAttribute(color, 3));
  const uniforms = { uTime: { value: 0 }, uPixelRatio: { value: 1 } };
  const field = new THREE.Points(geometry, new THREE.ShaderMaterial({
    uniforms, vertexShader: starVertex, fragmentShader: starFragment,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  }));
  field.frustumCulled = false;
  field.renderOrder = -9;
  group.add(field);

  return { group, uniforms };
}
