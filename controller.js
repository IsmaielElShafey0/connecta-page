// The controller drawn over the picture while a game is in front (from
// 0.9.0): a stick that sits down wherever the left thumb lands, buttons on
// the right and along the top, and an area that looks around. Its parts
// only draw. The layer under them takes every touch, several at once, works
// out which part each is for, and keeps them all from the trackpad gestures
// beneath it (gestures.js). What the controls amount to goes to pad.js.
//
// Positions are worked out here, not in the style sheet, because the touch
// areas reach past the drawn shapes and the stick zone is what is left over.

import { BIT, neutral } from './pad.js';

const RADIUS = 70;         // CSS px at size 1: how far the stick goes
const FOLLOW = 1.5;        // the stick's base follows a thumb further out than this many radii
const DEAD = 0.05;         // of the stick's reach, taken as centred
const SPRINT = 0.92;       // keys mode: a stick pushed this far sprints, in games that do
const REACH = 12;          // CSS px at size 1: a touch this far outside a button still presses it
const SLOP = 10;           // CSS px a tap may wander
const TAP_MS = 300;
const LOOK_GAIN = 2.5;     // laptop pixels for each CSS px of the look area, at speed 1
const LOOK_FULL = 1.5;     // CSS px a ms: a swipe this fast pushes the right stick all the way
const LOOK_LEAST = 0.02;   // slower than this is a finger at rest
const LOOK_FLOOR = 0.2;    // the right stick starts here: games ignore less
const LOOK_SLOWEST = 0.01; // how fast looking around goes, at least and at most (from 0.9.1)
const LOOK_MOST = 10;

// The buttons, in the order they are drawn. `pill`: a rounded bar, not a circle.
const BUTTONS = ['lt', 'lb', 'l3', 'rt', 'rb', 'r3', 'back', 'start', 'y', 'x', 'b', 'a'];
const PILL = new Set(['lt', 'lb', 'rt', 'rb', 'back', 'start']);
const ARMS = ['up', 'down', 'left', 'right'];
const PAD_NAMES = { a: 'A', b: 'B', x: 'X', y: 'Y', lb: 'LB', rb: 'RB', lt: 'LT', rt: 'RT', l3: 'L3', r3: 'R3', back: 'Back', start: 'Start' };

// Short names of the keys a button can stand for, to fit on it.
const SHORT = {
  space: 'Space', shift: 'Shift', ctrl: 'Ctrl', alt: 'Alt', tab: 'Tab', esc: 'Esc', enter: 'Enter',
  mouse1: 'Click', mouse2: 'R click', mouse3: 'M click', mouse4: 'M4', mouse5: 'M5', wheelup: 'Wheel ↑', wheeldown: 'Wheel ↓',
  up: '↑', down: '↓', left: '←', right: '→',
};

/** How a key's name shows on a button. */
export function keyLabel(key) {
  const name = String(key || '');
  if (SHORT[name]) return SHORT[name];
  if (/^f\d{1,2}$/.test(name)) return name.toUpperCase();
  return name.length === 1 ? name.toUpperCase() : name.charAt(0).toUpperCase() + name.slice(1);
}

const CHEVRON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 14.5l5-5 5 5"/></svg>';

export class Controller {
  /**
   * @param {object} with_
   * @param {HTMLElement} with_.root  the layer over the picture
   * @param {import('./pad.js').Pad} with_.pad
   * @param {() => void} [with_.tick]                  a press, felt
   * @param {(x: number, y: number) => void} [with_.tap]  a tap that was for no control, in page pixels
   * @param {() => void} [with_.touched]               any touch at all
   */
  constructor({ root, pad, tick, tap, touched }) {
    this.root = root;
    this.pad = pad;
    this.tick = tick || (() => {});
    this.ontap = tap || (() => {});
    this.touched = touched || (() => {});
    this.onlayout = null;
    this.prefs = { size: 1, opacity: 0.4, swap: false, look: 1, lookas: 'stick', buzz: true };
    this.mode = 'pad';
    this.kind = '';
    this.shown = false;
    this.touches = new Map();
    this.rects = {};
    this.zones = { stick: null, look: null };
    this.size = { w: 0, h: 0 };
    this.off = new Set();
    this.stickOn = true;
    this.lookOn = true;
    this.sprints = false;

    // The parts, drawn only: the layer takes the touches.
    this.parts = {};
    for (const c of BUTTONS) {
      const part = document.createElement('div');
      part.className = 'gb gb-' + c + (PILL.has(c) ? ' pill' : '');
      part.innerHTML = '<b></b><small></small>';
      root.append(part);
      this.parts[c] = part;
    }
    this.dpad = document.createElement('div');
    this.dpad.className = 'gd';
    for (const arm of ARMS) {
      const part = document.createElement('i');
      part.dataset.arm = arm;
      part.innerHTML = CHEVRON + '<b></b>';
      this.dpad.append(part);
    }
    root.append(this.dpad);
    this.stick = document.createElement('div');
    this.stick.className = 'gs';
    this.stick.innerHTML = '<i class="base"></i><i class="ring"></i><i class="knob"></i><span class="tag"></span>';
    root.append(this.stick);
    this.label({ mode: 'pad' });

    root.addEventListener('pointerdown', (e) => this.down(e));
    root.addEventListener('pointermove', (e) => this.move(e));
    root.addEventListener('pointerup', (e) => this.up(e, false));
    root.addEventListener('pointercancel', (e) => this.up(e, true));
    // Capture taken away while a finger is still down (the layer was hidden,
    // say): that finger lets go of what it held.
    root.addEventListener('lostpointercapture', (e) => this.up(e, true));
    root.addEventListener('contextmenu', (e) => e.preventDefault());
    new ResizeObserver(() => this.layout()).observe(root);
  }

  // ------------------------------------------------------------- settings

  setPrefs(prefs) {
    this.prefs = { ...this.prefs, ...prefs };
    this.root.style.setProperty('--idle', String(Math.min(1, Math.max(0.05, Number(this.prefs.opacity) || 0.4))));
    this.root.style.setProperty('--s', String(this.scale));
    this.layout();
  }

  get scale() {
    return Math.min(1.6, Math.max(0.6, Number(this.prefs.size) || 1));
  }

  /**
   * What each button says. In controller mode the controller's own names;
   * in keys mode the key it presses, large, and what that key is thought to
   * do in the game, small. A control given no key is not drawn.
   */
  label({ mode = 'pad', keys = {}, labels = {}, kind = '' } = {}) {
    this.mode = mode;
    this.kind = kind;
    const keyed = mode === 'keys';
    keys = keys || {};
    labels = labels || {};
    this.off = new Set();
    for (const c of BUTTONS) {
      const part = this.parts[c];
      const key = keys[c];
      const big = keyed && key != null ? keyLabel(key) : PAD_NAMES[c];
      if (keyed && key === '') this.off.add(c);
      part.querySelector('b').textContent = big;
      part.querySelector('small').textContent = keyed ? String(labels[c] || '') : '';
      part.classList.toggle('long', big.length > 3);
      part.classList.toggle('longer', big.length > 5);
      part.hidden = this.off.has(c);
    }
    let arms = 0;
    for (const part of this.dpad.children) {
      const key = keys[part.dataset.arm];
      part.querySelector('b').textContent = keyed && key ? keyLabel(key) : '';
      part.classList.toggle('keyed', !!(keyed && key));
      if (!(keyed && key === '')) arms++;
    }
    if (!arms) this.off.add('dpad');
    this.dpad.hidden = !arms;
    const ls = keyed ? String(keys.ls || 'wasd') : 'stick';
    const rs = keyed ? String(keys.rs || 'mouse') : 'stick';
    this.stickOn = ls !== 'none';
    this.lookOn = rs !== 'none';
    this.stick.hidden = !this.stickOn;
    this.stick.querySelector('.tag').textContent = ls === 'wasd' ? 'WASD' : ls === 'arrows' ? 'Arrows' : ls === 'ad' ? 'A D' : '';
    // As src/game/kind.rs has it: these kinds run with the stick pushed to its edge.
    this.sprints = keyed && (kind === 'shooter' || kind === 'third-person' || kind === 'action');
    this.stick.classList.toggle('sprints', this.sprints);
    this.root.dataset.mode = mode;
    this.draw();
  }

  /** Shows or hides the layer. Hiding lets go of everything it held. */
  setShown(on) {
    this.shown = on;
    if (!on) this.drop();
    else this.layout();
  }

  /** Lets go of every touch, with no line for it: the caller sends the state after. */
  drop() {
    for (const t of this.touches.values()) clearTimeout(t.still);
    this.touches.clear();
    this.pad.setTouch(neutral(), true);
    this.draw();
  }

  /** Where the stick sits down, in page pixels, for Android to keep its edge gestures out of. */
  guardRects() {
    const zone = this.zones.stick;
    if (!this.shown || !this.stickOn || !zone) return [];
    const box = this.root.getBoundingClientRect();
    if (!box.width) return [];
    const r = { x: Math.round(box.left + zone.x), y: Math.round(box.top + zone.y), w: Math.round(zone.w), h: Math.round(zone.h) };
    return [{ ...r, left: r.x, top: r.y, right: r.x + r.w, bottom: r.y + r.h }];
  }

  // --------------------------------------------------------------- layout

  layout() {
    const box = this.root.getBoundingClientRect();
    const W = box.width, H = box.height;
    if (!W || !H) return;
    this.size = { w: W, h: H };
    const style = getComputedStyle(this.root);
    let [pl, pr] = [parseFloat(style.paddingLeft) || 0, parseFloat(style.paddingRight) || 0];
    const [pt, pb] = [parseFloat(style.paddingTop) || 0, parseFloat(style.paddingBottom) || 0];
    const swap = !!this.prefs.swap;
    // Laid out for the stick on the left, then turned over if it is to be on the right.
    if (swap) [pl, pr] = [pr, pl];
    const s = this.scale;
    const u = (n) => n * s;
    const rects = {};
    const put = (c, x, y, w, h) => { rects[c] = { x, y, w, h, round: !PILL.has(c) && c !== 'dpad' }; };

    // Triggers and bumpers in the top corners, the small stick buttons beside the bumpers.
    const tw = u(84), th = u(40), bh = u(36), gap = u(8), small = u(38);
    put('lt', pl, pt, tw, th);
    put('lb', pl, pt + th + gap, tw, bh);
    put('l3', pl + tw + gap, pt + th + gap + (bh - small) / 2, small, small);
    put('rt', W - pr - tw, pt, tw, th);
    put('rb', W - pr - tw, pt + th + gap, tw, bh);
    put('r3', W - pr - tw - gap - small, pt + th + gap + (bh - small) / 2, small, small);
    // Back and Start small, either side of the tools at the top centre.
    const sw = u(50), sh = u(30);
    put('back', W / 2 - u(60) - sw, pt + u(4), sw, sh);
    put('start', W / 2 + u(60), pt + u(4), sw, sh);
    // A, B, X and Y as a diamond in the lower right.
    const d = u(62), c = d * 0.8;
    const cx = W - pr - c - d / 2 - u(6), cy = H - pb - c - d / 2 - u(6);
    put('a', cx - d / 2, cy + c - d / 2, d, d);
    put('b', cx + c - d / 2, cy - d / 2, d, d);
    put('x', cx - c - d / 2, cy - d / 2, d, d);
    put('y', cx - d / 2, cy - c - d / 2, d, d);
    // The d-pad low, just left of the middle.
    const arm = u(40), cross = arm * 3;
    put('dpad', W / 2 - u(24) - cross, H - pb - cross - u(6), cross, cross);

    const zones = {
      stick: { x: 0, y: 0, w: W * 0.4, h: H },
      look: { x: W / 2, y: 0, w: W / 2, h: H },
    };
    // The stick waits here until a thumb comes down somewhere else.
    this.home = { x: Math.max(pl + u(RADIUS) + u(16), W * 0.2), y: H * 0.66 };
    if (swap) {
      const flip = (r) => { r.x = W - r.x - r.w; };
      Object.values(rects).forEach(flip);
      Object.values(zones).forEach(flip);
      this.home.x = W - this.home.x;
    }
    this.rects = rects;
    this.zones = zones;

    for (const name of BUTTONS) {
      const r = rects[name];
      const part = this.parts[name];
      part.style.width = r.w + 'px';
      part.style.height = r.h + 'px';
      part.style.transform = `translate(${r.x}px, ${r.y}px)`;
    }
    const pad = rects.dpad;
    this.dpad.style.width = this.dpad.style.height = pad.w + 'px';
    this.dpad.style.transform = `translate(${pad.x}px, ${pad.y}px)`;
    this.draw();
    if (this.onlayout) this.onlayout();
  }

  /** Which control a point is for: a button (the nearest within reach), else a zone. */
  hit(x, y) {
    let best = null, bestGap = Infinity;
    const reach = REACH * this.scale;
    for (const [c, r] of Object.entries(this.rects)) {
      if (this.off.has(c)) continue;
      let gap;
      if (r.round) {
        gap = Math.hypot(x - (r.x + r.w / 2), y - (r.y + r.h / 2)) - r.w / 2;
      } else {
        const dx = Math.max(r.x - x, 0, x - (r.x + r.w)), dy = Math.max(r.y - y, 0, y - (r.y + r.h));
        gap = Math.hypot(dx, dy);
      }
      if (gap <= reach && gap < bestGap) {
        best = c;
        bestGap = gap;
      }
    }
    if (best) return best === 'dpad' ? { kind: 'dpad' } : { kind: 'button', c: best };
    const inside = (z) => z && x >= z.x && x < z.x + z.w && y >= z.y && y < z.y + z.h;
    const sticking = [...this.touches.values()].some((t) => t.kind === 'stick');
    if (this.stickOn && !sticking && inside(this.zones.stick)) return { kind: 'stick' };
    if (this.lookOn && inside(this.zones.look)) return { kind: 'look' };
    return { kind: 'free' };
  }

  /** The d-pad's directions under a point: straight within 30 degrees of an arm, both arms between. */
  arms(x, y) {
    const r = this.rects.dpad;
    const dx = x - (r.x + r.w / 2), dy = y - (r.y + r.h / 2);
    if (Math.hypot(dx, dy) < r.w * 0.1) return 0;
    const deg = ((Math.atan2(-dy, dx) * 180) / Math.PI + 360) % 360;
    const near = (to) => {
      let gap = Math.abs(deg - to) % 360;
      if (gap > 180) gap = 360 - gap;
      return gap < 60;
    };
    let bits = 0;
    if (near(0)) bits |= BIT.right;
    if (near(90)) bits |= BIT.up;
    if (near(180)) bits |= BIT.left;
    if (near(270)) bits |= BIT.down;
    return bits;
  }

  // ------------------------------------------------------------- touches

  spot(e) {
    const box = this.root.getBoundingClientRect();
    return { x: e.clientX - box.left, y: e.clientY - box.top };
  }

  down(e) {
    e.stopPropagation();
    e.preventDefault();
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    this.touched();
    try { this.root.setPointerCapture(e.pointerId); } catch (_) {}
    const { x, y } = this.spot(e);
    const now = performance.now();
    const hit = this.hit(x, y);
    const t = { kind: hit.kind, c: hit.c, x, y, x0: x, y0: y, t: now, t0: now, moved: 0, vx: 0, vy: 0, still: 0 };
    if (t.kind === 'button') this.tick();
    if (t.kind === 'dpad') {
      t.bits = this.arms(x, y);
      if (t.bits) this.tick();
    }
    if (t.kind === 'stick') {
      t.bx = x;
      t.by = y;
      t.sx = t.sy = t.m = 0;
    }
    this.touches.set(e.pointerId, t);
    this.apply();
  }

  move(e) {
    e.stopPropagation();
    const t = this.touches.get(e.pointerId);
    if (!t) return;
    const { x, y } = this.spot(e);
    const now = performance.now();
    const dx = x - t.x, dy = y - t.y;
    if (!dx && !dy) return;
    t.moved += Math.hypot(dx, dy);
    if (t.kind === 'button') {
      // A thumb sliding from one button onto another moves the press with it.
      const over = this.hit(x, y);
      if (over.kind === 'button' && over.c !== t.c && Math.hypot(x - t.x0, y - t.y0) > SLOP) {
        t.c = over.c;
        this.tick();
      }
    } else if (t.kind === 'dpad') {
      const bits = this.arms(x, y);
      if (bits & ~t.bits) this.tick();
      t.bits = bits;
    } else if (t.kind === 'stick') {
      this.steer(t, x, y);
    } else if (t.kind === 'look') {
      this.lookBy(t, dx, dy, Math.max(1, now - t.t));
    }
    t.x = x;
    t.y = y;
    t.t = now;
    this.apply();
  }

  up(e, cancelled) {
    e.stopPropagation();
    const t = this.touches.get(e.pointerId);
    if (!t) return;
    this.touches.delete(e.pointerId);
    clearTimeout(t.still);
    // A short, still touch taps the laptop. In controller mode only off the
    // controls: the stick and the look area are the game's. In keys mode
    // they tap as well, for the game's menus.
    const taps = this.mode === 'keys' ? ['free', 'stick', 'look'] : ['free'];
    const tapped = !cancelled && t.moved < SLOP && performance.now() - t.t0 < TAP_MS && taps.includes(t.kind);
    this.apply();
    // Taken away rather than lifted: what is left is sent so as to arrive.
    if (cancelled) this.pad.settle();
    if (tapped) this.ontap(e.clientX, e.clientY);
  }

  /** The stick follows the thumb from where it landed, and is dragged along by one that goes too far. */
  steer(t, x, y) {
    const R = RADIUS * this.scale;
    let dx = x - t.bx, dy = y - t.by;
    let dist = Math.hypot(dx, dy);
    if (dist > R * FOLLOW) {
      const k = (dist - R * FOLLOW) / dist;
      t.bx += dx * k;
      t.by += dy * k;
      dx = x - t.bx;
      dy = y - t.by;
      dist = Math.hypot(dx, dy);
    }
    let m = Math.min(1, dist / R);
    m = m <= DEAD ? 0 : (m - DEAD) / (1 - DEAD);
    t.sx = dist ? (dx / dist) * m : 0;
    t.sy = dist ? (dy / dist) * m : 0;
    t.m = m;
  }

  /** How fast looking around goes, as set: 0.01 to 10, 1 as it comes. */
  get look() {
    const look = Number(this.prefs.look);
    return Number.isFinite(look) ? Math.min(LOOK_MOST, Math.max(LOOK_SLOWEST, look)) : 1;
  }

  /** Looking around: as the right stick, from how fast the finger goes, or as the mouse. */
  lookBy(t, dx, dy, ms) {
    const look = this.look;
    if (this.mode === 'pad' && this.prefs.lookas !== 'mouse') {
      t.vx = t.vx * 0.4 + (dx / ms) * 0.6;
      t.vy = t.vy * 0.4 + (dy / ms) * 0.6;
      // A finger that stops is a stick let go.
      clearTimeout(t.still);
      t.still = setTimeout(() => {
        t.vx = t.vy = 0;
        if ([...this.touches.values()].includes(t)) this.apply();
      }, 60);
      return;
    }
    const speed = Math.hypot(dx, dy) / ms;
    const gain = LOOK_GAIN * look * (1 + Math.min(1.2, speed * 0.6));
    this.pad.look(dx * gain, dy * gain);
  }

  /**
   * The right stick as the look area moves it. A finger at rest is a stick
   * let go at any speed; the speed sets how fast the finger must go to push
   * the stick all the way.
   */
  lookStick(t) {
    const look = this.look;
    const v = Math.hypot(t.vx, t.vy);
    if (v < LOOK_LEAST) return [0, 0];
    const m = LOOK_FLOOR + (1 - LOOK_FLOOR) * Math.min(1, ((v - LOOK_LEAST) * look) / LOOK_FULL);
    return [(t.vx / v) * m, (t.vy / v) * m];
  }

  /** What the touches amount to, for the pad, and drawn. */
  apply() {
    const s = neutral();
    const full = (v) => Math.max(-32768, Math.min(32767, Math.round(v * 32767)));
    for (const t of this.touches.values()) {
      if (t.kind === 'button') {
        if (t.c === 'lt') s.lt = 255;
        else if (t.c === 'rt') s.rt = 255;
        else s.b |= BIT[t.c];
      } else if (t.kind === 'dpad') {
        s.b |= t.bits;
      } else if (t.kind === 'stick') {
        s.lx = full(t.sx);
        s.ly = full(-t.sy);
      } else if (t.kind === 'look' && this.mode === 'pad' && this.prefs.lookas !== 'mouse') {
        const [rx, ry] = this.lookStick(t);
        s.rx = full(rx);
        s.ry = full(-ry);
      }
    }
    this.pad.setTouch(s);
    this.draw();
  }

  draw() {
    const held = new Set();
    let arms = 0;
    let stick = null;
    for (const t of this.touches.values()) {
      if (t.kind === 'button') held.add(t.c);
      else if (t.kind === 'dpad') arms |= t.bits;
      else if (t.kind === 'stick') stick = t;
    }
    for (const c of BUTTONS) this.parts[c].classList.toggle('on', held.has(c));
    for (const part of this.dpad.children) part.classList.toggle('on', !!(arms & BIT[part.dataset.arm]));
    this.dpad.classList.toggle('on', !!arms);
    const R = RADIUS * this.scale;
    const home = this.home || { x: 0, y: 0 };
    const bx = stick ? stick.bx : home.x, by = stick ? stick.by : home.y;
    const kx = stick ? bx + stick.sx * R : bx, ky = stick ? by + stick.sy * R : by;
    const [base, ring, knob, tag] = this.stick.children;
    base.style.transform = ring.style.transform = `translate(${bx - R}px, ${by - R}px)`;
    knob.style.transform = `translate(${kx - R * 0.42}px, ${ky - R * 0.42}px)`;
    tag.style.transform = `translate(calc(${bx}px - 50%), ${by + R + 6}px)`;
    this.stick.classList.toggle('on', !!stick);
    this.stick.classList.toggle('sprint', !!(stick && this.sprints && stick.m >= SPRINT));
  }
}
