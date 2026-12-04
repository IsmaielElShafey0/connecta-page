// A controller paired to the phone, working the laptop's pointer (from
// 0.9.1). While the person works a game's menu with the pointer (app.js),
// the game hears nothing from this phone, and the controller does this:
//
//   left stick     moves the pointer, slowly near the middle, fast at the edge
//   right stick    scrolls
//   A or RT        the left button: a press clicks, held it drags
//   X or LT        a right click
//   Y              Enter
//   B or Start     Esc
//   d-pad          the arrow keys, again and again while held
//
// Its own button (PlayStation, Xbox) goes back to the game (pad.js, app.js).

import { BIT } from './pad.js';

const DEAD = 0.2;            // of a stick's reach: a thumb at rest, or a stick that does not quite centre
const CROSS_MS = 1100;       // the pointer crosses the laptop's screen in this long, the stick pushed all the way
const WHEEL_A_SECOND = 1800; // wheel units, the right stick pushed all the way (120 is one notch)
const PULLED = 128;          // a trigger pulled this far is held
const REPEAT_AFTER = 400;    // ms before a held arrow repeats
const REPEAT_EVERY = 90;     // ms between repeats
// The triggers as buttons, beside XInput's.
const LT_HELD = 0x10000, RT_HELD = 0x20000;
const LEFT_BUTTON = BIT.a | RT_HELD;
const RIGHT_BUTTON = BIT.x | LT_HELD;
const ARROWS = [[BIT.up, 'up'], [BIT.down, 'down'], [BIT.left, 'left'], [BIT.right, 'right']];

/** How far a stick is pushed past its dead middle, on a curve for fine moves: -1 to 1 each way, up as plus. */
export function push(x, y) {
  const m = Math.min(1, Math.hypot(x, y) / 32767);
  if (m <= DEAD) return [0, 0];
  const k = ((m - DEAD) / (1 - DEAD)) ** 2 / m;
  return [(x / 32767) * k, (y / 32767) * k];
}

/** The buttons held, the triggers among them. */
function held(s) {
  return s ? s.b | (s.lt >= PULLED ? LT_HELD : 0) | (s.rt >= PULLED ? RT_HELD : 0) : 0;
}

export class PadPointer {
  /**
   * @param {object} with_
   * @param {import('./pointer.js').Pointer} with_.pointer
   * @param {import('./view.js').View} with_.view
   * @param {(name: string) => void} with_.key  presses a named key on the laptop
   */
  constructor({ pointer, view, key }) {
    this.pointer = pointer;
    this.view = view;
    this.key = key;
    this.on = false;
    this.s = null;
    this.b = 0;
    // The arrow held down, and when it goes again.
    this.arrow = 0;
    this.next = 0;
    this.at = 0;
    this.frame = 0;
  }

  /** Starts or stops. `state`: the controller as it stands now, whose held buttons are no presses. */
  setOn(on, state) {
    if (on === this.on) return;
    this.on = on;
    this.arrow = 0;
    if (on) {
      this.s = state || null;
      this.b = held(this.s);
      this.at = performance.now();
      this.frame = requestAnimationFrame((t) => this.step(t));
      return;
    }
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.s = null;
    this.b = 0;
    this.pointer.lift();
  }

  /** The controller's state, each time it changes. */
  feed(state) {
    if (!this.on) return;
    this.s = state;
    const was = this.b;
    const b = (this.b = held(state));
    const down = b & ~was;
    if (b & LEFT_BUTTON && !(was & LEFT_BUTTON)) this.pointer.press();
    else if (!(b & LEFT_BUTTON) && was & LEFT_BUTTON) this.pointer.lift();
    if (down & RIGHT_BUTTON && !(was & RIGHT_BUTTON)) this.pointer.click('r');
    if (down & BIT.y) this.key('enter');
    if (down & (BIT.b | BIT.start)) this.key('esc');
    for (const [bit, name] of ARROWS) {
      if (!(down & bit)) continue;
      this.key(name);
      this.arrow = bit;
      this.next = performance.now() + REPEAT_AFTER;
    }
    if (this.arrow && !(b & this.arrow)) this.arrow = 0;
  }

  /** Each frame: the sticks move the pointer and the wheel, and a held arrow goes again. */
  step(t) {
    this.frame = 0;
    if (!this.on) return;
    const ms = Math.min(50, Math.max(0, t - this.at));
    this.at = t;
    const s = this.s;
    if (s && ms) {
      const [mx, my] = push(s.lx, s.ly);
      if (mx || my) {
        const speed = this.view.screen.w / CROSS_MS;
        this.pointer.start();
        this.pointer.place(this.pointer.x + mx * speed * ms, this.pointer.y - my * speed * ms);
        this.view.follow();
      }
      // Pointer.scroll takes a finger's travel, four wheel units to the
      // pixel, and the page follows the finger: up scrolls up.
      const [wx, wy] = push(s.rx, s.ry);
      if (wx || wy) this.pointer.scroll((-wx * WHEEL_A_SECOND * ms) / 4000, (wy * WHEEL_A_SECOND * ms) / 4000);
    }
    if (this.arrow && t >= this.next) {
      const [, name] = ARROWS.find(([bit]) => bit === this.arrow);
      this.key(name);
      this.next = t + REPEAT_EVERY;
    }
    this.frame = requestAnimationFrame((next) => this.step(next));
  }
}
