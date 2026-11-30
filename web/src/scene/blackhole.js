import * as THREE from 'three';

/*
 * The black hole is a black sphere that hides the disk behind it, plus a camera-facing sheet that
 * paints what lensing would add: the thin photon ring and the far side of the disk bent up over
 * the shadow (and, fainter, under it).
 */

const ringVertex = /* glsl */ `
  varying vec2 vP;
  uniform float uExtent;
  void main() {
    vP = (uv - 0.5) * uExtent;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;
const ringFragment = /* glsl */ `
  varying vec2 vP;
  uniform float uTime;
  uniform float uAmount;
  uniform float uSuck;
  uniform vec3 uHot;
  uniform vec3 uWarm;
  uniform vec3 uDeep;

  float hash(vec2 p) { return fract(sin(dot(p, vec2(41.3, 289.1))) * 43758.5453); }
  float noise(vec2 p) {
    vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
  }

  void main() {
    float r = length(vP);
    float ang = atan(vP.y, vP.x);
    float swirl = uTime * (0.35 + uSuck * 0.8);

    // Photon ring hugging the shadow.
    float ring = exp(-pow((r - 1.06) / 0.02, 2.0)) * 0.95 + exp(-pow((r - 1.1) / 0.06, 2.0)) * 0.16;

    // Lensed far side of the disk: a thin arc over the shadow, a fainter one beneath.
    float up = smoothstep(-0.1, 0.9, vP.y / max(r, 1e-3));
    float down = smoothstep(0.15, -0.9, vP.y / max(r, 1e-3));
    float lensBand = smoothstep(1.08, 1.16, r) * (1.0 - smoothstep(1.22, 1.95, r));
    float streaks = 0.72 + 0.28 * noise(vec2(r * 17.0 - swirl * 1.6, ang * 2.5));
    float lens = lensBand * (up + down * 0.38) * streaks;

    // Doppler: the side turning towards us burns brighter.
    float doppler = 0.55 + 0.7 * smoothstep(0.8, -0.8, vP.x / max(r, 1e-3));

    // Wide soft glow, kept low so the shadow stays dark.
    float glow = exp(-max(r - 1.0, 0.0) * 1.6) * 0.1;

    vec3 col = uHot * ring * (0.75 + 0.35 * doppler);
    col += mix(uWarm, uHot, smoothstep(1.7, 1.12, r)) * lens * doppler * 0.85;
    col += uDeep * glow;
    float inside = smoothstep(0.97, 1.02, r);
    gl_FragColor = vec4(col * inside * uAmount, 1.0);
  }
`;

export function createBlackHole() {
  const group = new THREE.Group();

  const horizon = new THREE.Mesh(
    new THREE.SphereGeometry(1, 48, 32),
    new THREE.MeshBasicMaterial({ color: 0x000000 }),
  );
  group.add(horizon);

  const extent = 7;
  const uniforms = {
    uTime: { value: 0 },
    uAmount: { value: 0 },
    uSuck: { value: 0 },
    uExtent: { value: extent },
    uHot: { value: new THREE.Color('#fff1d6') },
    uWarm: { value: new THREE.Color('#e08a3c') },
    uDeep: { value: new THREE.Color('#c56a2a') },
  };
  const sheet = new THREE.Mesh(
    new THREE.PlaneGeometry(extent, extent),
    new THREE.ShaderMaterial({
      uniforms, vertexShader: ringVertex, fragmentShader: ringFragment,
      transparent: true, depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending,
    }),
  );
  sheet.renderOrder = 5;
  group.add(sheet);

  const parentQuat = new THREE.Quaternion();
  return {
    group,
    uniforms,
    update(camera, amount, time, suck) {
      uniforms.uAmount.value = amount;
      uniforms.uTime.value = time;
      uniforms.uSuck.value = suck;
      const visible = amount > 0.002;
      group.visible = visible;
      if (!visible) return;
      // The horizon grows in as the disk forms, so it never pops.
      const s = Math.min(1, amount * 1.4);
      horizon.scale.setScalar(Math.max(0.001, s));
      // Face the camera in world space even though the group is tilted with the galaxy.
      group.parent.getWorldQuaternion(parentQuat);
      sheet.quaternion.copy(parentQuat.invert().multiply(camera.quaternion));
      sheet.scale.setScalar(Math.max(0.001, s));
    },
  };
}
