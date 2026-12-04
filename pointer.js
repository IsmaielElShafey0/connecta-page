// The laptop's pointer, as the phone drives it.
//
// The phone keeps its own idea of where the pointer is and tells the laptop
// "put it exactly here". So the pointer on the phone moves the instant the
// finger does, with no wait for a video frame, and the two cannot drift
// apart. When something on the laptop moves the pointer instead, the laptop
// says where it went.

const WHEEL = 4;          // wheel units per pixel of two-finger travel; 120 is one notch
const SEND_EVERY = 8;     // at most one position every 8 ms
const TRUST_AFTER = 220;  // ms after the phone's last move before the laptop's word counts

export class Pointer {
  /**
   * @param {object} with_
   * @param {import('./view.js').View} with_.view
   * @param {(line: string) => boolean} with_.send  sends one control line
   * @param {() => void} [with_.moved]              called after a click or drag changed the laptop's cursor
   * @param {(fn: () => void) => void} [with_.held] runs `fn` with the armed modifier keys held down
   * @param {() => boolean} [with_.still]           while true, the pointer is not moved at all
   * @param {() => boolean} [with_.shown]           while true, the phone draws the pointer even where the laptop hides it
   */
  constructor({ view, send, moved, held, still, shown }) {
    this.view = view;
    this.send = send;
    this.moved = moved || (() => {});
    this.held = held || ((fn) => fn());
    // In a game whose own pointer is hidden, a pointer put somewhere is a
    // jerk of the camera: then the phone moves it not at all (game mode).
    this.still = still || (() => false);
    // Unless the person took the pointer for the game's menus: then it is
    // drawn, so they see where a click goes.
    this.shown = shown || (() => false);
    this.x = 0;
    this.y = 0;
    this.known = false;
    this.visible = true;
    this.movedAt = 0;
    this.dirty = false;
    this.timer = 0;
    this.sentAt = 0;
    this.wheelX = 0;
    this.wheelY = 0;
    this.pressed = false;
  }

  /** The laptop's own report of where the pointer is. */
  fromLaptop(x, y, visible) {
    this.visible = visible;
    // A pointer the laptop has hidden (while typing, or over a film) is
    // still where it was. Its place is kept, so the next slide of a finger
    // carries on from there and not from a corner of the screen.
    if (!visible && this.known) {
      this.view.setPointer(this.x, this.y, this.shown());
      return;
    }
    if (!this.known || performance.now() - this.movedAt > TRUST_AFTER) {
      this.x = x;
      this.y = y;
      this.known = true;
    }
    this.redraw();
  }

  /** Draws the pointer where it is, shown as the laptop last said or as `shown` wants. */
  redraw() {
    if (this.known) this.view.setPointer(this.x, this.y, this.visible || this.shown());
  }

  start() {
    if (this.known) return;
    this.x = this.view.screen.w / 2;
    this.y = this.view.screen.h / 2;
    this.known = true;
  }

  /** Puts the pointer on a laptop pixel. */
  place(x, y) {
    if (this.still()) return;
    this.start();
    this.x = Math.min(this.view.screen.w - 1, Math.max(0, x));
    this.y = Math.min(this.view.screen.h - 1, Math.max(0, y));
    this.movedAt = performance.now();
    this.visible = true;
    this.view.setPointer(this.x, this.y, true);
    this.dirty = true;
    const wait = SEND_EVERY - (this.movedAt - this.sentAt);
    if (wait <= 0) this.flush();
    else if (!this.timer) this.timer = setTimeout(() => this.flush(), wait);
  }

  /**
   * Moves the pointer the way a finger moved on the trackpad. A slow finger
   * places it exactly, a fast one crosses the screen. The distance is
   * measured as it looks on the phone, so the feel is the same at any zoom.
   */
  nudge(dx, dy, speed) {
    this.start();
    const gain = (1.15 + Math.min(2.8, speed * 2.2)) / this.view.scale;
    this.place(this.x + dx * gain, this.y + dy * gain);
    this.view.follow();
  }

  /** Sends the latest position, if it has not gone out yet. */
  flush() {
    clearTimeout(this.timer);
    this.timer = 0;
    if (!this.dirty) return;
    this.dirty = false;
    if (this.still()) return;
    this.sentAt = performance.now();
    this.send(`a${Math.round(this.x)},${Math.round(this.y)}`);
  }

  /** Clicks a button: 'l', 'r' or 'm'. */
  click(button) {
    this.flush();
    this.held(() => this.send('b' + button));
    this.moved();
  }

  /** Holds the left button, for a drag. */
  press() {
    this.flush();
    this.pressed = this.send('bd');
  }

  lift() {
    if (!this.pressed) return;
    this.flush();
    this.pressed = false;
    this.send('bu');
    this.moved();
  }

  /** Turns the wheel as two fingers slide: the page follows the fingers. */
  scroll(dx, dy) {
    if (Math.abs(dy) >= Math.abs(dx)) this.wheelY += dy * WHEEL;
    else this.wheelX -= dx * WHEEL;
    const wy = Math.trunc(this.wheelY), wx = Math.trunc(this.wheelX);
    if (!wy && !wx) return;
    this.wheelY -= wy;
    this.wheelX -= wx;
    this.flush();
    this.send(`s${wy},${wx}`);
  }

  /**
   * What gestures do on a trackpad: the pointer follows the finger's
   * movement, wherever the finger is.
   */
  asTrackpad(feedback) {
    return {
      drag: (dx, dy, speed) => this.nudge(dx, dy, speed),
      tap: (fingers, x, y) => {
        this.click(fingers === 2 ? 'r' : fingers === 3 ? 'm' : 'l');
        feedback(x, y, fingers > 1);
      },
      hold: (x, y) => {
        this.click('r');
        feedback(x, y, true);
      },
      grab: () => this.press(),
      release: () => this.lift(),
      slide: (dx, dy) => this.scroll(dx, dy),
      pinch: (factor, x, y) => {
        // Zoom around the pointer, which is what the eye is on.
        const at = this.view.box;
        const px = this.known ? this.x * this.view.scale + this.view.x + at.left : x;
        const py = this.known ? this.y * this.view.scale + this.view.y + at.top : y;
        this.view.zoomAt(factor, px, py);
        this.view.follow();
      },
    };
  }

  /**
   * What gestures do on the picture of the screen itself: a touch acts on
   * the spot under the finger.
   */
  asTouch(feedback) {
    const at = (x, y) => {
      const spot = this.view.toScreen(x, y);
      this.place(spot.x, spot.y);
    };
    return {
      drag: (dx, dy, speed, x, y) => {
        if (this.pressed) at(x, y);
        else this.view.panBy(dx, dy);
      },
      tap: (fingers, x, y) => {
        if (!this.view.covers(x, y)) return;
        at(x, y);
        this.click(fingers === 2 ? 'r' : fingers === 3 ? 'm' : 'l');
        feedback(x, y, fingers > 1);
      },
      hold: (x, y) => {
        if (!this.view.covers(x, y)) return;
        at(x, y);
        this.click('r');
        feedback(x, y, true);
      },
      grab: (x, y) => {
        at(x, y);
        this.press();
      },
      release: () => this.lift(),
      slide: (dx, dy) => this.scroll(dx, dy),
      pinch: (factor, x, y) => this.view.zoomAt(factor, x, y),
    };
  }
}
