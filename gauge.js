// How the picture is arriving, told to the laptop five times a second so it
// can send as much as the line carries and no more.
//
// Every frame carries the laptop's clock from the moment it was taken. Set
// against the moment it arrived here, that gives one number per frame. The
// number itself means nothing, since the two clocks have nothing to do with
// each other, but the smallest of the last half minute is a frame that met
// no queue on the way, and how far the others are above it is how long they
// were held up.
//
// The laptop is told two things. How late the least late frame of the last
// fifth of a second was: on a quiet line that shows a queue forming at once.
// And how late the frames of the last second were, by the quarter of them
// that came through best: one frame held up is a hiccup on the way, but if
// even the best quarter is late, a queue is standing. That second figure
// holds on a line where frames are forever being held up one by one, which
// a phone on a Wi-Fi repeater is.

const EVERY_MS = 200;
const SLOT_MS = 5000;
const SLOTS = 6;
const LATELY_MS = 1000;

const sorted = (list) => [...list].sort((a, b) => a - b);

export class Gauge {
  constructor(screen) {
    this.screen = screen;
    this.session = null;
    this.dress = null;
    // What the facts panel shows: how late frames were over the last second.
    this.lately = { late: 0, most: 0, at: 0 };
    this.clear();
    if (screen.requestVideoFrameCallback) this.arm();
    setInterval(() => this.tell(), EVERY_MS);
  }

  /** Starts over for a new session: its frames count from a new moment. */
  watch(session) {
    this.session = session;
    this.clear();
  }

  clear() {
    this.raw = [];          // this fifth of a second's frames
    this.recent = [];       // the last second's: { at, raw }
    this.slots = [];        // the smallest of each five seconds: { slot, least }
    this.clock = 0;         // the laptop's clock, counted on past its 32 bits
    this.stamp = null;
    this.counts = null;
    this.told = 0;
    this.busy = false;
    // Since the last line for the laptop's log. `slow` and `slower` count
    // the frames that came more than a tenth and a quarter of a second
    // later than this line's best: what a person sees as the picture
    // catching, which the browser's own count of "freezes" is not (that
    // one counts every pause in what is on the screen).
    this.spell = { behind: [], most: 0, frames: 0, slow: 0, slower: 0 };
  }

  arm() {
    this.screen.requestVideoFrameCallback((now, frame) => {
      this.arm();
      if (frame && frame.receiveTime != null && frame.rtpTimestamp != null) this.frame(frame.receiveTime, frame.rtpTimestamp, now);
    });
  }

  frame(received, stamp, shown) {
    // The stamp runs at 90 000 a second in 32 bits, and wraps.
    if (this.stamp !== null) this.clock += (stamp - this.stamp) | 0;
    this.stamp = stamp;
    const raw = received - this.clock / 90;
    this.raw.push(raw);
    this.recent.push({ at: received, raw, shown });
    const slot = Math.floor(received / SLOT_MS);
    const last = this.slots[this.slots.length - 1];
    if (last && last.slot === slot) last.least = Math.min(last.least, raw);
    else {
      this.slots.push({ slot, least: raw });
      while (this.slots.length > SLOTS) this.slots.shift();
    }
    const behind = raw - Math.min(...this.slots.map((s) => s.least));
    this.spell.frames++;
    if (behind > 100) this.spell.slow++;
    if (behind > 250) this.spell.slower++;
  }

  /**
   * How the picture did since this was last asked, for the laptop's log:
   * { behind, most } in ms, and of `timed` frames how many came `slow` and
   * `slower` (see clear).
   */
  summary() {
    const { behind, most, frames, slow, slower } = this.spell;
    this.spell = { behind: [], most: 0, frames: 0, slow: 0, slower: 0 };
    return { behind: behind.length ? sorted(behind)[Math.floor(behind.length / 2)] : 0, most, timed: frames, slow, slower };
  }

  async tell() {
    const session = this.session;
    if (!session || session.state !== 'connected' || document.hidden || this.busy) return;
    const now = performance.now();
    const raw = this.raw;
    this.raw = [];

    let video = null;
    this.busy = true;
    try {
      const receiver = session.receivers && session.receivers[0];
      if (receiver) (await receiver.getStats()).forEach((s) => { if (s.type === 'inbound-rtp') video = s; });
    } catch (_) {}
    // Where the page decodes the picture itself, the browser counts no
    // frames: the page's own counts stand in (player.js).
    if (video && this.dress) video = this.dress(video);
    this.busy = false;
    if (this.session !== session) return;

    // Packets missing since the last time, and packets come. A packet that
    // was counted missing and then turned up late comes off the count again,
    // so "missing" can be fewer than none, and is said as it is: 0.6.1 said
    // none at all then, and a line that only delayed its packets looked to
    // the laptop like one that lost them. The picture's bytes go as the
    // running count ("bt"), which the laptop takes differences of: these
    // reports go on a channel that never sends anything again, and a report
    // lost on the way must not take its bytes with it.
    // Frames that arrived whole ("fr"), shown or not: with none shown, it
    // tells a line that lets no frame through whole from a phone that is
    // slow to show what came.
    let lost = 0, got = 0, total = 0, whole = null;
    if (video) {
      const counts = { lost: video.packetsLost || 0, got: video.packetsReceived || 0, whole: video.framesReceived };
      total = video.bytesReceived || 0;
      if (this.counts) {
        lost = counts.lost - this.counts.lost;
        got = Math.max(0, counts.got - this.counts.got);
        if (counts.whole != null && this.counts.whole != null) whole = Math.max(0, counts.whole - this.counts.whole);
      }
      this.counts = counts;
    }
    while (this.recent.length && this.recent[this.recent.length - 1].at - this.recent[0].at > LATELY_MS) this.recent.shift();
    if (this.recent.length && now - this.recent[this.recent.length - 1].at > LATELY_MS) this.recent = [];
    const best = this.slots.length ? Math.min(...this.slots.map((s) => s.least)) : 0;
    let late = 0, most = 0, behind = 0;
    if (raw.length) {
      late = Math.max(0, Math.round(Math.min(...raw) - best));
      most = Math.max(0, Math.round(Math.max(...raw) - best));
    }
    if (this.recent.length) {
      const all = sorted(this.recent.map((frame) => frame.raw));
      behind = Math.max(0, Math.round(all[Math.floor(all.length / 4)] - best));
      this.lately = { late: behind, most: Math.max(0, Math.round(all[all.length - 1] - best)), at: now };
      if (raw.length) {
        this.spell.behind.push(behind);
        this.spell.most = Math.max(this.spell.most, most);
      }
    } else {
      this.lately = { late: 0, most: 0, at: 0 };
    }
    // With nothing arriving there is nothing to say more than once a second.
    // But packets arriving with no picture shown is a picture stuck on the
    // way, and that is when the laptop most needs to hear how much is
    // getting through: then every fifth of a second, as usual.
    if (!raw.length && !lost && !got && now - this.told < 1000) return;
    this.told = now;
    // "x" says that late packets are counted back out of "lost". "at" is
    // this phone's clock: over a line in trouble these reports arrive in
    // clumps, and the laptop has to know how far apart they were made.
    // The last second's frames ("q", "n") go only while the latest of them
    // was shown lately: once none has been for a while they are from before
    // the trouble, and a laptop would read the picture as arriving well.
    // (Not only with a report that has a frame of its own: at seven frames
    // a second one report in four has none, and the rate would climb
    // slower. And by when it was shown, not when it arrived: while a video
    // plays, frames are held a while after arriving, on purpose.)
    const report = { t: 'seen', late, most, frames: raw.length, lost, got, bt: total, at: Math.round(now), x: 1 };
    const latest = this.recent.length ? this.recent[this.recent.length - 1].shown : -Infinity;
    if (now - latest <= 2 * EVERY_MS) Object.assign(report, { q: behind, n: this.recent.length });
    else report.n = 0;
    if (whole != null) report.fr = whole;
    // The size the phone shows the picture at: a decoder that has kept the
    // old size after a change draws the new picture garbled, and the laptop
    // then sends it whole again (from 0.7.2).
    if (video && video.frameWidth && video.frameHeight) Object.assign(report, { fw: video.frameWidth, fh: video.frameHeight });
    // Whole pictures shown so far: the laptop sends no other while one is
    // on its way and not yet shown (from 0.7.3).
    if (video && video.keyFramesDecoded != null) report.kd = video.keyFramesDecoded;
    session.send(JSON.stringify(report), true);
  }
}
