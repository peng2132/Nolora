import { useEffect, useRef, type CSSProperties } from 'react';
import { createRoot } from 'react-dom/client';
import { t } from './i18n';
import './intro.css';

/**
 * The intro shown on the first launch after installing (main.tsx decides when). A caret writes the
 * N of the icon as one strip of paper unfolding, then hops up to become its dot; the stage then
 * shrinks into the icon of the welcome screen underneath, so the app is simply there when it ends.
 * The choreography is CSS (intro.css); this file only skips it and hands the stage over.
 */

/** Where the tile sits in the icon artwork (src-tauri/icons/icon.png, 512 units square); intro.css gives the field its shape. */
const art = { size: 512, x: 34, y: 40, width: 443, height: 438 };
const landing: KeyframeAnimationOptions = { duration: 720, easing: 'cubic-bezier(0.7, 0, 0.2, 1)', fill: 'forwards' };

// Notes as stars and their links, in a 1600 × 1000 sky that keeps clear of the mark: x, y, radius, opacity.
const stars = [
  [232, 300, 3, 0.6], [352, 214, 2.2, 0.42], [438, 372, 3.4, 0.7], [300, 492, 2.4, 0.5], [168, 612, 2, 0.4],
  [408, 668, 3, 0.56], [96, 420, 1.8, 0.34], [1168, 250, 3.2, 0.66], [1296, 332, 2.2, 0.46], [1408, 226, 2.6, 0.5],
  [1232, 486, 2.4, 0.52], [1420, 560, 3.2, 0.62], [1284, 700, 2.2, 0.42], [1512, 400, 1.8, 0.34], [640, 128, 2, 0.36],
  [960, 96, 2.4, 0.42], [560, 880, 2.2, 0.38], [1020, 902, 2.6, 0.44], [790, 150, 1.6, 0.3], [1120, 820, 1.8, 0.32],
  [470, 790, 1.6, 0.3],
] as const;
const links = [[0, 1], [1, 2], [2, 3], [3, 4], [3, 5], [7, 8], [8, 9], [8, 10], [10, 11], [10, 12]] as const;
const delay = (ms: number) => ({ '--d': ms + 'ms' }) as CSSProperties;

function Intro({ onDone }: { onDone: () => void }) {
  const stage = useRef<HTMLDivElement>(null);
  const leave = useRef(() => {});

  useEffect(() => {
    const root = stage.current!;
    const page = document.documentElement;
    const part = (name: string) => root.querySelector<HTMLElement>('.intro-' + name)!;
    const timers: number[] = [];
    let leaving = false;
    let done = false;

    const finish = () => {
      if (done) return;
      done = true;
      onDone();
    };
    const fadeOut = (element: Element, duration: number) =>
      element.animate({ opacity: 0 }, { duration, easing: 'ease-out', fill: 'forwards' });

    /** The stage shrinks into the icon tile of the welcome screen, carrying the mark onto the icon's own. */
    function land(icon: DOMRect) {
      const unit = icon.width / art.size;
      const tile = new DOMRect(icon.left + art.x * unit, icon.top + art.y * unit, art.width * unit, art.height * unit);
      // Only transforms move, so the compositor carries the landing while the app underneath starts up.
      const settle = (element: HTMLElement, onto: DOMRect) => {
        const from = element.getBoundingClientRect();
        const x = onto.left + onto.width / 2 - from.left - from.width / 2;
        const y = onto.top + onto.height / 2 - from.top - from.height / 2;
        return element.animate({ transform: ['none', `translate(${x}px, ${y}px) scale(${onto.width / from.width})`] }, landing);
      };
      settle(part('field'), tile);
      const landed = settle(part('mark'), icon);
      page.dataset.intro = 'handoff';
      return landed.finished.then(() => {
        // The real icon now sits exactly under the drawn one, so the stage can let go of it.
        page.dataset.intro = 'landed';
        return fadeOut(root, 180).finished;
      });
    }

    leave.current = () => {
      if (leaving) return;
      leaving = true;
      // Wherever the timeline is, the mark finishes drawing itself on the way out.
      for (const animation of root.getAnimations({ subtree: true })) animation.playbackRate = 8;
      for (const name of ['sky', 'word', 'skip', 'halo']) fadeOut(part(name), 160);
      part('skip').style.pointerEvents = 'none';
      const icon = document.querySelector('.library-welcome-content > img')?.getBoundingClientRect();
      const reachable = icon && icon.width > 0 && icon.top >= 0 && icon.left >= 0 && icon.bottom <= innerHeight && icon.right <= innerWidth;
      // A stalled animation must never leave the app covered.
      timers.push(window.setTimeout(finish, 1600));
      let exit: Promise<unknown>;
      if (reachable) exit = land(icon);
      else {
        delete page.dataset.intro;
        exit = root.animate({ opacity: [1, 0], scale: [1, 1.04] }, { duration: 420, easing: 'ease-out', fill: 'forwards' }).finished;
      }
      exit.then(finish, finish);
    };

    const onEnd = (event: AnimationEvent) => {
      if (event.target === root && event.animationName === 'nolora-intro-run') leave.current();
    };
    // Any key skips, and is not passed on to the button waiting under the stage. Shortcuts still reach the app.
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey || ['Shift', 'CapsLock', 'Meta', 'Control', 'Alt'].includes(event.key)) return;
      event.preventDefault();
      event.stopPropagation();
      leave.current();
    };
    root.addEventListener('animationend', onEnd);
    window.addEventListener('keydown', onKey, true);
    timers.push(window.setTimeout(() => leave.current(), 6000));
    return () => {
      root.removeEventListener('animationend', onEnd);
      window.removeEventListener('keydown', onKey, true);
      timers.forEach(timer => window.clearTimeout(timer));
    };
  }, [onDone]);

  // A click anywhere skips; it keeps the focus on the button underneath, and the top strip still drags the window.
  return <div className="intro" ref={stage} onMouseDown={event => event.preventDefault()}
    onClick={event => { if (!(event.target as Element).closest('.intro-drag')) leave.current(); }}>
    <div className="intro-field" />
    <div className="intro-sky" aria-hidden="true">
      <div className="intro-glow" />
      <svg viewBox="0 0 1600 1000" preserveAspectRatio="xMidYMid slice">
        {links.map(([from, to], index) => <path key={index} className="intro-link" pathLength={1} style={delay(1150 + index * 110)}
          d={`M${stars[from][0]} ${stars[from][1]}L${stars[to][0]} ${stars[to][1]}`} />)}
        {stars.map(([x, y, radius, opacity], index) => <circle key={index} className="intro-star" cx={x} cy={y} r={radius}
          style={{ ...delay(180 + (index * 7 % stars.length) * 60), '--o': opacity } as CSSProperties} />)}
      </svg>
    </div>
    <div className="intro-drag" data-tauri-drag-region />
    <div className="intro-mark" aria-hidden="true">
      <i className="intro-halo" />
      <i className="intro-panel intro-fold" />
      <i className="intro-panel intro-stem" />
      <i className="intro-panel intro-rise"><i className="intro-rise-body" /><i className="intro-corner" /></i>
      <i className="intro-caret-x"><i className="intro-caret-y">
        <i className="intro-ring" /><i className="intro-caret" />
      </i></i>
    </div>
    <div className="intro-word" aria-hidden="true">
      {[...'Nolora'].map((letter, index) => <span key={index} style={{ '--i': index } as CSSProperties}>{letter}</span>)}
    </div>
    <button type="button" className="intro-skip">{t('intro.skip')}</button>
  </div>;
}

/** Plays the intro over the app, from a root of its own so that neither depends on the other rendering. */
export function playIntro() {
  const page = document.documentElement;
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  page.dataset.intro = 'play';
  root.render(<Intro onDone={() => {
    root.unmount();
    host.remove();
    // The welcome text is still settling in; its animation ends with the attribute.
    window.setTimeout(() => { delete page.dataset.intro; }, 600);
  }} />);
}
