// Turns raw touches on one surface into what the fingers meant: a tap, a
// long press, a drag, a two-finger slide, a pinch. The same reading serves
// the trackpad and the picture of the laptop's screen. What each gesture
// does is up to whoever listens.
//
// Handlers, all optional, positions in page pixels:
//
//   tap(fingers, x, y)          one, two or three fingers touched and lifted
//   hold(x, y)                  one finger rested without moving
//   grab(x, y) / release()      a touch right after a tap, kept down: the
//                               start and end of a drag with the button held
//   drag(dx, dy, speed, x, y)   one finger moving; speed in px per ms
//   dragEnd()
//   slide(dx, dy)               two fingers moving together
//   pinch(factor, x, y)         two fingers moving apart or together

const SLOP = 8;           // how far a finger may wander and still count as a tap, px
const TAP_MS = 280;
const HOLD_MS = 520;
const AGAIN_MS = 340;     // a touch this soon after a tap continues it
const DECIDE = 10;        // two-finger travel before choosing slide or pinch, px

export class Gestures {
  constructor(surface, handlers) {
    this.on = handlers;
    // Set by whoever takes some pointers for itself (a mouse, in desk.js):
    // those are not read here.
    this.leave = null;
    this.fingers = new Map();
    this.travel = 0;
    this.most = 0;
    this.began = 0;
    this.lastTap = 0;
    this.grabbing = false;
    this.held = false;
    this.dragged = false;
    this.holdTimer = 0;
    this.pair = null;       // two-finger state: { x, y, span, mode, moved, spread }

    surface.addEventListener('pointerdown', (e) => this.down(e, surface));
    surface.addEventListener('pointermove', (e) => this.move(e));
    surface.addEventListener('pointerup', (e) => this.up(e));
    surface.addEventListener('pointercancel', (e) => this.up(e));
    surface.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  call(name, ...args) {
    const handler = this.on[name];
    return handler ? handler(...args) : undefined;
  }

  down(e, surface) {
    if (this.leave && this.leave(e)) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    // A touch that lands on a button lying over the surface is the button's.
    // Taking it here would also take the lift of the finger, which is what
    // the button waits for.
    if (e.target instanceof Element && e.target.closest('button, a, input, textarea')) return;
    e.preventDefault();
    try { surface.setPointerCapture(e.pointerId); } catch (_) {}
    const now = performance.now();
    const x = e.clientX, y = e.clientY;

    if (this.fingers.size === 0) {
      this.began = now;
      this.travel = 0;
      this.most = 0;
      this.held = false;
      this.dragged = false;
      this.pair = null;
      if (now - this.lastTap < AGAIN_MS && this.on.grab) {
        // Move now and it is a drag. Lift at once and it was a double tap.
        this.grabbing = true;
        this.call('grab', x, y);
      } else {
        this.holdTimer = setTimeout(() => {
          if (this.fingers.size === 1 && this.travel < SLOP) {
            this.held = true;
            this.call('hold', x, y);
          }
        }, HOLD_MS);
      }
    } else {
      clearTimeout(this.holdTimer);
      if (this.grabbing && this.travel < SLOP) {
        this.grabbing = false;
        this.call('release');
      }
    }
    this.fingers.set(e.pointerId, { x, y, at: now });
    this.most = Math.max(this.most, this.fingers.size);
    if (this.fingers.size === 2) this.pair = { ...this.measure(), mode: '', moved: 0, spread: 0 };
  }

  // Where two fingers are, taken together: their middle and how far apart.
  measure() {
    const [a, b] = [...this.fingers.values()];
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, span: Math.hypot(a.x - b.x, a.y - b.y) };
  }

  move(e) {
    const finger = this.fingers.get(e.pointerId);
    if (!finger) return;
    const now = performance.now();
    const dx = e.clientX - finger.x, dy = e.clientY - finger.y;
    if (!dx && !dy) return;
    const elapsed = Math.max(1, now - finger.at);
    finger.x = e.clientX;
    finger.y = e.clientY;
    finger.at = now;

    const before = this.travel;
    this.travel += Math.hypot(dx, dy);
    if (this.travel < SLOP) return;          // may still be a tap
    clearTimeout(this.holdTimer);
    if (before < SLOP) return;               // drop the wobble that crossed the line

    if (this.fingers.size === 1 && this.most === 1) {
      if (this.held) return;
      this.dragged = true;
      this.call('drag', dx, dy, Math.hypot(dx, dy) / elapsed, finger.x, finger.y);
    } else if (this.fingers.size === 2 && this.pair) {
      const pair = this.pair;
      const next = this.measure();
      const [mx, my, grow] = [next.x - pair.x, next.y - pair.y, next.span - pair.span];
      if (!pair.mode) {
        pair.moved += Math.hypot(mx, my);
        pair.spread += grow;
        if (Math.abs(pair.spread) > DECIDE && Math.abs(pair.spread) > pair.moved) pair.mode = 'pinch';
        else if (pair.moved > DECIDE) pair.mode = 'slide';
      }
      if (pair.mode === 'pinch' && pair.span > 0) this.call('pinch', next.span / pair.span, next.x, next.y);
      else if (pair.mode === 'slide') this.call('slide', mx, my);
      Object.assign(pair, next);
    }
  }

  up(e) {
    if (!this.fingers.delete(e.pointerId)) return;
    if (this.fingers.size) {
      this.pair = null;
      return;
    }
    clearTimeout(this.holdTimer);
    const now = performance.now();
    const tapped = e.type === 'pointerup' && this.travel < SLOP && now - this.began < TAP_MS;

    if (this.dragged) this.call('dragEnd');
    if (this.grabbing) {
      // Pressing and letting go is a click, so lifting straight away makes
      // this the second click of a double click.
      this.grabbing = false;
      this.call('release');
    } else if (!this.held && tapped) {
      this.call('tap', this.most, e.clientX, e.clientY);
      if (this.most === 1) this.lastTap = now;
    }
  }
}
