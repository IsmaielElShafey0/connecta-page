// A computer as the far end: a mouse and a real keyboard in place of fingers.
//
// The page was made for a phone, where a finger is the pointer and the keys
// are drawn. Opened in a browser on another computer it has better tools to
// hand, and this module passes them on as they are:
//
//   the mouse     the laptop's pointer goes where the mouse is over the
//                 picture, and its buttons and wheel are the laptop's
//   the keyboard  every key goes down and up on the laptop as the key in the
//                 same place on its own keyboard, so the laptop's layout
//                 decides what a key types, and a game gets keys held
//   game mouse    the browser hands over the mouse whole (Pointer Lock) and
//                 the laptop gets its movement, not its place: what a game
//                 that turns with the mouse needs
//   full screen   in Chrome and Edge, on a page from an https address, the
//                 keys Windows keeps for itself (Alt+Tab, the Windows key,
//                 Ctrl+W) go to the laptop too (Keyboard Lock)
//
// Nothing here is on until a mouse is seen, so a phone is as it was.

const WHEEL_PX = 1.2;      // wheel units per pixel the browser reports: 100 px is one notch of 120
const WHEEL_LINE = 40;     // and per line, where it reports lines
const MOVE_EVERY = 4;      // game mouse: at most one movement every 4 ms
const MOST_HELD = 24;      // keys held at once: the laptop takes no more

/** Mouse buttons, as the browser numbers them, and the laptop's names for down and up. */
const BUTTONS = { 1: ['bmd', 'bmu'], 2: ['brd', 'bru'], 3: ['bx1d', 'bx1u'], 4: ['bx2d', 'bx2u'] };

export class Desk {
  /**
   * @param {object} with_
   * @param {HTMLElement} with_.surface                 the picture of the laptop's screen
   * @param {import('./view.js').View} with_.view
   * @param {import('./pointer.js').Pointer} with_.pointer
   * @param {(line: string) => boolean} with_.send      sends one control line
   * @param {() => boolean} with_.live                  whether keys and the mouse have somewhere to go now
   * @param {() => void} [with_.onchange]               called when a mouse is first seen, and as the game mouse or full screen comes and goes
   * @param {boolean} [with_.start]                     on from the start: this is a computer
   */
  constructor({ surface, view, pointer, send, live, onchange, start }) {
    this.surface = surface;
    this.view = view;
    this.pointer = pointer;
    this.send = send;
    this.live = live;
    this.onchange = onchange || (() => {});
    this.on = !!start;
    // A computer has a keyboard too. A phone with a mouse plugged in has a
    // mouse, and still types on glass.
    this.computer = !!start;
    this.locked = false;        // the game mouse: the browser has handed the mouse over
    this.full = false;          // the page fills the screen
    this.keysLocked = false;    // and the keys Windows keeps come here too
    this.keys = new Set();      // key codes held on the laptop
    this.buttons = new Map();   // mouse buttons held: the browser's number to the line that lets go
    this.wheelX = 0;
    this.wheelY = 0;
    this.dx = 0;
    this.dy = 0;
    this.moveTimer = 0;
    this.eaten = new Set();     // keys of this page's own shortcuts, until they are let go
    this.cursor = '';

    surface.addEventListener('pointerdown', (e) => this.down(e));
    surface.addEventListener('pointermove', (e) => this.move(e));
    surface.addEventListener('pointerup', (e) => this.up(e));
    surface.addEventListener('pointercancel', (e) => this.up(e));
    surface.addEventListener('wheel', (e) => this.wheel(e), { passive: false });
    // The side buttons of a mouse would take the browser a page back.
    for (const name of ['mouseup', 'auxclick']) {
      surface.addEventListener(name, (e) => { if (this.on && e.button > 0) e.preventDefault(); });
    }
    addEventListener('keydown', (e) => this.key(e, true), true);
    addEventListener('keyup', (e) => this.key(e, false), true);
    // Whatever is held is let go the moment this window stops hearing of it.
    addEventListener('blur', () => this.letGo());
    document.addEventListener('visibilitychange', () => { if (document.hidden) this.letGo(); });
    document.addEventListener('pointerlockchange', () => this.lockChanged());
    document.addEventListener('pointerlockerror', () => this.lockChanged());
    document.addEventListener('fullscreenchange', () => this.fullChanged());
  }

  /** Whether the browser can pass on the keys Windows keeps (Chrome and Edge, on an https page). */
  get canLockKeys() {
    return !!(navigator.keyboard && typeof navigator.keyboard.lock === 'function');
  }

  /** Whether a gesture reader should leave this pointer alone: it is the mouse, and the mouse is taken here. */
  takes(e) {
    if (e.pointerType !== 'mouse') return false;
    this.arm();
    return true;
  }

  /** A mouse was seen: this is a computer from here on. */
  arm() {
    if (this.on) return;
    this.on = true;
    this.onchange();
  }

  /** Whether a pointer event is the mouse's, on the picture and not on a button over it. */
  mine(e) {
    if (e.pointerType !== 'mouse') return false;
    this.arm();
    return !(e.target instanceof Element && e.target.closest('button, a, input, textarea, select'));
  }

  down(e) {
    if (!this.mine(e)) return;
    e.preventDefault();
    if (!this.live() || this.buttons.has(e.button)) return;
    if (!this.locked) {
      // A press beside the picture is a press on nothing.
      if (!this.view.covers(e.clientX, e.clientY)) return;
      this.place(e);
    }
    try { this.surface.setPointerCapture(e.pointerId); } catch (_) {}
    if (e.button === 0) {
      this.pointer.press();
      this.buttons.set(0, '');
      return;
    }
    const names = BUTTONS[e.button];
    if (!names) return;
    this.pointer.flush();
    if (this.send(names[0])) this.buttons.set(e.button, names[1]);
  }

  up(e) {
    if (e.pointerType !== 'mouse' || !this.buttons.has(e.button)) return;
    e.preventDefault();
    if (!this.locked && e.type === 'pointerup') this.place(e);
    this.lift(e.button);
  }

  lift(button) {
    const line = this.buttons.get(button);
    this.buttons.delete(button);
    if (button === 0) {
      this.pointer.lift();
    } else {
      this.pointer.flush();
      this.send(line);
      this.pointer.moved();
    }
  }

  move(e) {
    if (e.pointerType !== 'mouse') return;
    this.arm();
    if (this.locked) {
      this.dx += e.movementX || 0;
      this.dy += e.movementY || 0;
      if (!this.moveTimer) this.moveTimer = setTimeout(() => this.flushMove(), MOVE_EVERY);
      return;
    }
    // A button held keeps the pointer even past the picture's edge, as a
    // drag wants. Otherwise the mouse is the laptop's only over the picture,
    // and not over a button that lies on it.
    if (!this.buttons.size) {
      const tool = e.target instanceof Element && e.target.closest('button, a, input, textarea, select');
      if (tool || !this.live() || !this.view.covers(e.clientX, e.clientY)) return this.look(false);
    }
    this.place(e);
    this.look(true);
  }

  place(e) {
    const spot = this.view.toScreen(e.clientX, e.clientY);
    this.pointer.place(spot.x, spot.y);
  }

  /**
   * Over the picture the laptop's own pointer is drawn where the mouse is,
   * in the laptop's shape (an I over text, arrows on an edge), so this
   * computer's is put away. Where none is drawn it stays.
   */
  look(over) {
    const drawn = over && this.view.pointer.visible && this.view.shape.w > 0;
    const cursor = drawn ? 'none' : '';
    if (cursor === this.cursor) return;
    this.cursor = cursor;
    this.surface.style.cursor = cursor;
  }

  flushMove() {
    this.moveTimer = 0;
    const dx = Math.trunc(this.dx), dy = Math.trunc(this.dy);
    this.dx -= dx;
    this.dy -= dy;
    if ((dx || dy) && this.locked && this.live()) this.send(`m${dx},${dy}`);
  }

  wheel(e) {
    // Only a mouse or a trackpad has a wheel.
    this.arm();
    if (!(e.target instanceof Element) || e.target.closest('button, a, input, textarea, select')) return;
    e.preventDefault();
    if (!this.live()) return;
    // Two fingers spread on a trackpad come as a wheel with Ctrl that no one
    // is holding: that is for looking closer here, not for the laptop.
    if (e.ctrlKey && !this.keys.has('ControlLeft') && !this.keys.has('ControlRight')) {
      this.view.zoomAt(Math.exp(-e.deltaY * 0.012), e.clientX, e.clientY);
      return;
    }
    const unit = e.deltaMode === 1 ? WHEEL_LINE : e.deltaMode === 2 ? 800 : WHEEL_PX;
    let across = e.deltaX, along = e.deltaY;
    // With Shift held the browser turns the wheel sideways by itself. The
    // laptop is sent Shift and the wheel as they are, and decides for itself.
    if (e.shiftKey && !along && (this.keys.has('ShiftLeft') || this.keys.has('ShiftRight'))) [across, along] = [0, across];
    // The laptop counts up and right as positive, the browser down and right.
    this.wheelY -= along * unit;
    this.wheelX += across * unit;
    const wy = Math.trunc(this.wheelY), wx = Math.trunc(this.wheelX);
    if (!wy && !wx) return;
    this.wheelY -= wy;
    this.wheelX -= wx;
    this.pointer.flush();
    this.send(`s${wy},${wx}`);
  }

  key(e, down) {
    if (!this.on) return;
    const code = e.code;
    // A drawn keyboard and a text being put together have no key to name.
    if (!code || code === 'Unidentified' || e.isComposing) return;
    if (this.eaten.has(code)) {
      e.preventDefault();
      if (!down) this.eaten.delete(code);
      return;
    }
    if (!down && this.keys.has(code)) {
      e.preventDefault();
      this.keys.delete(code);
      this.send('Pu' + code);
      return;
    }
    if (!down || !this.live()) return;
    // Typing into a box of this page is for the page.
    if (e.target instanceof Element && e.target.closest('input, textarea, select, [contenteditable]')) return;
    // This page's own two: the game mouse, and full screen.
    if (e.ctrlKey && e.altKey && e.shiftKey && (code === 'KeyZ' || code === 'KeyX')) {
      e.preventDefault();
      this.eaten.add(code);
      if (!e.repeat) code === 'KeyZ' ? this.setLock(!this.locked) : this.setFull(!this.full);
      return;
    }
    // The Windows key is this computer's own, unless the browser has handed
    // the keys over: sent on, both computers would open their Start.
    if ((code === 'MetaLeft' || code === 'MetaRight') && !this.keysLocked) return;
    e.preventDefault();
    if (!this.keys.has(code) && this.keys.size >= MOST_HELD) return;
    if (this.send('Pd' + code)) this.keys.add(code);
  }

  /** Lets go of every key and button held on the laptop. */
  letGo() {
    for (const code of this.keys) this.send('Pu' + code);
    this.keys.clear();
    this.eaten.clear();
    for (const button of [...this.buttons.keys()]) this.lift(button);
    this.dx = this.dy = 0;
  }

  // ------------------------------------------------------------ game mouse

  /** Hands the mouse over to the laptop whole, or takes it back. */
  setLock(on) {
    if (!on) {
      if (document.pointerLockElement) document.exitPointerLock();
      return;
    }
    if (this.locked || !this.surface.requestPointerLock) return;
    let asked;
    // Without Windows' own speeding up of the mouse, where the browser can.
    try { asked = this.surface.requestPointerLock({ unadjustedMovement: true }); } catch (_) {}
    if (asked && asked.catch) {
      asked.catch(() => {
        try {
          const plain = this.surface.requestPointerLock();
          if (plain && plain.catch) plain.catch(() => {});
        } catch (_) {}
      });
    }
  }

  lockChanged() {
    const locked = document.pointerLockElement === this.surface;
    if (locked === this.locked) return;
    this.locked = locked;
    // A button held through the change would stay down on one side.
    for (const button of [...this.buttons.keys()]) this.lift(button);
    this.dx = this.dy = 0;
    if (!locked) this.look(false);
    this.onchange();
  }

  // ----------------------------------------------------------- full screen

  /** Fills the screen with the laptop's, and asks the browser for the keys Windows keeps. */
  async setFull(on) {
    if (!on) {
      if (document.fullscreenElement && document.exitFullscreen) await document.exitFullscreen().catch(() => {});
      return;
    }
    const root = document.documentElement;
    if (!root.requestFullscreen) return;
    await root.requestFullscreen({ navigationUI: 'hide' }).catch(() => {});
  }

  async fullChanged() {
    const full = !!document.fullscreenElement;
    if (full && this.on && this.canLockKeys) {
      try {
        await navigator.keyboard.lock();
        this.keysLocked = true;
      } catch (_) {
        this.keysLocked = false;
      }
    }
    if (!full) {
      if (this.keysLocked) try { navigator.keyboard.unlock(); } catch (_) {}
      this.keysLocked = false;
      // The Windows key may be down on the laptop and its lift now this computer's.
      for (const code of ['MetaLeft', 'MetaRight']) {
        if (this.keys.delete(code)) this.send('Pu' + code);
      }
    }
    this.full = full;
    this.onchange();
  }
}
