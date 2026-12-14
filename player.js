// Which player shows the laptop's picture, and what it says of how it goes.
//
// Left alone, the browser's own player shows it. Where that one is the slow
// part, the frames are taken before they reach it, in a worker (tap.js),
// and go to the Android app's own player or to the browser's decoder asked
// directly. Then nothing the browser counts about the picture counts any
// more (frames arrived, decoded, their size), so this keeps those counts
// and puts them where the rest of the page looks for the browser's.
//
//   'browser'  nothing is taken: the browser's own player, as before 0.10;
//   'pass'     taken, counted and handed back to the browser's own player;
//   'app'      the Android app's player draws the picture under the page;
//   'codecs'   the browser's decoder, asked from the worker.
//
// The app's player is used wherever the app offers one. The other two are
// for a test or for a person who asks: `connecta.player` in the page's
// storage says "codecs", "pass" or "browser".

const OWN = ['app', 'codecs'];

export class Player {
  constructor({ screen, shell, inApp, gauge, wants }) {
    this.screen = screen;
    this.wants = wants;      // what the person chose: 'app' or 'browser'
    this.shell = shell && shell.pictureAt ? shell : null;
    this.inApp = inApp;
    this.gauge = gauge;
    this.mode = 'browser';
    this.worker = null;
    this.port = null;        // the app's player, until the worker has it
    this.ported = false;
    this.track = null;       // what the browser's decoder makes, as a track
    this.shown = null;       // that track and the laptop's sound, as one stream
    this.media = null;       // the session's own stream
    this.count = null;       // the worker's last word
    this.gaveUp = '';        // why the quicker player was given up
    this.rect = '';
    this.mask = document.getElementById('own-mask');
    this.waiters = [];
    this.probing = null;     // for the test rig: { gaps, stamps }
    this.onneed = null;      // (behind): a whole picture is needed
    this.onease = null;      // (ms, waiting, burst): frames wait that long for the app's decoder; 0, none any longer
    this.onhas = null;       // (first, last): the stamps of the frames this player has, for a laptop that keeps frames for long
    this.onkept = null;      // (why): this player's decoder makes nothing of a frame built on an older one
    this.onfail = null;      // (kind, why): back to the browser's own player
    this.onpicture = null;   // a first picture, or one of a new size
    this.onport = null;      // the app's player turned up
    this.onsay = null;       // (what): something for the laptop's log
    // The app hands its player over as a port, after each load. Only the
    // app can: a message from a window has that window as its source.
    addEventListener('message', (e) => {
      if (e.data !== 'connecta-video' || !inApp || e.source || !e.ports || !e.ports[0]) return;
      this.port = e.ports[0];
      this.ported = false;
      // A second one while the first is in use: the first leads nowhere any more.
      if (this.worker && this.mode === 'app') {
        this.worker.postMessage({ t: 'port', port: this.port }, [this.port]);
        this.port = null;
        this.ported = true;
        return;
      }
      if (this.onport) this.onport();
    });
  }

  /** Whether this page, not the browser, decodes the picture. */
  get own() {
    return OWN.includes(this.mode);
  }

  choose() {
    if (typeof RTCRtpScriptTransform !== 'function' || typeof Worker !== 'function') return 'browser';
    let asked = '';
    try { asked = localStorage.getItem('connecta.player') || ''; } catch (_) {}
    if (asked === 'browser' || asked === 'pass') return asked;
    const codecs = typeof VideoDecoder === 'function' && typeof MediaStreamTrackGenerator === 'function';
    if (asked === 'codecs') return codecs && !this.gaveUp ? 'codecs' : 'browser';
    if (this.shell && this.wants && this.wants() === 'browser') return 'browser';
    if (this.shell && (this.port || this.ported) && !this.gaveUp) return 'app';
    return 'browser';
  }

  work() {
    if (this.worker) return this.worker;
    const worker = new Worker(new URL('./tap.js', import.meta.url));
    worker.postMessage({ t: 'clock', origin: performance.timeOrigin });
    worker.onmessage = (e) => this.heard(e.data || {});
    if (this.probing) worker.postMessage({ t: 'probe' });
    if (this.evenly === false) worker.postMessage({ t: 'even', on: false });
    this.worker = worker;
    return worker;
  }

  /** A new session's picture will come through `receiver`. */
  attach(receiver) {
    this.receiver = receiver;
    this.count = null;
    this.media = null;
    this.bits = 0;
    this.keeping = false;
    this.mind = null;
    this.took = 0;
    if (this.idle && this.worker) this.worker.postMessage({ t: 'stand', on: true });
    this.idle = false;
    const mode = this.choose();
    this.mode = 'browser';
    if (mode !== 'browser') {
      try {
        const worker = this.work();
        receiver.transform = new RTCRtpScriptTransform(worker, {});
        this.set(mode);
      } catch (e) {
        this.gaveUp = String(e);
        if (this.worker) this.worker.postMessage({ t: 'mode', mode: 'pass' });
        this.mode = receiver.transform ? 'pass' : 'browser';
      }
    }
    this.dressUp();
  }

  set(mode) {
    const word = { t: 'mode', mode };
    try { word.accel = localStorage.getItem('connecta.accel') || ''; } catch (_) {}
    const moved = [];
    if (mode === 'app' && this.port) {
      word.port = this.port;
      moved.push(this.port);
      this.port = null;
      this.ported = true;
    }
    if (mode === 'codecs' && !this.track) {
      this.track = new MediaStreamTrackGenerator({ kind: 'video' });
      word.glass = this.track.writable;
      moved.push(word.glass);
    }
    this.worker.postMessage(word, moved);
    this.mode = mode;
    // A change of mode has the worker begin afresh: the laptop says only once that it keeps frames.
    if (this.keeping) this.worker.postMessage({ t: 'kept', on: true });
  }

  /**
   * The app's player turned up after the session began (the page was
   * quicker than the app): the picture moves over to it.
   */
  late() {
    if (this.mode !== 'browser' || !this.receiver || this.choose() !== 'app') return false;
    try {
      this.receiver.transform = new RTCRtpScriptTransform(this.work(), {});
      this.set('app');
    } catch (e) {
      this.gaveUp = String(e);
      return false;
    }
    this.dressUp();
    return true;
  }

  /** What the page's video element is to play for the session's `media`. */
  stream(media) {
    this.media = media;
    if (this.mode !== 'codecs' || !this.track) return media;
    if (!this.shown) this.shown = new MediaStream([this.track]);
    const sounds = media.getAudioTracks();
    for (const track of this.shown.getAudioTracks()) if (!sounds.includes(track)) this.shown.removeTrack(track);
    for (const track of sounds) if (!this.shown.getAudioTracks().includes(track)) this.shown.addTrack(track);
    return this.shown;
  }

  /** The picture is the app's to draw, or the page's own. */
  dressUp() {
    const app = this.mode === 'app';
    document.documentElement.classList.toggle('own-picture', app);
    if (this.shell) {
      try { this.shell.pictureShown(app); } catch (_) {}
      if (!app) this.rect = '';
    }
  }

  /** Where on the phone's glass the picture is, for the app's player. */
  place(view) {
    if (this.mode !== 'app' || !this.shell) return;
    const k = window.devicePixelRatio || 1;
    const at = [(view.box.left + view.x) * k, (view.box.top + view.y) * k, view.screen.w * view.scale * k, view.screen.h * view.scale * k].map(Math.round);
    // The app's picture lies under the whole page and is as large as the
    // person has made it: the page stays black everywhere but in the frame
    // the picture is looked at through.
    const b = view.box;
    const hole = [Math.ceil(b.left * k) / k, Math.ceil(b.top * k) / k, Math.floor((b.left + b.w) * k) / k, Math.floor((b.top + b.h) * k) / k];
    const rect = at.join(',') + ';' + hole.join(',');
    if (rect === this.rect) return;
    this.rect = rect;
    if (this.mask) {
      const [l, t, r, bottom] = hole.map((v) => v + 'px');
      this.mask.style.clipPath = `polygon(evenodd, 0 0, 100% 0, 100% 100%, 0 100%, 0 0, ${l} ${t}, ${r} ${t}, ${r} ${bottom}, ${l} ${bottom}, ${l} ${t})`;
    }
    try { this.shell.pictureAt(at[0], at[1], at[2], at[3]); } catch (_) {}
  }

  hold(ms) {
    if (this.worker) this.worker.postMessage({ t: 'hold', ms });
  }

  /** Whether frames that come a little unevenly are kept back to go on evenly (tap.js, `EVEN_FROM_MS`), or go on as they come. */
  even(on) {
    this.evenly = on;
    if (this.worker) this.worker.postMessage({ t: 'even', on });
  }

  /** The laptop keeps frames for long and builds a frame on one when a packet is lost (tap.js, `keeps`), or no longer. */
  kept(on) {
    this.keeping = !!on;
    if (this.worker) this.worker.postMessage({ t: 'kept', on: !!on });
  }

  /** The laptop numbers the frames in the lowest `bits` of their stamps (tap.js). */
  counted(bits) {
    this.bits = bits | 0;
    if (this.worker) this.worker.postMessage({ t: 'counted', bits: this.bits });
  }

  /** Not this player after all: the browser's takes over where it stands. */
  drop(why) {
    if (!this.own) return;
    const kind = this.mode;
    this.gaveUp = kind + ': ' + why;
    if (this.worker) this.worker.postMessage({ t: 'mode', mode: 'pass' });
    this.mode = 'pass';
    this.dressUp();
    if (this.onfail) this.onfail(kind, why);
  }

  /**
   * Whether the browser's own player decodes the stand-in pictures it is
   * handed (tap.js), by its count of frames decoded, `decoded`. One that
   * decodes next to none of them in ten seconds is handed no more: a decoder
   * that only fails is worse company for this player's than one that sits
   * idle. One that decodes some and loses its place often is left alone:
   * every picture it does decode tidies the browser's store, and the laptop
   * puts it right with a grey picture each time (src/rtc/grey.rs).
   */
  minded(decoded, now) {
    const c = this.count;
    if (!this.own || !c) return;
    this.took = decoded;
    const was = this.mind;
    if (!was || decoded < was.decoded || c.stood < was.stood) {
      this.mind = { at: now, decoded, stood: c.stood || 0 };
      return;
    }
    if (this.idle || now - was.at < 10000) return;
    const handed = (c.stood || 0) - was.stood;
    this.mind = { at: now, decoded, stood: c.stood || 0 };
    if (handed >= 300 && (decoded - was.decoded) * 50 < handed) {
      this.idle = true;
      if (this.worker) this.worker.postMessage({ t: 'stand', on: false });
    }
  }

  /** The person left: nothing of the picture stays on the glass. */
  leave() {
    this.receiver = null;
    this.count = null;
    if (this.mode === 'app') {
      this.mode = 'browser';
      this.dressUp();
    }
  }

  heard(m) {
    if (m.t === 'tally') {
      const before = this.count;
      this.count = m.count;
      if (this.probing) {
        this.probing.gaps.push(...m.gaps);
        this.probing.stamps.push(...m.stamps);
      }
      if (!this.own) return;
      const now = performance.now();
      for (let i = 0; i + 1 < m.done.length; i += 2) this.gauge.frame(m.done[i], m.done[i + 1], now);
      if (m.done.length) for (const waiter of this.waiters.splice(0)) waiter();
      const sized = m.count.width && (!before || before.width !== m.count.width || before.height !== m.count.height);
      if (sized && this.onpicture) this.onpicture();
    } else if (m.t === 'need') {
      if (this.own && this.onneed) this.onneed(!!m.behind);
    } else if (m.t === 'ease') {
      if (this.own && this.onease) this.onease(m.ms, m.waiting, !!m.burst);
    } else if (m.t === 'has') {
      if (this.own && this.onhas) this.onhas(m.a >>> 0, m.b >>> 0);
    } else if (m.t === 'kept') {
      if (this.onkept) this.onkept(String(m.why || ''));
    } else if (m.t === 'say') {
      if (this.onsay) this.onsay(String(m.what));
    } else if (m.t === 'fail') {
      const kind = this.mode;
      if (!OWN.includes(kind)) return;
      this.gaveUp = kind + ': ' + m.why;
      this.mode = 'pass';
      this.dressUp();
      if (this.onfail) this.onfail(kind, String(m.why));
      // The browser's player starts from a whole picture.
      if (this.onneed) this.onneed(false);
    }
  }

  /** Calls `then` when the next frame has been decoded. */
  next(then) {
    if (this.own) this.waiters.push(then);
  }

  /**
   * The browser's figures for the picture, with the ones it cannot know any
   * more put in from here.
   */
  dress(video) {
    const c = this.count;
    if (!this.own || !video || !c) return video;
    this.minded(video.framesDecoded || 0, performance.now());
    return Object.assign({}, video, {
      framesReceived: c.arrived, framesDecoded: c.decoded, keyFramesDecoded: c.wholes, framesDropped: c.skipped,
      frameWidth: c.width, frameHeight: c.height, totalDecodeTime: c.took / 1000, pliCount: c.lapses,
      jitterBufferDelay: c.glass / 1000, jitterBufferEmittedCount: c.shown,
      freezeCount: c.stalls || 0, totalFreezesDuration: (c.stalled || 0) / 1000,
      decoderImplementation: this.mode + (c.name ? ' ' + c.name : ''), powerEfficientDecoder: this.mode === 'app' ? !!c.hw : undefined,
    });
  }

  /** For the test rig: keeps the time between frames and what the made-up screen's clock said. */
  probe() {
    if (!this.probing) this.probing = { gaps: [], stamps: [] };
    if (this.worker) this.worker.postMessage({ t: 'probe' });
    return this.probing;
  }
}
