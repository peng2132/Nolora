import * as THREE from 'three';
import { noteCount, links, neighbours, placement } from '../notes.js';
import { seeded, linear, clamp } from './util.js';

/*
 * The sample vault as a constellation. Stars are notes, ribbons are [[links]]; the note with the
 * most links burns gold. Labels and the hover card are DOM, placed from projected positions.
 */

const starVertex = /* glsl */ `
  uniform float uAlpha;
  uniform float uReveal;
  uniform float uTime;
  uniform float uPixelRatio;
  uniform float uCount;
  attribute float aSize;
  attribute float aIndex;
  attribute float aHot;
  attribute vec3 aColor;
  varying vec3 vColor;
  varying float vAlpha;
  varying float vHot;
  void main() {
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mv;
    float start = aIndex / uCount * 0.5;
    float appear = smoothstep(start, start + 0.3, uReveal);
    float twinkle = 0.86 + 0.14 * sin(uTime * 1.7 + aIndex * 2.3);
    vColor = aColor;
    vHot = aHot;
    vAlpha = uAlpha * appear * twinkle;
    gl_PointSize = aSize * (1.0 + aHot * 0.55) * (0.35 + 0.65 * appear) * uPixelRatio * 78.0 / -mv.z;
  }
`;
const starFragment = /* glsl */ `
  varying vec3 vColor;
  varying float vAlpha;
  varying float vHot;
  void main() {
    vec2 p = gl_PointCoord - 0.5;
    float d = length(p);
    float core = smoothstep(0.075, 0.0, d);
    float halo = exp(-d * d * 30.0) * 0.6;
    float spikes = exp(-abs(p.x) * 70.0) * exp(-abs(p.y) * 6.5) + exp(-abs(p.y) * 70.0) * exp(-abs(p.x) * 6.5);
    float a = core * 1.6 + halo + spikes * (0.45 + vHot * 0.4);
    if (a < 0.01) discard;
    gl_FragColor = vec4(vColor * (1.0 + vHot * 0.6), a * vAlpha);
  }
`;

const ribbonVertex = /* glsl */ `
  uniform vec2 uResolution;
  uniform float uWidth;
  attribute vec3 aStart;
  attribute vec3 aEnd;
  attribute float aSide;
  attribute float aProg;
  attribute float aEdge;
  attribute float aHot;
  varying float vProg;
  varying float vSide;
  varying float vEdge;
  varying float vHot;
  void main() {
    mat4 m = projectionMatrix * modelViewMatrix;
    vec4 cs = m * vec4(aStart, 1.0);
    vec4 ce = m * vec4(aEnd, 1.0);
    vec2 dir = normalize((ce.xy / ce.w - cs.xy / cs.w) * uResolution);
    vec2 normal = vec2(-dir.y, dir.x);
    vec4 c = mix(cs, ce, aProg);
    c.xy += normal * aSide * uWidth * (1.0 + aHot * 0.8) / uResolution * c.w;
    gl_Position = c;
    vProg = aProg; vSide = aSide; vEdge = aEdge; vHot = aHot;
  }
`;
const ribbonFragment = /* glsl */ `
  uniform float uAlpha;
  uniform float uReveal;
  uniform float uTime;
  uniform float uEdges;
  uniform vec3 uCream;
  uniform vec3 uGold;
  varying float vProg;
  varying float vSide;
  varying float vEdge;
  varying float vHot;
  void main() {
    float start = vEdge / uEdges * 0.5;
    float shown = clamp((uReveal - 0.18 - start) / 0.3, 0.0, 1.0);
    if (vProg > shown) discard;
    float edge = 1.0 - smoothstep(0.2, 1.0, abs(vSide));
    float signal = smoothstep(0.09, 0.0, abs(vProg - fract(uTime * 0.2 + vEdge * 0.137)));
    float ends = smoothstep(0.0, 0.08, vProg) * smoothstep(1.0, 0.92, vProg);
    vec3 col = mix(uCream, uGold, max(vHot, signal * 0.6));
    float a = uAlpha * edge * ends * (0.2 + signal * 0.42 + vHot * 0.85);
    gl_FragColor = vec4(col, a);
  }
`;

const SCALE = 0.84;
/** Star positions in the group's own plane (x right, y up), with a little depth for parallax. */
function layout() {
  const random = seeded(31);
  return placement.map(([x, y]) => new THREE.Vector3(x * SCALE, y * SCALE, (random() - 0.5) * 0.5));
}

export function createConstellation({ labelsEl, cardEl }) {
  const n = noteCount;
  const positions = layout();
  const degree = neighbours.map(list => list.length);
  const hub = degree.indexOf(Math.max(...degree));
  // Stars named even when nothing is hovered, and the auto tour, both follow the busiest notes.
  const majors = degree.map((value, i) => (value >= 3 ? i : -1)).filter(i => i >= 0);

  // The plane faces the star-map camera, so the hand-made layout reads as drawn.
  const group = new THREE.Group();
  group.position.set(0.5, 0.95, 0);
  group.lookAt(2.2, 5.2, 8.1);

  // Stars.
  const pos = new Float32Array(n * 3);
  const size = new Float32Array(n);
  const index = new Float32Array(n);
  const hot = new Float32Array(n);
  const color = new Float32Array(n * 3);
  const tints = [[0.71, 0.83, 0.98], [0.52, 0.85, 0.8], [0.76, 0.65, 0.93], [0.93, 0.67, 0.72], [0.965, 0.91, 0.82]];
  positions.forEach((v, i) => {
    pos.set([v.x, v.y, v.z], i * 3);
    size[i] = 0.7 + degree[i] * 0.2 + (i === hub ? 0.7 : 0);
    index[i] = i;
    const c = linear(i === hub ? [1.0, 0.757, 0.467] : tints[i % tints.length]);
    const light = i === hub ? 2.2 : 1.35;
    color.set([c[0] * light, c[1] * light, c[2] * light], i * 3);
  });
  const starGeometry = new THREE.BufferGeometry();
  starGeometry.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  starGeometry.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
  starGeometry.setAttribute('aIndex', new THREE.BufferAttribute(index, 1));
  const starHot = new THREE.BufferAttribute(hot, 1).setUsage(THREE.DynamicDrawUsage);
  starGeometry.setAttribute('aHot', starHot);
  starGeometry.setAttribute('aColor', new THREE.BufferAttribute(color, 3));
  const shared = {
    uAlpha: { value: 0 },
    uReveal: { value: 0 },
    uTime: { value: 0 },
    uPixelRatio: { value: 1 },
  };
  const stars = new THREE.Points(starGeometry, new THREE.ShaderMaterial({
    uniforms: { ...shared, uCount: { value: n } },
    vertexShader: starVertex, fragmentShader: starFragment,
    transparent: true, depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending,
  }));
  stars.frustumCulled = false;
  stars.renderOrder = 3;

  // Link ribbons, four vertices per link.
  const e = links.length;
  const aStart = new Float32Array(e * 12), aEnd = new Float32Array(e * 12);
  const aSide = new Float32Array(e * 4), aProg = new Float32Array(e * 4), aEdge = new Float32Array(e * 4);
  const edgeHot = new Float32Array(e * 4);
  const indices = [];
  links.forEach(([a, b], k) => {
    for (let v = 0; v < 4; v++) {
      const at = k * 4 + v;
      aStart.set([positions[a].x, positions[a].y, positions[a].z], at * 3);
      aEnd.set([positions[b].x, positions[b].y, positions[b].z], at * 3);
      aProg[at] = v < 2 ? 0 : 1;
      aSide[at] = v % 2 === 0 ? -1 : 1;
      aEdge[at] = k;
    }
    const o = k * 4;
    indices.push(o, o + 1, o + 2, o + 2, o + 1, o + 3);
  });
  const ribbonGeometry = new THREE.BufferGeometry();
  ribbonGeometry.setAttribute('position', new THREE.BufferAttribute(aStart.slice(), 3));
  ribbonGeometry.setAttribute('aStart', new THREE.BufferAttribute(aStart, 3));
  ribbonGeometry.setAttribute('aEnd', new THREE.BufferAttribute(aEnd, 3));
  ribbonGeometry.setAttribute('aSide', new THREE.BufferAttribute(aSide, 1));
  ribbonGeometry.setAttribute('aProg', new THREE.BufferAttribute(aProg, 1));
  ribbonGeometry.setAttribute('aEdge', new THREE.BufferAttribute(aEdge, 1));
  const ribbonHot = new THREE.BufferAttribute(edgeHot, 1).setUsage(THREE.DynamicDrawUsage);
  ribbonGeometry.setAttribute('aHot', ribbonHot);
  ribbonGeometry.setIndex(indices);
  const ribbonUniforms = {
    ...shared,
    uEdges: { value: e },
    uResolution: { value: new THREE.Vector2(1, 1) },
    uWidth: { value: 1.1 },
    uCream: { value: new THREE.Color('#efe6d4') },
    uGold: { value: new THREE.Color('#ffc177') },
  };
  const ribbons = new THREE.Mesh(ribbonGeometry, new THREE.ShaderMaterial({
    uniforms: ribbonUniforms, vertexShader: ribbonVertex, fragmentShader: ribbonFragment,
    transparent: true, depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
  }));
  ribbons.frustumCulled = false;
  ribbons.renderOrder = 2;

  group.add(ribbons, stars);

  // DOM labels.
  const labelEls = Array.from({ length: n }, (_, i) => {
    const el = document.createElement('span');
    el.className = 'star-label' + (i === hub ? ' is-hub' : '') + ' side-' + placement[i][2];
    labelsEl.appendChild(el);
    return el;
  });
  // Titles and the card's wording come from the active locale. Label widths are measured once
  // per language so labels can be kept inside the viewport without reading layout every frame.
  let locale = null;
  const labelWidths = new Float32Array(n);
  const measureLabels = () => labelEls.forEach((el, i) => { labelWidths[i] = el.offsetWidth; });
  const setLocale = next => {
    locale = next;
    labelEls.forEach((el, i) => { el.textContent = locale.notes[i].title; });
    measureLabels();
    if (hovered >= 0) fillCard(hovered);
  };
  document.fonts?.ready.then(measureLabels);

  const screen = new Float32Array(n * 2);
  const projected = new THREE.Vector3();
  let hovered = -1;
  let userHoverAt = -1e9;
  let autoPick = -1;
  let cardWidth = 250;

  function fillCard(i) {
    if (!locale) return;
    const note = locale.notes[i];
    const linked = neighbours[i].map(j => locale.notes[j].title);
    const label = locale.ui.cardLinked(linked.length);
    const tags = note.tags.map(t => '#' + t).join(' ');
    cardEl.innerHTML =
      `<div class="nc-path">${escape(note.path)}</div>` +
      `<div class="nc-title">${escape(note.title)}</div>` +
      `<div class="nc-meta">${label} · ${escape(tags)}</div>` +
      `<ul class="nc-links">${linked.slice(0, 5).map(t => `<li>${escape(t)}</li>`).join('')}</ul>`;
    cardWidth = cardEl.offsetWidth || 250;
  }

  function setHover(i) {
    if (i === hovered) return;
    hovered = i;
    hot.fill(0);
    edgeHot.fill(0);
    if (i >= 0) {
      hot[i] = 1;
      neighbours[i].forEach(j => { hot[j] = 0.55; });
      links.forEach(([a, b], k) => { if (a === i || b === i) edgeHot.fill(1, k * 4, k * 4 + 4); });
      fillCard(i);
    }
    starHot.needsUpdate = true;
    ribbonHot.needsUpdate = true;
  }

  return {
    group,
    setLocale,
    /** Index of the star under a screen point, or -1. */
    pick(x, y, alpha) {
      if (alpha < 0.45) return -1;
      let best = -1, bestDistance = 34 * 34;
      for (let i = 0; i < n; i++) {
        const dx = screen[i * 2] - x, dy = screen[i * 2 + 1] - y;
        const dist = dx * dx + dy * dy;
        if (dist < bestDistance) { bestDistance = dist; best = i; }
      }
      return best;
    },
    hover(i, time) {
      if (i >= 0) userHoverAt = time;
      if (i >= 0 || time - userHoverAt < 1.2) setHover(i);
    },
    update({ camera, width, height, time, alpha, reveal, pixelRatio, drawWidth, drawHeight, showCardOnAuto, scale = 1 }) {
      group.scale.setScalar(scale);
      shared.uAlpha.value = alpha;
      shared.uReveal.value = reveal;
      shared.uTime.value = time;
      shared.uPixelRatio.value = pixelRatio;
      ribbonUniforms.uResolution.value.set(drawWidth, drawHeight);
      ribbonUniforms.uWidth.value = 1.25 * pixelRatio;
      const visible = alpha > 0.003;
      group.visible = visible;
      labelsEl.style.visibility = visible ? 'visible' : 'hidden';
      if (!visible) {
        cardEl.classList.remove('is-on');
        if (hovered >= 0) setHover(-1);
        return;
      }

      // Without a pointer on a star, walk slowly through the brightest ones.
      const auto = time - userHoverAt > 3.2 && alpha > 0.6 && reveal > 0.85;
      if (auto) {
        const next = majors[Math.floor(time / 2.8) % majors.length];
        if (next !== autoPick || hovered !== next) { autoPick = next; setHover(next); }
      } else autoPick = -1;

      group.updateMatrixWorld();
      for (let i = 0; i < n; i++) {
        projected.copy(positions[i]).applyMatrix4(group.matrixWorld).project(camera);
        const x = (projected.x * 0.5 + 0.5) * width;
        const y = (-projected.y * 0.5 + 0.5) * height;
        const behind = projected.z > 1;
        screen[i * 2] = behind ? -1e5 : x;
        screen[i * 2 + 1] = behind ? -1e5 : y;
        const start = (i / n) * 0.5;
        const appear = clamp((reveal - start) / 0.3);
        const isMajor = majors.includes(i);
        const lit = hovered === i ? 1 : hovered >= 0 ? (hot[i] > 0 || i === hub ? 0.85 : 0) : isMajor ? 0.8 : 0;
        const el = labelEls[i];
        el.style.opacity = String(alpha * appear * lit);
        const side = placement[i][2];
        const w = labelWidths[i];
        const lx = side === 'r' ? x + 12 : side === 'l' ? x - 12 - w : x - w / 2;
        const ly = side === 't' ? y - 25 : side === 'b' ? y + 11 : y - 7;
        const left = clamp(lx, 10, Math.max(10, width - 10 - w));
        el.style.transform = 'translate3d(' + left.toFixed(1) + 'px, ' + ly.toFixed(1) + 'px, 0)';
        el.classList.toggle('is-hot', hovered === i);
      }

      const showCard = hovered >= 0 && alpha > 0.5 && (autoPick < 0 || showCardOnAuto);
      if (showCard) {
        // Dock the card under the constellation so it never hides the stars it describes.
        let minX = Infinity, maxX = -Infinity, maxY = -Infinity, minY = Infinity;
        for (let i = 0; i < n; i++) {
          const x = screen[i * 2], y = screen[i * 2 + 1];
          if (x < -1e4) continue;
          minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y);
        }
        const cardHeight = cardEl.offsetHeight || 150;
        const left = clamp((minX + maxX) / 2 - cardWidth / 2, 16, width - cardWidth - 16);
        const below = maxY + 34;
        const top = below + cardHeight < height - 16 ? below : Math.max(80, minY - cardHeight - 34);
        cardEl.style.transform = `translate3d(${left.toFixed(1)}px, ${top.toFixed(1)}px, 0)`;
      }
      cardEl.classList.toggle('is-on', showCard);
    },
  };
}

function escape(text) {
  return text.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
}
