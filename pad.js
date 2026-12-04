// The game controller this phone is to the laptop (from 0.9.0): one
// Xbox-shaped state made of the controls drawn on the screen (controller.js)
// and any controller paired to the phone, sent as one line that the laptop's
// src/pad.rs reads:
//
//   g<seq>,<buttons>,<lx>,<ly>,<rx>,<ry>,<lt>,<rt>,<presses>,<lookx>,<looky>
//
// `seq` rises with every line, from 1 in each session. The buttons are
// XInput's, in hex. Sticks run from -32768 to 32767 with up positive,
// triggers from 0 to 255. `presses` is 18 hex digits: digit i counts the
// presses of button bit i (0 to 15), digit 16 those of LT and digit 17 those
// of RT, each going round at 16. So a tap whose two lines were both lost on
// the way still reaches the laptop as a tap. `lookx` and `looky` add up, in
// laptop pixels, how far the look area has been swept since the session
// began, for games that look around with the mouse.
//
// Lines go loose, once, on the channel that sends nothing again (session.js):
// one that is lost is soon followed by the next. Only the state after
// something let go (everything back at rest, a touch taken away, the page put
// aside) goes numbered as well, so that nothing is ever left held on the
// laptop. Once all is at rest the next line is a second away, too long to
// wait for one that was lost.

// XInput's buttons. `guide` is the PlayStation or Xbox button of a
// controller paired to the phone (from 0.9.1): the page's own, which hands
// the controller to the laptop's pointer (app.js). It never goes in a line.
export const BIT = {
  up: 0x0001, down: 0x0002, left: 0x0004, right: 0x0008, start: 0x0010, back: 0x0020, l3: 0x0040, r3: 0x0080,
  lb: 0x0100, rb: 0x0200, guide: 0x0400, a: 0x1000, b: 0x2000, x: 0x4000, y: 0x8000,
};

// A "standard" gamepad's buttons in the Gamepad API's order, as XInput's.
// 6 and 7 are the triggers, read as how far they are pulled; 16 is the
// controller's own button in the middle.
const STANDARD = [BIT.a, BIT.b, BIT.x, BIT.y, BIT.lb, BIT.rb, 0, 0, BIT.back, BIT.start, BIT.l3, BIT.r3, BIT.up, BIT.down, BIT.left, BIT.right, BIT.guide];

const STEP = 8;              // ms: the most often a stick, a trigger or the look goes out
const AGAIN = 25;            // ms: a change of buttons goes out once more after this
const HELD_EVERY = 50;       // ms between lines while anything is off neutral
const IDLE_EVERY = 1000;     // ms between lines otherwise, while the controller is on
const STICK_STEP = 1024;     // 1/64 of a stick's range: less is not worth a line
const TRIGGER_STEP = 4;      // 1/64 of a trigger's
const PULLED = 128;          // a trigger pulled this far is a press of it
const LET_GO = 102;          // and is ready for the next once back under this
const USED_STICK = 9830;     // a stick past 0.3: a physical controller in use
const USED_TRIGGER = 77;

/** Nothing pressed, nothing pushed. */
export const neutral = () => ({ b: 0, lx: 0, ly: 0, rx: 0, ry: 0, lt: 0, rt: 0 });

const int16 = (v) => Math.max(-32768, Math.min(32767, Math.round(Number(v) || 0)));
const byte = (v) => Math.max(0, Math.min(255, Math.round(Number(v) || 0)));
const offCentre = (s) => !!(s.b || s.lx || s.ly || s.rx || s.ry || s.lt || s.rt);
const same = (a, b) => a.b === b.b && a.lx === b.lx && a.ly === b.ly && a.rx === b.rx && a.ry === b.ry && a.lt === b.lt && a.rt === b.rt;

/** Whether a physical controller's state means someone is playing with it. Its own button is not play: it may only have woken it. */
function inUse(s) {
  return !!(s.b & ~BIT.guide) || Math.hypot(s.lx, s.ly) > USED_STICK || Math.hypot(s.rx, s.ry) > USED_STICK || s.lt > USED_TRIGGER || s.rt > USED_TRIGGER;
}

/** A browser gamepad as XInput would report it. Chrome's sticks have y down. */
function fromGamepad(pad) {
  let b = 0;
  pad.buttons.forEach((button, i) => {
    if (STANDARD[i] && button && (button.pressed || button.value > 0.5)) b |= STANDARD[i];
  });
  const axis = (i) => Number(pad.axes[i]) || 0;
  const pull = (i) => (pad.buttons[i] ? Number(pad.buttons[i].value) || (pad.buttons[i].pressed ? 1 : 0) : 0);
  return {
    b,
    lx: int16(axis(0) * 32767), ly: int16(-axis(1) * 32767),
    rx: int16(axis(2) * 32767), ry: int16(-axis(3) * 32767),
    lt: byte(pull(6) * 255), rt: byte(pull(7) * 255),
  };
}

export class Pad {
  /**
   * @param {object} with_
   * @param {(line: string, loose: boolean) => boolean} with_.send  sends one line to the laptop
   * @param {object|null} [with_.shell]  the Android app's helpers, if this is the app
   * @param {boolean} [with_.inApp]      whether the page is inside the Android app
   */
  constructor({ send, shell = null, inApp = false }) {
    this.send = send;
    this.shell = shell;
    this.inApp = inApp;
    // Whether this phone is playing: its lines go to the laptop.
    this.on = false;
    // The controls on the screen, and each physical controller by
    // 'app:<id>' (the Android app's) or 'web:<index>' (the browser's).
    this.touch = neutral();
    this.pads = new Map();
    this.names = new Map();
    this.state = neutral();
    this.presses = new Array(18).fill(0);
    this.ready = [true, true];
    this.lookX = 0;
    this.lookY = 0;
    this.seq = 0;
    this.sent = null;
    this.sentAt = -1e9;
    this.soon = 0;
    this.again = 0;
    this.beat = 0;
    this.port = null;
    this.polling = 0;
    this.lastWeb = -1;
    this.guided = false;
    // What the page wants to hear of: a physical controller used
    // (key), the physical controllers come or gone, anything off neutral,
    // a controller's own button pressed, and every new state whether
    // playing or not.
    this.onused = null;
    this.onpads = null;
    this.onactive = null;
    this.onguide = null;
    this.onstate = null;
    this.listen();
  }

  /** A new session: lines are counted from 1 again, presses and look from nothing. */
  start() {
    for (const timer of ['soon', 'again', 'beat']) {
      clearTimeout(this[timer]);
      this[timer] = 0;
    }
    this.seq = 0;
    this.presses.fill(0);
    this.ready = [true, true];
    this.lookX = 0;
    this.lookY = 0;
    this.sent = null;
    this.on = false;
  }

  /** This phone starts or stops playing. Stopping leaves nothing held. */
  setOn(on) {
    if (on === this.on) return;
    if (!on) {
      this.flush({ numbered: true, still: true });
      for (const timer of ['soon', 'again', 'beat']) {
        clearTimeout(this[timer]);
        this[timer] = 0;
      }
      this.on = false;
      return;
    }
    this.on = true;
    // Presses made while not playing are not the game's.
    this.state = this.merged();
    this.ready = [this.state.lt < PULLED, this.state.rt < PULLED];
    this.flush();
  }

  /** Whether a controller is paired to this phone and in reach of the page. */
  get hasPads() {
    return this.pads.size > 0;
  }

  /** The names of the physical controllers, as their makers give them. */
  get padNames() {
    return [...this.names.values()].filter(Boolean);
  }

  /** The controls on the screen, as they stand. `quiet`: no line for it now. */
  setTouch(state, quiet = false) {
    this.touch = state;
    this.update(quiet);
  }

  /** The look area moved, by this many laptop pixels. */
  look(dx, dy) {
    this.lookX += dx;
    this.lookY += dy;
    this.update();
  }

  /** The state after something let go, numbered so that it is sure to arrive. */
  settle() {
    if (this.on) this.flush({ numbered: true });
  }

  /** Forgets what the physical controllers held, as when the page is put aside. */
  dropPads() {
    for (const key of this.pads.keys()) this.pads.set(key, neutral());
    this.update(true);
  }

  // ------------------------------------------------------------ the lines

  /**
   * Every source as one: buttons together, the stick pushed furthest, the
   * trigger pulled furthest. Without the controllers' own button, which is
   * the page's.
   */
  merged() {
    const out = { ...this.touch };
    for (const s of this.pads.values()) {
      out.b |= s.b;
      if (Math.hypot(s.lx, s.ly) > Math.hypot(out.lx, out.ly)) [out.lx, out.ly] = [s.lx, s.ly];
      if (Math.hypot(s.rx, s.ry) > Math.hypot(out.rx, out.ry)) [out.rx, out.ry] = [s.rx, s.ry];
      out.lt = Math.max(out.lt, s.lt);
      out.rt = Math.max(out.rt, s.rt);
    }
    out.b &= ~BIT.guide;
    return out;
  }

  update(quiet = false) {
    const now = this.merged();
    const guide = [...this.pads.values()].some((s) => s.b & BIT.guide);
    const guided = guide && !this.guided;
    this.guided = guide;
    if (this.on) {
      const rising = now.b & ~this.state.b;
      for (let i = 0; i < 16; i++) if (rising & (1 << i)) this.presses[i] = (this.presses[i] + 1) & 15;
      [now.lt, now.rt].forEach((pull, n) => {
        if (pull >= PULLED && this.ready[n]) {
          this.presses[16 + n] = (this.presses[16 + n] + 1) & 15;
          this.ready[n] = false;
        } else if (pull < LET_GO) {
          this.ready[n] = true;
        }
      });
      if (this.onactive && offCentre(now)) this.onactive();
    }
    this.state = now;
    if (!quiet) this.plan();
    if (this.onstate) this.onstate(now);
    if (guided && this.onguide) this.onguide();
  }

  /** Sends now, soon or not at all, by the rules at the top. */
  plan() {
    if (!this.on) return;
    const s = this.state, last = this.sent;
    // Everything let go, from the screen or a controller: sure to arrive.
    if (last && offCentre(last) && !offCentre(s)) {
      clearTimeout(this.again);
      this.again = 0;
      this.flush({ numbered: true });
      return;
    }
    if (!last || s.b !== last.b) {
      this.flush();
      clearTimeout(this.again);
      this.again = setTimeout(() => {
        this.again = 0;
        if (this.on) this.flush();
      }, AGAIN);
      return;
    }
    if (!this.moved(s, last)) return;
    const wait = STEP - (performance.now() - this.sentAt);
    if (wait <= 0) this.flush();
    else if (!this.soon) {
      this.soon = setTimeout(() => {
        this.soon = 0;
        if (this.on) this.flush();
      }, wait);
    }
  }

  /** Whether a stick, a trigger or the look has gone far enough from what was sent. */
  moved(s, last) {
    // Back at rest, or at an end, always counts: a small step there matters.
    const far = (a, b, step, ends) => a !== b && (Math.abs(a - b) >= step || a === 0 || ends.includes(a));
    return ['lx', 'ly', 'rx', 'ry'].some((k) => far(s[k], last[k], STICK_STEP, [-32768, 32767])) ||
      ['lt', 'rt'].some((k) => far(s[k], last[k], TRIGGER_STEP, [255])) ||
      Math.round(this.lookX) !== last.lookx || Math.round(this.lookY) !== last.looky;
  }

  /** The line for the state as it is (or, `still`, with nothing held). */
  line(still = false) {
    const s = still ? neutral() : this.state;
    return 'g' + this.seq + ',' + s.b.toString(16).padStart(4, '0') + ',' +
      [s.lx, s.ly, s.rx, s.ry, s.lt, s.rt].join(',') + ',' +
      this.presses.map((n) => n.toString(16)).join('') + ',' + Math.round(this.lookX) + ',' + Math.round(this.lookY);
  }

  flush({ numbered = false, still = false } = {}) {
    clearTimeout(this.soon);
    this.soon = 0;
    this.seq++;
    const s = still ? neutral() : this.state;
    this.send(this.line(still), !numbered);
    this.sent = { ...s, lookx: Math.round(this.lookX), looky: Math.round(this.lookY) };
    this.sentAt = performance.now();
    // And again before long: often while anything is held, now and then otherwise.
    clearTimeout(this.beat);
    this.beat = 0;
    if (this.on) {
      this.beat = setTimeout(() => {
        this.beat = 0;
        if (this.on) this.flush();
      }, offCentre(this.state) ? HELD_EVERY : IDLE_EVERY);
    }
  }

  // ----------------------------------------------- controllers on the phone

  listen() {
    // In the Android app (from 0.9.0) the app reads the controllers itself
    // and hands the page a port for them after each load: Android would
    // otherwise take a controller's B for Back and its home button for Home.
    // Only the app can hand one over, never another page: a message from a
    // window has that window as its source.
    addEventListener('message', (e) => {
      if (e.data !== 'connecta-pads' || !this.inApp || e.source || !e.ports || !e.ports[0]) return;
      if (this.port) try { this.port.close(); } catch (_) {}
      const port = (this.port = e.ports[0]);
      port.onmessage = (m) => { if (this.port === port) this.fromApp(m.data); };
    });
    // In a browser, the Gamepad API, which a browser gives only to a secure
    // page (the app's, or the one on the internet; not the laptop's own
    // over plain http). A controller shows there once one of its buttons is
    // pressed.
    this.browser = !!(window.isSecureContext && typeof navigator.getGamepads === 'function');
    if (!this.browser) return;
    addEventListener('gamepadconnected', (e) => {
      const pad = e.gamepad;
      if (!pad) return;
      const key = 'web:' + pad.index;
      if (!this.pads.has(key)) this.pads.set(key, neutral());
      this.names.set(key, String(pad.id || ''));
      this.lastWeb = pad.index;
      this.poll();
      if (this.onpads) this.onpads();
    });
    addEventListener('gamepaddisconnected', (e) => {
      const key = 'web:' + (e.gamepad ? e.gamepad.index : -1);
      if (!this.pads.delete(key)) return;
      this.names.delete(key);
      this.update(true);
      this.settle();
      if (this.onpads) this.onpads();
    });
  }

  /** What the app said: which controllers there are, or how one stands. */
  fromApp(text) {
    let m = null;
    try { m = JSON.parse(String(text)); } catch (_) {}
    if (!m) return;
    if (m.t === 'pads') {
      const list = Array.isArray(m.list) ? m.list : [];
      const now = new Set(list.map((p) => 'app:' + p.id));
      let gone = false;
      for (const key of [...this.pads.keys()]) {
        if (key.startsWith('app:') && !now.has(key)) {
          this.pads.delete(key);
          this.names.delete(key);
          gone = true;
        }
      }
      for (const p of list) {
        const key = 'app:' + p.id;
        if (!this.pads.has(key)) this.pads.set(key, neutral());
        this.names.set(key, String(p.name || ''));
      }
      // A controller taken away lets go of everything it held.
      if (gone) {
        this.update(true);
        this.settle();
      }
      if (this.onpads) this.onpads();
    } else if (m.t === 'pad') {
      const key = 'app:' + m.id;
      const fresh = !this.pads.has(key);
      const s = { b: (Number(m.b) || 0) & 0xffff, lx: int16(m.lx), ly: int16(m.ly), rx: int16(m.rx), ry: int16(m.ry), lt: byte(m.lt), rt: byte(m.rt) };
      this.pads.set(key, s);
      if (fresh && !this.names.has(key)) this.names.set(key, '');
      this.update();
      if (fresh && this.onpads) this.onpads();
      if (this.onused && inUse(s)) this.onused(key);
    }
  }

  /** Reads the browser's controllers once each animation frame while there are any. */
  poll() {
    if (this.polling) return;
    const step = () => {
      this.polling = 0;
      if (![...this.pads.keys()].some((key) => key.startsWith('web:'))) return;
      this.read();
      this.polling = requestAnimationFrame(step);
    };
    this.polling = requestAnimationFrame(step);
  }

  read() {
    let pads = [];
    try { pads = navigator.getGamepads() || []; } catch (_) {}
    const used = [];
    let changed = false;
    for (const pad of pads) {
      if (!pad) continue;
      const key = 'web:' + pad.index;
      if (!this.pads.has(key)) continue;
      const s = fromGamepad(pad);
      if (same(s, this.pads.get(key))) continue;
      this.pads.set(key, s);
      this.lastWeb = pad.index;
      changed = true;
      if (inUse(s)) used.push(key);
    }
    // Any change counts, the controller's own button let go as well.
    if (!changed) return;
    this.update();
    if (this.onused) for (const key of used) this.onused(key);
  }

  // ---------------------------------------------------------------- rumble

  /**
   * The game's rumble, from the laptop's `r<large>,<small>,<ms>`: each motor
   * 0 to 255, for `ms` unless renewed. In the app it goes to the controller;
   * in a browser to the controller if it can; and to the phone's own buzz
   * only when `buzz` is on and no controller is there to feel it. The app
   * is told which with rumbleWith; an app from before that has only rumble,
   * and buzzes the phone when the controller cannot rumble.
   */
  rumble(large, small, ms, buzz) {
    large = byte(large);
    small = byte(small);
    ms = Math.max(0, Math.min(5000, Math.round(Number(ms) || 0)));
    const shell = this.shell;
    if (shell && (typeof shell.rumbleWith === 'function' || typeof shell.rumble === 'function')) {
      if (!this.hasPads && !buzz) return;
      try {
        if (typeof shell.rumbleWith === 'function') shell.rumbleWith(large, small, ms, !!buzz && !this.hasPads);
        else shell.rumble(large, small, ms);
      } catch (_) {}
      return;
    }
    const pad = this.webPad();
    const motors = pad && pad.vibrationActuator;
    if (motors && typeof motors.playEffect === 'function') {
      if (!(large || small) || !ms) {
        if (typeof motors.reset === 'function') Promise.resolve().then(() => motors.reset()).catch(() => {});
      } else {
        Promise.resolve().then(() => motors.playEffect('dual-rumble', {
          startDelay: 0, duration: ms, strongMagnitude: large / 255, weakMagnitude: small / 255,
        })).catch(() => {});
      }
      return;
    }
    if (!buzz || this.hasPads || typeof navigator.vibrate !== 'function') return;
    // A phone buzzes or does not: a weak rumble is a buzz in short pulses.
    const strength = Math.max(large, small) / 255;
    try {
      if (strength < 0.08 || !ms) navigator.vibrate(0);
      else if (strength > 0.7) navigator.vibrate(ms);
      else {
        const on = Math.max(4, Math.round(24 * strength));
        const pattern = [];
        for (let t = 0; t < ms; t += 24) pattern.push(on, 24 - on);
        navigator.vibrate(pattern);
      }
    } catch (_) {}
  }

  /** The browser controller used last, as the browser has it now. */
  webPad() {
    if (!this.browser || ![...this.pads.keys()].some((key) => key.startsWith('web:'))) return null;
    let pads = [];
    try { pads = [...(navigator.getGamepads() || [])]; } catch (_) {}
    return pads.find((pad) => pad && pad.index === this.lastWeb) || pads.find(Boolean) || null;
  }
}
