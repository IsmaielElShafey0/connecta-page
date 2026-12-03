// The window onto the laptop's screen: which part of it shows, how large,
// and where the pointer is drawn.
//
// The video element is laid out at the screen's real pixel size and moved
// and scaled with one transform, so zooming and panning cost the phone
// almost nothing. Positions come in two kinds: "screen" means the laptop's
// pixels, "page" means the phone's.

const MAX_ZOOM = 4;          // phone pixels per laptop pixel at the closest zoom
const MIN_POINTER = 0.7;     // the pointer never draws smaller than this scale
const EDGE = 0.18;           // the pointer is kept this share of the view from its edges

export class View {
  constructor(frame, video, cursor) {
    this.frame = frame;
    this.video = video;
    this.cursor = cursor;
    this.screen = { w: 1920, h: 1080 };
    this.box = { w: 1, h: 1, left: 0, top: 0 };
    this.scale = 1;
    this.x = 0;              // where the screen's left edge sits in the frame
    this.y = 0;
    this.aim = null;         // a place the view is gliding to
    this.pointer = { x: 0, y: 0, visible: false };
    this.shape = { w: 0, h: 0, hx: 0, hy: 0 };
    this.fitted = false;     // showing the whole screen
    this.squeezed = false;   // was showing the whole screen until the view got too short for it
    this.preferred = 0.5;    // the close-up zoom: phone pixels per laptop pixel
    this.raf = 0;
    this.onchange = null;
    this.onzoom = null;

    new ResizeObserver(() => this.measure()).observe(frame);
    this.measure();
  }

  /** The laptop said how big its screen is. */
  setScreen(w, h) {
    if (w === this.screen.w && h === this.screen.h) return;
    this.screen = { w, h };
    this.video.style.width = w + 'px';
    this.video.style.height = h + 'px';
    this.reset();
  }

  measure() {
    const rect = this.frame.getBoundingClientRect();
    const first = this.box.w <= 1;
    const turned = (rect.width > rect.height) !== (this.box.w > this.box.h);
    this.box = { w: Math.max(1, rect.width), h: Math.max(1, rect.height), left: rect.left, top: rect.top };
    if (first || turned) return this.reset();
    // The frame changed size: the phone keyboard opened or closed. Keep
    // looking at the same thing.
    if (this.fitted && this.whole < this.scale * 0.9) {
      // The whole screen no longer fits at a size anyone could read, as when
      // a keyboard takes most of a phone lying on its side. Keep the size
      // and show the part around the pointer, until there is room again.
      this.fitted = false;
      this.squeezed = true;
      if (this.pointer.visible) return this.center(this.pointer.x, this.pointer.y);
    } else if (this.squeezed && this.whole >= this.scale * 0.98) {
      this.squeezed = false;
      this.fitted = true;
      this.scale = this.whole;
      return this.center(this.screen.w / 2, this.screen.h / 2);
    } else {
      this.scale = this.fitted ? this.whole : Math.max(this.whole, this.scale);
    }
    if (this.pointer.visible && !this.fitted) this.follow();
    this.settle();
  }

  /** The zoom to start from when not showing the whole screen. */
  get close() {
    return Math.min(MAX_ZOOM, Math.max(this.cover, this.preferred));
  }

  /** The scale at which the whole screen fits. */
  get whole() {
    return Math.min(this.box.w / this.screen.w, this.box.h / this.screen.h);
  }

  /** The scale at which the screen covers the view with nothing left over. */
  get cover() {
    return Math.max(this.box.w / this.screen.w, this.box.h / this.screen.h);
  }

  /**
   * The starting view. Held upright, a phone shows the whole screen too small
   * to read, so start filled and follow the pointer. On its side the whole
   * screen fits well.
   */
  reset() {
    const upright = this.box.h > this.box.w * 0.8;
    this.video.style.width = this.screen.w + 'px';
    this.video.style.height = this.screen.h + 'px';
    this.scale = upright ? this.close : this.whole;
    this.fitted = !upright;
    this.squeezed = false;
    this.center(this.pointer.visible ? this.pointer.x : this.screen.w / 2, this.pointer.visible ? this.pointer.y : this.screen.h / 2);
  }

  /** Switches between the whole screen and a close view around the pointer. */
  toggleFit() {
    this.squeezed = false;
    if (this.fitted) {
      this.scale = Math.max(this.close, this.whole * 1.5);
      this.fitted = false;
      this.center(this.pointer.x, this.pointer.y);
    } else {
      this.scale = this.whole;
      this.fitted = true;
      this.center(this.screen.w / 2, this.screen.h / 2);
    }
    return this.fitted;
  }

  /** Puts a screen point in the middle of the view. */
  center(sx, sy) {
    this.aim = null;
    this.x = this.box.w / 2 - sx * this.scale;
    this.y = this.box.h / 2 - sy * this.scale;
    this.settle();
  }

  /** Keeps the picture from leaving the view, and centres it where it is smaller. */
  clamp(x, y) {
    const w = this.screen.w * this.scale, h = this.screen.h * this.scale;
    return [
      w <= this.box.w ? (this.box.w - w) / 2 : Math.min(0, Math.max(this.box.w - w, x)),
      h <= this.box.h ? (this.box.h - h) / 2 : Math.min(0, Math.max(this.box.h - h, y)),
    ];
  }

  settle() {
    [this.x, this.y] = this.clamp(this.x, this.y);
    this.draw();
  }

  panBy(dx, dy) {
    this.aim = null;
    this.x += dx;
    this.y += dy;
    this.settle();
  }

  /** Zooms by `factor`, keeping the screen point under page point (px, py) in place. */
  zoomAt(factor, px, py) {
    const fx = px - this.box.left, fy = py - this.box.top;
    const next = Math.min(MAX_ZOOM, Math.max(this.whole, this.scale * factor));
    const ratio = next / this.scale;
    this.aim = null;
    this.x = fx - (fx - this.x) * ratio;
    this.y = fy - (fy - this.y) * ratio;
    this.scale = next;
    this.fitted = next <= this.whole * 1.001;
    this.squeezed = false;
    // A zoom chosen by hand is the one to come back to.
    if (!this.fitted) {
      this.preferred = next;
      if (this.onzoom) this.onzoom(next);
    }
    this.settle();
  }

  /** The laptop pixel under a point on the phone's screen. */
  toScreen(px, py) {
    return {
      x: Math.min(this.screen.w - 1, Math.max(0, (px - this.box.left - this.x) / this.scale)),
      y: Math.min(this.screen.h - 1, Math.max(0, (py - this.box.top - this.y) / this.scale)),
    };
  }

  /** Whether a page point is on the picture of the screen. */
  covers(px, py) {
    const fx = px - this.box.left - this.x, fy = py - this.box.top - this.y;
    return fx >= 0 && fy >= 0 && fx <= this.screen.w * this.scale && fy <= this.screen.h * this.scale;
  }

  setPointer(x, y, visible = true) {
    this.pointer = { x, y, visible };
    this.draw();
  }

  /** Glides the view so the pointer stays clear of its edges. */
  follow() {
    const { x, y } = this.pointer;
    const mx = this.box.w * EDGE, my = this.box.h * EDGE;
    const px = x * this.scale + this.x, py = y * this.scale + this.y;
    let tx = this.x, ty = this.y;
    if (px < mx) tx += mx - px;
    else if (px > this.box.w - mx) tx -= px - (this.box.w - mx);
    if (py < my) ty += my - py;
    else if (py > this.box.h - my) ty -= py - (this.box.h - my);
    [tx, ty] = this.clamp(tx, ty);
    if (Math.abs(tx - this.x) < 0.5 && Math.abs(ty - this.y) < 0.5) return;
    this.aim = { x: tx, y: ty };
    if (!this.raf) this.raf = requestAnimationFrame(() => this.glide());
  }

  glide() {
    this.raf = 0;
    if (!this.aim) return;
    const dx = this.aim.x - this.x, dy = this.aim.y - this.y;
    if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) {
      this.x = this.aim.x;
      this.y = this.aim.y;
      this.aim = null;
    } else {
      this.x += dx * 0.35;
      this.y += dy * 0.35;
      this.raf = requestAnimationFrame(() => this.glide());
    }
    this.draw();
  }

  /** The pointer's picture: 1, then width, height and hot spot as 16-bit numbers, then RGBA. */
  setShape(bytes) {
    if (bytes.length < 9 || bytes[0] !== 1) return;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
    const [w, h, hx, hy] = [1, 3, 5, 7].map((at) => view.getUint16(at, true));
    if (!w || !h || bytes.length < 9 + w * h * 4) return;
    this.cursor.width = w;
    this.cursor.height = h;
    const pixels = new ImageData(new Uint8ClampedArray(bytes.buffer, bytes.byteOffset + 9, w * h * 4).slice(), w, h);
    this.cursor.getContext('2d').putImageData(pixels, 0, 0);
    this.shape = { w, h, hx, hy };
    this.draw();
  }

  draw() {
    this.video.style.transform = `translate3d(${this.x}px, ${this.y}px, 0) scale(${this.scale})`;
    const { x, y, visible } = this.pointer;
    const shown = visible && this.shape.w > 0;
    this.cursor.style.display = shown ? 'block' : 'none';
    if (shown) {
      // Zoomed out, a true-to-scale pointer would be a speck.
      const size = Math.max(this.scale, MIN_POINTER);
      const left = x * this.scale + this.x - this.shape.hx * size;
      const top = y * this.scale + this.y - this.shape.hy * size;
      this.cursor.style.width = this.shape.w * size + 'px';
      this.cursor.style.height = this.shape.h * size + 'px';
      this.cursor.style.transform = `translate3d(${left}px, ${top}px, 0)`;
    }
    if (this.onchange) this.onchange();
  }
}
