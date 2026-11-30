import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { createGalaxy } from './galaxy.js';
import { createBackdrop } from './backdrop.js';
import { createBlackHole } from './blackhole.js';
import { createConstellation } from './constellation.js';
import { clamp, damp, mix, smooth } from './util.js';

/*
 * One camera flies through the whole page. Each [data-scene] section owns a camera pose and a
 * few scene parameters; scroll position blends between neighbouring poses and the live values
 * ease towards that blend, so fast scrolling never snaps.
 *
 *   sx/sy    shift the scene on screen (fraction of the viewport) to make room for the copy
 *   msx/msy  the same on narrow screens, where copy sits below the scene
 */
const SCENES = [
  // 00 hero: the whole galaxy, tipped towards the viewer
  { cam: [0, 5.4, 10.4], look: [0, -0.5, 0], roll: 0.24, fade: 1, morph: 0, bh: 0, cons: 0, sx: 0.17, sy: 0.02, msx: 0, msy: 0.36, bloom: 0.95 },
  // 01 writing: a low, oblique pass behind the sample notebook
  { cam: [-6.2, 2.0, 9.4], look: [0, 0, 0], roll: -0.18, fade: 0.3, morph: 0, bh: 0, cons: 0, sx: 0, sy: -0.34, msx: 0, msy: -0.3, bloom: 0.7 },
  // 02 star map: galaxy dims, the constellation lights up
  { cam: [2.2, 5.2, 8.1], look: [0.5, 0.95, 0], roll: 0.12, fade: 0.015, morph: 0, bh: 0, cons: 1, sx: 0.15, sy: 0, msx: 0, msy: 0.29, bloom: 0.8 },
  // 03 search: the galaxy collapses into an accretion disk
  { cam: [0, 0.7, 10.6], look: [0, 0.08, 0], roll: 0.09, fade: 0.95, morph: 1, bh: 1, cons: 0, sx: -0.27, sy: 0.05, msx: 0, msy: 0.27, bloom: 0.42 },
  // 04 local: a faint galaxy seen from straight above, a halo behind the vault
  { cam: [0.4, 15.5, 3.2], look: [0, 0, 0], roll: 0, fade: 0.36, morph: 0, bh: 0, cons: 0, sx: 0.24, sy: 0, msx: 0, msy: 0.36, bloom: 0.7 },
  // 05 catalog: far away, a quiet backdrop for reading
  { cam: [0, 2.2, 19], look: [0, 0, 0], roll: 0.3, fade: 0.07, morph: 0, bh: 0, cons: 0, sx: 0.04, sy: -0.5, msx: 0, msy: -0.55, bloom: 0.5 },
  // 06 download: the galaxy rises above the call to action
  { cam: [0, 8.4, 11.2], look: [0, 0, 0], roll: 0, fade: 0.9, morph: 0, bh: 0, cons: 0, sx: 0, sy: 0.43, msx: 0, msy: 0.44, bloom: 0.95 },
];

const KEYS = ['roll', 'fade', 'morph', 'bh', 'cons', 'sx', 'sy', 'msx', 'msy', 'bloom'];

export function createCosmos({ canvas, labelsEl, cardEl, sections }) {
  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: false, stencil: false, powerPreference: 'high-performance' });
  } catch {
    document.documentElement.classList.add('no-webgl');
    return { pull() {}, setLocale() {} };
  }

  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const coarse = matchMedia('(pointer: coarse)').matches;
  const narrowQuery = matchMedia('(max-width: 760px)');
  const cores = navigator.hardwareConcurrency || 4;
  const tier = coarse || narrowQuery.matches ? 0 : cores <= 4 ? 1 : 2;
  const quality = [
    { count: 46000, puffs: 150, stars: 2600, nebula: 1024, dpr: 1.6 },
    { count: 85000, puffs: 240, stars: 4200, nebula: 2048, dpr: 1.5 },
    { count: 135000, puffs: 320, stars: 6000, nebula: 2048, dpr: 2 },
  ][tier];

  let pixelRatio = Math.min(window.devicePixelRatio || 1, quality.dpr);
  renderer.setPixelRatio(pixelRatio);
  renderer.setClearColor(new THREE.Color('#040a08'), 1);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 500);

  const backdrop = createBackdrop(renderer, { stars: quality.stars, nebulaWidth: quality.nebula });
  scene.add(backdrop.group);

  const galaxyRoot = new THREE.Group();
  scene.add(galaxyRoot);
  const galaxy = createGalaxy({ count: quality.count, puffCount: quality.puffs });
  galaxyRoot.add(galaxy.group);
  const hole = createBlackHole();
  galaxyRoot.add(hole.group);

  const constellation = createConstellation({ labelsEl, cardEl });
  scene.add(constellation.group);

  const composer = new EffectComposer(renderer);
  composer.addPass(new RenderPass(scene, camera));
  const bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.8, 0.5, 0.32);
  composer.addPass(bloom);
  composer.addPass(new OutputPass());

  // ----- Size -----
  let width = 0, height = 0;
  function resize() {
    const w = canvas.clientWidth || window.innerWidth;
    const h = canvas.clientHeight || window.innerHeight;
    // Mobile URL bars nudge the height while scrolling; ignore small changes.
    if (w === width && Math.abs(h - height) < 120) return;
    width = w; height = h;
    renderer.setSize(w, h, false);
    composer.setPixelRatio(pixelRatio);
    composer.setSize(w, h);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }

  // ----- Scroll → scene blend -----
  let anchors = [];
  function measure() {
    anchors = sections.map(section => {
      const rect = section.getBoundingClientRect();
      return rect.top + window.scrollY + rect.height / 2;
    });
  }
  function sceneIndex() {
    const centre = window.scrollY + window.innerHeight / 2;
    if (centre <= anchors[0]) return 0;
    for (let i = 0; i < anchors.length - 1; i++) {
      if (centre < anchors[i + 1]) {
        const t = (centre - anchors[i]) / (anchors[i + 1] - anchors[i]);
        return i + smooth((t - 0.14) / 0.72);
      }
    }
    return anchors.length - 1;
  }

  const live = Object.fromEntries(KEYS.map(k => [k, SCENES[0][k]]));
  const liveCam = new THREE.Vector3(...SCENES[0].cam);
  const liveLook = new THREE.Vector3(...SCENES[0].look);
  const targetCam = new THREE.Vector3();
  const targetLook = new THREE.Vector3();
  const tmpA = new THREE.Vector3(), tmpB = new THREE.Vector3();
  let consReveal = 0;

  function blendTargets() {
    const s = clamp(sceneIndex(), 0, SCENES.length - 1);
    const i = Math.min(Math.floor(s), SCENES.length - 2);
    const t = s - i;
    const a = SCENES[i], b = SCENES[i + 1];
    targetCam.lerpVectors(tmpA.fromArray(a.cam), tmpB.fromArray(b.cam), t);
    targetLook.lerpVectors(tmpA.fromArray(a.look), tmpB.fromArray(b.look), t);
    const target = {};
    for (const k of KEYS) target[k] = mix(a[k], b[k], t);
    return target;
  }

  // ----- Pointer -----
  const pointer = { x: 0, y: 0, nx: 0, ny: 0, inside: false, lastMove: -1e9, down: false, dragX: 0, moved: 0, type: 'mouse' };
  const parallax = { x: 0, y: 0 };
  const mouseLocal = new THREE.Vector3(999, 0, 999);
  const mouseTarget = new THREE.Vector3(999, 0, 999);
  let mouseHit = false;
  let spin = 0, spinVelocity = 0;
  let suck = 0, diskTime = 0;
  let pulseAge = 99;
  const raycaster = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  const inverse = new THREE.Matrix4();
  const ray = new THREE.Ray();
  let clock = 0;

  const blocked = target => target instanceof Element && target.closest('a, button, input, textarea, label, kbd, code, .window, .palette, .tree, .platform, p, h1, h2, h3, li, dd, dt');

  window.addEventListener('pointermove', event => {
    pointer.x = event.clientX; pointer.y = event.clientY;
    pointer.nx = (event.clientX / window.innerWidth) * 2 - 1;
    pointer.ny = -((event.clientY / window.innerHeight) * 2 - 1);
    pointer.inside = true;
    pointer.lastMove = clock;
    pointer.type = event.pointerType;
    if (pointer.down) {
      const dx = event.clientX - pointer.dragX;
      pointer.dragX = event.clientX;
      pointer.moved += Math.abs(dx);
      spin += dx * 0.0045;
      spinVelocity = dx * 0.06;
    }
    constellation.hover(constellation.pick(pointer.x, pointer.y, live.cons), clock);
  }, { passive: true });
  document.addEventListener('pointerleave', () => { pointer.inside = false; });
  window.addEventListener('blur', () => { pointer.inside = false; pointer.down = false; });

  window.addEventListener('pointerdown', event => {
    if (event.button !== 0 || blocked(event.target)) return;
    pointer.x = event.clientX; pointer.y = event.clientY;
    pointer.inside = true;
    pointer.type = event.pointerType;
    pointer.nx = (event.clientX / window.innerWidth) * 2 - 1;
    pointer.ny = -((event.clientY / window.innerHeight) * 2 - 1);
    pointer.lastMove = clock;
    const star = constellation.pick(pointer.x, pointer.y, live.cons);
    if (star >= 0) { constellation.hover(star, clock); return; }
    if (event.pointerType === 'mouse') {
      pointer.down = true;
      pointer.dragX = event.clientX;
      pointer.moved = 0;
      document.documentElement.classList.add('is-dragging');
    }
    // A click sends a shock ring through the disk.
    updateMouse(true);
    if (mouseHit) { galaxy.uniforms.uPulse.value.copy(mouseTarget); pulseAge = 0; }
  });
  window.addEventListener('pointerup', () => {
    pointer.down = false;
    document.documentElement.classList.remove('is-dragging');
  });

  function updateMouse(force) {
    if (!force && !pointer.inside) { mouseHit = false; return; }
    ndc.set(pointer.nx, pointer.ny);
    raycaster.setFromCamera(ndc, camera);
    inverse.copy(galaxy.group.matrixWorld).invert();
    ray.copy(raycaster.ray).applyMatrix4(inverse);
    if (Math.abs(ray.direction.y) < 1e-4) { mouseHit = false; return; }
    const t = -ray.origin.y / ray.direction.y;
    if (t <= 0) { mouseHit = false; return; }
    ray.at(t, mouseTarget);
    mouseHit = Math.hypot(mouseTarget.x, mouseTarget.z) < 14;
  }

  // ----- Frame loop -----
  let last = performance.now();
  let frames = 0, frameSum = 0, settled = false;
  const camLocal = new THREE.Vector3();

  function frame(now) {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    clock += dt;
    resize();

    const calm = reduced.matches;
    const narrow = width < 760;
    const target = blendTargets();
    const lambda = 3.2;
    for (const k of KEYS) live[k] = damp(live[k], target[k], lambda, dt);
    liveCam.x = damp(liveCam.x, targetCam.x, lambda, dt);
    liveCam.y = damp(liveCam.y, targetCam.y, lambda, dt);
    liveCam.z = damp(liveCam.z, targetCam.z, lambda, dt);
    liveLook.x = damp(liveLook.x, targetLook.x, lambda, dt);
    liveLook.y = damp(liveLook.y, targetLook.y, lambda, dt);
    liveLook.z = damp(liveLook.z, targetLook.z, lambda, dt);

    // Portrait screens need the camera further out to keep the galaxy in frame.
    const aspect = width / height;
    const distance = aspect < 1 ? 1 + (1 - aspect) * 1.05 : 1;
    const strength = calm ? 0.15 : 1;
    const active = pointer.type === 'mouse' && pointer.inside;
    parallax.x = damp(parallax.x, active ? pointer.nx : 0, 2.2, dt);
    parallax.y = damp(parallax.y, active ? pointer.ny : 0, 2.2, dt);
    camera.position.copy(liveCam).sub(liveLook).multiplyScalar(distance).add(liveLook);
    camera.position.x += parallax.x * 0.75 * strength;
    camera.position.y += parallax.y * 0.45 * strength;
    camera.lookAt(liveLook);

    const sx = narrow ? live.msx : live.sx;
    const sy = narrow ? live.msy : live.sy;
    camera.setViewOffset(width, height, -sx * width, sy * height, width, height);

    // Galaxy pose and spin.
    galaxyRoot.rotation.z = live.roll;
    galaxyRoot.rotation.x = parallax.y * 0.04 * strength;
    if (!pointer.down) {
      spinVelocity = damp(spinVelocity, 0, 1.4, dt);
      spin += (calm ? 0.008 : 0.032) * dt + spinVelocity * dt;
    }
    galaxyRoot.updateMatrixWorld();

    // Pointer vortex.
    const idle = clock - pointer.lastMove > 5;
    updateMouse(false);
    if (mouseHit) {
      if (mouseLocal.x > 900) mouseLocal.copy(mouseTarget);
      mouseLocal.x = damp(mouseLocal.x, mouseTarget.x, 7, dt);
      mouseLocal.z = damp(mouseLocal.z, mouseTarget.z, 7, dt);
    }
    // Mouse: the vortex follows the pointer. Touch: it blooms briefly where the finger landed.
    const recentTouch = pointer.type !== 'mouse' && clock - pointer.lastMove < 1.4;
    const vortexOn = mouseHit && !calm && (pointer.type === 'mouse' ? !idle : recentTouch) ? 1 : 0;

    suck = damp(suck, 0, 1.1, dt);
    diskTime += dt * (1 + suck * 3.5) * (calm ? 0.35 : 1);
    pulseAge += dt;

    const u = galaxy.uniforms;
    u.uTime.value = clock;
    u.uSpin.value = spin;
    u.uDiskTime.value = diskTime;
    u.uMorph.value = live.morph;
    u.uFade.value = live.fade;
    u.uPixelRatio.value = pixelRatio;
    u.uSuck.value = suck;
    u.uMouse.value.copy(mouseLocal);
    u.uMouseOn.value = damp(u.uMouseOn.value, vortexOn, 3, dt);
    u.uPulseAge.value = pulseAge;
    u.uSize.value = narrow ? 30 : 26;
    camLocal.copy(camera.position).applyMatrix4(inverse.copy(galaxy.group.matrixWorld).invert());
    u.uCamLocal.value.copy(camLocal);
    galaxy.puffUniforms.uFade.value = live.fade * 0.85;
    galaxy.puffUniforms.uSize.value = narrow ? 30 : 26;

    hole.update(camera, smooth(live.bh), clock, suck);

    backdrop.group.position.copy(camera.position);
    backdrop.uniforms.uTime.value = clock;
    backdrop.uniforms.uPixelRatio.value = pixelRatio;

    const consAlpha = smooth((live.cons - 0.05) / 0.9);
    consReveal = live.cons > 0.5 ? Math.min(1, consReveal + dt * 0.45) : Math.max(0, consReveal - dt * 0.9);
    camera.updateMatrixWorld();
    constellation.update({
      camera, width, height, time: clock, alpha: consAlpha, reveal: Math.max(consReveal, consAlpha * 0.25),
      pixelRatio, drawWidth: width * pixelRatio, drawHeight: height * pixelRatio, showCardOnAuto: !narrow, scale: narrow ? 0.8 : 1,
    });

    bloom.strength = live.bloom;
    composer.render(dt);

    // Adapt once: if the first seconds run slow, render fewer pixels.
    if (!settled && clock > 1.5) {
      frames++; frameSum += dt;
      if (frames === 90) {
        const average = frameSum / frames;
        if (average > 1 / 42 && pixelRatio > 1) {
          pixelRatio = Math.max(1, pixelRatio - 0.4);
          renderer.setPixelRatio(pixelRatio);
          composer.setPixelRatio(pixelRatio);
          width = 0; resize();
          frames = 0; frameSum = 0;
        } else settled = true;
      }
    }
    requestAnimationFrame(frame);
  }

  resize();
  measure();
  window.addEventListener('resize', () => { measure(); }, { passive: true });
  new ResizeObserver(measure).observe(document.body);
  document.fonts?.ready.then(measure);
  requestAnimationFrame(now => { last = now; frame(now); });

  return {
    /** Typing in the search demo feeds the black hole. */
    pull() { suck = Math.min(1, suck + 0.3); },
    setLocale(locale) { constellation.setLocale(locale); },
  };
}
