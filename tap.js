// The picture's frames, taken as they come off the network. Runs as a worker.
//
// A browser plays what WebRTC brings it all by itself: it puts the packets
// together into frames, and its own player decodes and shows them. On a
// phone that player is the slow part. In the Android app it showed about
// half of what arrived at 1920 by 1080 and sixty a second, and at a hundred
// and twenty it lost its place every few seconds. The network and the
// phone's chip both do far more. So the frames are taken here, between the
// two, and go to a quicker player:
//
//   'app'     the Android app's own (Picture.java): the phone's hardware
//             decoder, drawing straight to the glass in step with the panel;
//   'codecs'  the browser's decoder asked directly, from here, its pictures
//             written into a track the page shows as it would the laptop's;
//   'pass'    back to the browser's own player, as if this were not here.
//
// With either of the first two the browser's own player gets none of the
// picture. It is kept busy with grey pictures all the same ("the browser's
// player kept busy", below), because a browser whose player sits idle loses
// frames. It counts none of the real frames, so the counting is done here
// and told to the page ten times a second: what arrived, what was decoded
// and when.
//
// A frame comes out of the browser whole and in order: one whose packets
// are not all there waits, and so does every frame behind it. The one thing
// that overtakes is a whole picture, and the laptop's grey ones are that
// (`place`, below). What else can happen is that a player loses its place
// (too far behind, a decoder that gave up); then nothing goes to it until
// the next whole picture, and the page asks the laptop for one.

'use strict';

/** What a frame handed to the app begins with: kind, flags, size, stamp. */
const HEAD = 14;
/** A decoder whose oldest frame has waited this long is not keeping up: start again from a whole picture. */
const BEHIND_MS = 500;
/** Not two requests for a whole picture within this long. */
const ASK_EVERY_MS = 250;
/** A decoder that lost its place this often within `GIVES_UP_MS` is given up on. */
const GIVES_UP = 4;
const GIVES_UP_MS = 10000;
/**
 * One that fell behind is another matter: the laptop answers that by sending
 * fewer frames a second, a step after every third time, and that is to be
 * given the time to help. Given up on only if it never does.
 */
const BEHIND_GIVES_UP = 30;
const BEHIND_GIVES_UP_MS = 60000;
/**
 * A frame that never came (`counted`) is the line's doing, and a whole
 * picture mends it. This many in a minute is something else gone wrong.
 */
const MISSING_GIVES_UP = 60;
/** The app's player says how it goes ten times a second. Silent this long with frames going to it, it is not there. */
const SILENT_MS = 1000;

let mode = 'pass';
let skew = 0;                 // this clock against the page's
let app = null;               // the app's player: a port
let epoch = 0;                // which start of it its word is about
let heardAt = 0;              // when it last said anything
let glass = null;             // the track the page shows: a writer
let decoder = null;
let shape = '';               // what the decoder is set up for
let waiting = true;           // for a whole picture: nothing can be decoded before one
let asked = -1e9;
let hold = 0;                 // ms a frame is kept before it goes on, while a video plays
let own = 0;                  // ms a frame is kept by how unevenly they arrive (`even`)
/** How late each frame of the last few seconds arrived, against the best of them: [when, ms]. */
let lates = [];
let evened = 0;
let handed = null;            // the last frame handed to the player: when, and its ticks

// A line that hands frames over in bunches (a Wi-Fi repeater does, and a
// line with a queue on it) has the picture stand and then jump: a player
// can only show a frame once it has it. So frames are kept here, before the
// decoder, for as long as 95 in 100 of the last few seconds' came late, and
// handed on by the laptop's clock for them: the picture is that much later
// and even. On a line where they come within EVEN_FROM_MS of their time
// nothing is kept: a player's own evening out is enough for that
// (Picture.java). It rises at once and falls slowly, a millisecond at a
// time, so that the picture is not seen to speed up.
//
// That was 24 ms up to 0.11.1, from when the app's player kept four decoded
// frames for the glass, some 20 ms of evening out. From 0.10.3 it keeps two,
// one redraw's worth, and one where its decoder ran short of frames to hand
// out, which is none at all. So on a line where 95 in 100 frames came
// within 9 to 23 ms of their time nobody evened anything out. The user's
// phone from outside on 2026-12-14 was on such a line for twenty minutes:
// "95 in 100 frames arrive within 17 ms of their time and each is kept 0 ms",
// 142 frames a second reaching it, 82 of them on a glass redrawn 120 times,
// and the picture standing 20 ms and more one to two times a second, all
// session ("a lot of stuttering"). From 0.11.2 it is what one redraw of a
// fast panel covers. Whoever would sooner have the picture those few
// milliseconds earlier and take it as it comes says so in the settings
// (`even`, off), and has the 24 ms back.
//
// On the made-up repeater's line (tools/test_rate.mjs repeater 30, a game
// at 120 a second) the picture stood 271 times in half a minute, 13 s in
// all, with nothing kept, and reached the decoder 69 ms after the screen
// at the middle; kept up to 60 ms, 88 times and 5.8 s, at 91 ms; up to
// 100, 36 times and 2.6 s, at 113 ms. EVEN_MOST_MS is between the two: a
// game wants the picture soon as well as even.
const EVEN_OVER_MS = 4000;
const EVEN_FROM_MS = 8;
const EVEN_QUICK_FROM_MS = 24;
let evenFrom = EVEN_FROM_MS;  // how late 95 in 100 come before any is kept (`even`)
const EVEN_MOST_MS = 80;
const EVEN_EVERY_MS = 200;
const EVEN_FALLS_MS = 1;
// A frame handed to the player this much later after the one before it than
// their stamps put the two apart: the picture stood, and the eye sees it.
const ROUGH_MS = 20;
let probe = false;
let accel = '';               // for a test: "prefer-hardware" or "prefer-software"
let lapses = [];
let behinds = [];
let misses = [];
/**
 * How many of the lowest bits of a frame's stamp count the frames, where
 * the laptop said it does that (0: it did not), and the last frame's count.
 *
 * The browser hands a frame on only when every packet before it has come,
 * but it forgets a packet that has been missing for a thousand packets and
 * hands on what follows as if nothing were. Its own player knows better, by
 * the packets' numbers. Here there are frames and no packets, so the laptop
 * numbers the frames: one whose number does not follow the last one's comes
 * after a frame that never did, and decoding it would draw on a picture that
 * is not the one it was made from.
 */
let counted = 0;
let chain = null;
/**
 * The stamp of the last frame that went on to the player. A frame from
 * before a whole picture can come after it: a packet of it was missing, the
 * whole picture went by, and the packet was sent again. The browser hands
 * such a frame on all the same (its own player lets it go). Decoded, it
 * would draw an old picture over the new one and spoil every frame after.
 */
let lastOn = null;

/**
 * Going on from an older frame (src/rtc/kept.rs, from 0.11.3).
 *
 * A frame is built on the one before it, so one that came with a packet
 * missing holds up every frame behind it until the packet has been sent
 * again. A laptop whose encoder can keep a frame for long does better: told
 * which frames this player has (`has`, a few times a second), it answers a
 * request for a packet with a frame built on an older frame that is among
 * them, and on nothing else. Such a frame begins with a note that says how
 * far back that older frame was (`built`). If this player has it, the frame
 * is as good as a whole picture: the player goes on from it and lets go
 * what it was waiting for, which the laptop does not send again.
 *
 * `keeps`: the laptop does this. `since`: the stamp of the whole picture
 * this player's unbroken run of frames began with.
 */
let keeps = false;
let since = null;
let hadAt = 0;
/** When this player last went on from such a frame, and how often its decoder stopped right after one. */
let fromAt = 0;
let fromBad = 0;
const HAS_EVERY_MS = 50;
const RUN_MOST = 3 * 3600 * 90000;
const FROM_SUSPECT_MS = 1500;
const NOTE = Uint8Array.from('Connecta-kept-01', (c) => c.charCodeAt(0));

/** The note in front of a frame built on an older one: how many ticks back that one was, and where the note ends. */
function built(data) {
  const bytes = new Uint8Array(data, 0, Math.min(data.byteLength, 48));
  outer: for (let i = 5; i < 12 && i + 22 <= bytes.length; i++) {
    for (let k = 0; k < 16; k++) if (bytes[i + k] !== NOTE[k]) continue outer;
    let back = 0;
    for (let k = 16; k < 21; k++) back = back * 128 + (bytes[i + k] & 0x7f);
    // Taken off only if a unit of the frame begins right behind it.
    const end = i + 22;
    const next = bytes.subarray(end, end + 4);
    const begins = next[0] === 0 && next[1] === 0 && (next[2] === 1 || (next[2] === 0 && next[3] === 1));
    return { back: back >>> 0, end: begins ? end : 0 };
  }
  return null;
}

/** Whether the frame with this stamp is one of this player's unbroken run. */
const has = (stamp) => since !== null && lastOn !== null && ((stamp - since) | 0) >= 0 && ((lastOn - stamp) | 0) >= 0;

const clock = { last: null, ticks: 0 };
/** Gone to a player and not heard of since: { us, at, stamp }. */
let sent = [];
/** Decoded since the page was last told: when each arrived, and its stamp. */
let done = [];
/** Kept back (`hold`): { due, ... }. */
let line = [];
let timer = 0;
/** The least a frame's arrival was ahead of its stamp, in each of the last few stretches of 5 s. */
let slots = [];
const count = {
  arrived: 0, bytes: 0, fed: 0, decoded: 0, wholes: 0, shown: 0, skipped: 0, left: 0, lapses: 0,
  width: 0, height: 0, took: 0, glass: 0, queue: 0, most: 0, name: '', hz: 0, hold: 0, stalls: 0, stalled: 0, timed: 0, missed: 0, stale: 0, stood: 0, greys: 0, held: 0, vain: 0,
  kept: 0, late: 0, rough: 0, roughMs: 0, dec: 0, out: 0, from: 0, lone: 0,
};
let lastAt = null;
let gaps = [];
let stamps = [];
let lastStamp = -1;
const text = new TextDecoder('x-user-defined');

const at = () => performance.now() + skew;

/**
 * When a frame's last packet came, on the page's clock. The browser says
 * (`receiveTime`), where it does: this worker gets to a frame a little
 * after, and later still when it is busy, and the laptop reads how late
 * frames arrive as how the line is doing. Whether the browser's figure is on
 * this worker's clock or the page's is found from the figures themselves: a
 * frame cannot have come after it was handed over.
 */
let pageClock = false;
function came(about, now) {
  const told = about.receiveTime;
  if (typeof told !== 'number' || !(told > 0)) return now;
  if (!pageClock && now - (told + skew) < -2) pageClock = true;
  const when = pageClock ? told : told + skew;
  if (when > now + 2 || now - when > 1000) return now;
  count.timed++;
  return Math.min(when, now);
}

function fresh() {
  waiting = true;
  chain = null;
  since = null;
  lastOn = null;
  clock.last = null;
  clock.ticks = 0;
  sent = [];
  line = [];
  queue = [];
  kept = [];
  lastGrey = null;
  slots = [];
  lates = [];
  own = 0;
  handed = null;
  lastAt = null;
  if (timer) clearTimeout(timer);
  timer = 0;
}

function needKey(now, behind) {
  if (now - asked < ASK_EVERY_MS) return;
  asked = now;
  postMessage({ t: 'need', behind: !!behind });
}

function closeDecoder() {
  if (newest) newest.close();
  newest = null;
  if (decoder && decoder.state !== 'closed') try { decoder.close(); } catch (_) {}
  decoder = null;
  shape = '';
}

/** Back to the browser's own player, for good: this one cannot do it. */
function fail(why) {
  if (mode === 'pass') return;
  mode = 'pass';
  settling = stood;
  stood = false;
  closeDecoder();
  fresh();
  postMessage({ t: 'fail', why: String(why).slice(0, 200) });
}

/** The player lost its place: nothing more until a whole picture. */
function lapse(why, now) {
  count.lapses++;
  waiting = true;
  chain = null;
  since = null;
  // The decoder stopped right after a frame built on an older one, and not
  // for the first time: this decoder makes nothing of them. The laptop is
  // told, and sends none from here on. (One that fell behind did not stop:
  // such a frame comes at a bad moment of the line, and so do frames in
  // bunches.)
  if (why !== 'missing' && why !== 'behind' && keeps && fromAt && now - fromAt < FROM_SUSPECT_MS) {
    fromAt = 0;
    if (++fromBad >= 2) {
      keeps = false;
      postMessage({ t: 'kept', why: 'its decoder stopped after such a frame twice' });
    }
  }
  sent = [];
  line = [];
  // A whole picture is asked for: what was kept for the frames before it is not waited for.
  flush(true);
  kept = [];
  if (why === 'behind') {
    behinds = behinds.filter((t) => now - t < BEHIND_GIVES_UP_MS);
    behinds.push(now);
    if (behinds.length >= BEHIND_GIVES_UP) return fail(why);
  } else if (why === 'missing') {
    misses = misses.filter((t) => now - t < BEHIND_GIVES_UP_MS);
    misses.push(now);
    if (misses.length >= MISSING_GIVES_UP) return fail('frames keep going missing');
  } else {
    lapses = lapses.filter((t) => now - t < GIVES_UP_MS);
    lapses.push(now);
    if (lapses.length >= GIVES_UP) return fail(why);
  }
  if (mode === 'codecs') closeDecoder();
  needKey(now, why === 'behind');
}

// ------------------------------------------------------------ the app's

/** Tells the app's player to start over, as the picture's player (`on`) or not. */
function start(on) {
  epoch = (epoch % 50000) + 1;
  count.decoded = 0;
  heardAt = at();
  try { app.postMessage((on ? '\u0002' : '\u0003') + String.fromCharCode(epoch)); } catch (_) {}
}

/**
 * What the app's player says, a few times a second: frames out of its
 * decoder so far ("d"), whole ones of them ("k"), the stamp of the last
 * ("t", microseconds), how many it showed ("r") and how many it let go for
 * a newer one ("x"), the picture's size, ms the frames took to decode
 * ("ms") and from arriving to going on the glass ("g"), how many wait for
 * the decoder, and the decoder's name. "b" (from 0.10.4): frames have
 * waited that many ms for a place at the decoder, or with 0 none waits any
 * longer, said at once and not with the counts' turn. "need": it lost its
 * place. "fail": it cannot play this at all. "o": what it took to open the
 * decoder, when the first try did not do it (from 0.10.2), for the log.
 */
function heard(word) {
  let m = null;
  try { m = JSON.parse(word); } catch (_) { return; }
  // Its word of a session or a player before this one says nothing now.
  if (!m || mode !== 'app' || m.e !== epoch) return;
  heardAt = at();
  if (m.fail) return fail(m.fail);
  if (m.o) postMessage({ t: 'say', what: 'the app\'s player opened its decoder at ' + String(m.o).slice(0, 180) });
  if (m.s) postMessage({ t: 'say', what: 'the app\'s player ' + String(m.s).slice(0, 760) });
  if (m.c) postMessage({ t: 'say', what: 'the app\'s player has ' + String(m.c).slice(0, 220) });
  if (typeof m.d === 'number') {
    const more = Math.max(0, m.d - count.decoded);
    settle(m.t, more);
    count.decoded = m.d;
    count.wholes = m.k || 0;
    count.shown = m.r || 0;
    count.skipped = m.x || 0;
    count.width = m.w || 0;
    count.height = m.h || 0;
    count.took = m.ms || 0;
    count.glass = m.g || 0;
    count.queue = m.q || 0;
    count.hz = m.hz || 0;
    count.hold = m.hold || 0;
    count.hw = !!m.hw;
    // Pictures that came on the glass late enough to be seen standing, and for how many ms in all.
    count.stalls = m.f || 0;
    count.stalled = m.fm || 0;
    // In the decoder alone, of what `took` counts from arriving; and how late 9 in 10 come out of it.
    count.dec = m.dms || 0;
    count.out = m.lp || 0;
    if (m.n) count.name = String(m.n).slice(0, 60);
  }
  if (typeof m.b === 'number') postMessage({ t: 'ease', ms: Math.max(0, m.b | 0), waiting: m.q | 0, burst: m.b > 0 && bunched(m.q | 0) });
  if (m.need) lapse(m.need === 2 ? 'behind' : 'lost its place', at());
}

/**
 * Whether the last `n` frames handed to the player went to it in well
 * under the time they span in the stream: a burst, frames that waited
 * behind a hold-up on the line. A decoder that has those waiting at its
 * door is not short of speed (`Easing` in `src/rtc/session.rs`). Told
 * here, by this worker's clock: the app's player sees a frame only when
 * its one thread gets to it, and frames that waited for that thread look
 * like a burst to it.
 */
function bunched(n) {
  if (n < 4 || sent.length < n) return false;
  const first = sent[sent.length - n], last = sent[sent.length - 1];
  const span = (last.ticks - first.ticks) / 90;
  return span > 0 && last.fed - first.fed < span * 0.6;
}

/** Frames up to the one stamped `us` are through the decoder, the last `more` of them decoded. */
function settle(us, more) {
  let upTo = 0;
  while (upTo < sent.length && sent[upTo].us <= us) upTo++;
  const out = sent.splice(0, upTo);
  for (const frame of out.slice(Math.max(0, out.length - more))) done.push(frame.at, frame.stamp);
}

// ------------------------------------------------------- the browser's

/** "avc1." and the three bytes that follow the start of the picture's settings. */
function avc(bytes) {
  for (let i = 0; i + 7 < bytes.length && i < 256; i++) {
    if (bytes[i] === 0 && bytes[i + 1] === 0 && bytes[i + 2] === 1 && (bytes[i + 3] & 0x1f) === 7) {
      return 'avc1.' + [bytes[i + 4], bytes[i + 5], bytes[i + 6]].map((b) => b.toString(16).padStart(2, '0')).join('');
    }
  }
  return 'avc1.640032';
}

/** Whether a whole picture is H.265: its first part is then the "video parameter set". */
function hevc(bytes) {
  for (let i = 0; i + 4 < bytes.length && i < 64; i++) {
    if (bytes[i] === 0 && bytes[i + 1] === 0 && bytes[i + 2] === 1) return ((bytes[i + 3] >> 1) & 0x3f) === 32;
  }
  return false;
}

function setUp(frame) {
  const name = frame.hevc ? 'hev1.1.6.L153.B0' : avc(new Uint8Array(frame.data));
  const want = name + ' ' + frame.width + 'x' + frame.height;
  if (decoder && decoder.state === 'configured' && want === shape) return;
  closeDecoder();
  const mine = (decoder = new VideoDecoder({
    output: (picture) => { if (decoder === mine) show(picture); else picture.close(); },
    error: (e) => { if (decoder === mine) lapse(String((e && e.message) || e), at()); },
  }));
  decoder.configure(accel ? { codec: name, optimizeForLatency: true, hardwareAcceleration: accel } : { codec: name, optimizeForLatency: true });
  shape = want;
  count.name = name;
}

function show(picture) {
  count.decoded++;
  count.width = picture.displayWidth;
  count.height = picture.displayHeight;
  const mine = sent.find((frame) => frame.us === picture.timestamp);
  const since = mine ? mine.at : at();
  if (mine) {
    count.took += at() - mine.fed;
    if (mine.key) count.wholes++;
  }
  settle(picture.timestamp, 1);
  if (probe) read(picture);
  // One picture to the page for each time the glass is drawn, the newest
  // there is: a decoder has only so many pictures to hand out, and gets one
  // back when it is let go of. Kept until the page had shown them all, a
  // decoder that could make 240 a second made as many as the panel shows.
  if (open) {
    open = false;
    paint(picture, since);
  } else {
    if (newest) {
      count.skipped++;
      newest.close();
    }
    newest = picture;
    newestSince = since;
  }
  if (!drawing) drawing = tick(drawn);
}

let open = true;              // nothing has gone to the page since the glass was last drawn
let newest = null;            // decoded and waiting for the glass to be drawn
let newestSince = 0;          // when its frame arrived
let drawing = 0;
const tick = typeof requestAnimationFrame === 'function' ? (then) => requestAnimationFrame(then) : (then) => setTimeout(then, 8);

function paint(picture, since) {
  if (!glass) return picture.close();
  count.shown++;
  count.glass += Math.max(0, at() - since);
  glass.write(picture).catch(() => {});
}

function drawn() {
  drawing = 0;
  if (!newest) {
    open = true;
    return;
  }
  const picture = newest;
  newest = null;
  paint(picture, newestSince);
  drawing = tick(drawn);
}

/**
 * For the test rig: the made-up screen writes its clock into its top left
 * corner as a row of squares (src/media/bench.rs). How long each new
 * picture took from there to decoded here.
 */
async function read(picture) {
  // One at a time: a picture kept for reading is one the decoder cannot use again yet.
  if (read.busy) return;
  read.busy = true;
  const wall = performance.timeOrigin + performance.now();
  const s = picture.displayWidth / 1920;
  const w = (Math.ceil(680 * s) + 1) & ~1, h = (Math.ceil(40 * s) + 1) & ~1;
  let copy = null;
  try {
    copy = picture.clone();
    const px = new Uint8Array(w * h * 4);
    await copy.copyTo(px, { rect: { x: 0, y: 0, width: w, height: h }, format: 'RGBX' });
    const bit = (n) => {
      const x = Math.floor((8 + n * 24 + 12) * s), y = Math.floor(20 * s);
      const i = (y * w + x) * 4;
      return (px[i] + px[i + 1] + px[i + 2]) / 3 > 128;
    };
    if (!bit(0) || bit(1) || !bit(26)) return;
    let ms = 0;
    for (let n = 2; n < 26; n++) ms = ms * 2 + (bit(n) ? 1 : 0);
    if (ms === lastStamp) return;
    lastStamp = ms;
    const took = (Math.round(wall) - ms) & 0xffffff;
    if (took < 10000) stamps.push(took);
  } catch (_) {
  } finally {
    if (copy) copy.close();
    read.busy = false;
  }
}

// ------------------------------------------------------------- frames

/** One frame to the player. */
function feed(frame) {
  count.fed++;
  frame.fed = at();
  if (handed) {
    const stood = frame.fed - handed.at - (frame.ticks - handed.ticks) / 90;
    if (stood > ROUGH_MS && stood < 5000) {
      count.rough++;
      count.roughMs += Math.round(stood);
    }
  }
  handed = { at: frame.fed, ticks: frame.ticks };
  sent.push(frame);
  if (sent.length > 600) sent.splice(0, sent.length - 600);
  try {
    if (mode === 'app') {
      const bytes = new Uint8Array(HEAD + frame.data.byteLength);
      const view = new DataView(bytes.buffer);
      bytes[0] = 1;
      bytes[1] = (frame.key ? 1 : 0) | (frame.hevc ? 2 : 0);
      view.setUint16(2, frame.width, true);
      view.setUint16(4, frame.height, true);
      view.setUint32(6, frame.us % 4294967296, true);
      view.setUint32(10, Math.floor(frame.us / 4294967296), true);
      bytes.set(new Uint8Array(frame.data), HEAD);
      // A port to the app carries text and nothing else: one character a
      // byte, in an alphabet that keeps all 256 apart.
      app.postMessage(text.decode(bytes));
    } else {
      if (frame.key) setUp(frame);
      decoder.decode(new EncodedVideoChunk({ type: frame.key ? 'key' : 'delta', timestamp: frame.us, data: frame.data }));
      count.queue = decoder.decodeQueueSize;
      if (sent.length > 1 && frame.fed - sent[0].fed > BEHIND_MS) lapse('behind', frame.at);
    }
  } catch (e) {
    lapse(String((e && e.message) || e), frame.at);
  }
}

function pump() {
  timer = 0;
  const now = at();
  while (line.length && (Math.max(hold, own) <= 0 || line[0].due <= now || line.length > 400)) feed(line.shift());
  if (line.length) timer = setTimeout(pump, Math.max(1, line[0].due - now));
}

// ------------------------------------------- the browser's player kept busy
//
// The browser gathers a frame's packets in a store that it tidies only when
// its own player has decoded a frame: everything up to that frame is swept
// out, and a packet from before it that comes again is turned away. A player
// that decodes nothing leaves the store untidied. Then a packet that comes
// twice (sent again when a repair packet had already made it good, or only
// late and asked for meanwhile) stays in it after its frame has gone, and
// 2048 packets on the packet due for its place finds the place taken: the
// browser empties the whole store, the frame being gathered with it, and the
// next frame is handed on as if nothing were missing. On a line that loses
// one packet in two hundred that was a frame gone every second or two. The
// store also empties itself once every 32 768 packets, lost or not.
//
// So the browser's player is given something to decode: for every frame the
// browser hands over, a whole picture of plain grey, 320 by 240 and a few
// hundred bytes, goes back to it in the frame's place. It decodes that, the
// store is tidied, and it stops asking for whole pictures. Nobody sees the
// grey: the page shows this player's picture, not the browser's.
//
// For every frame, and not for one in four of a quick stream, which was
// tried (0.10.2): a frame that does not go back is a frame missing to the
// browser, which takes each frame to be drawn on the one before, and waits
// for a whole picture. On every made-up line the stand-in phone then asked
// for a whole picture 21 to 36 times in three quarters of a minute, where
// it asks 0 to 2 times.

/** Bits, most significant first, as H.264 writes its headers. */
function bits() {
  const out = [];
  let byte = 0;
  let n = 0;
  const put = (value, length) => {
    for (let i = length - 1; i >= 0; i--) {
      byte = (byte << 1) | ((value >>> i) & 1);
      if (++n === 8) {
        out.push(byte);
        byte = 0;
        n = 0;
      }
    }
  };
  // An unsigned Exp-Golomb number.
  const ue = (v) => {
    const length = 32 - Math.clz32(v + 1);
    put(0, length - 1);
    put(v + 1, length);
  };
  const end = () => {
    put(1, 1);
    while (n) put(0, 1);
    return out;
  };
  return { put, ue, end };
}

/** One NAL unit behind a start code, with no three bytes in it that read as one. */
function unit(head, body) {
  const out = [0, 0, 0, 1, head];
  let zeros = 0;
  for (const b of body) {
    if (zeros >= 2 && b <= 3) {
      out.push(3);
      zeros = 0;
    }
    out.push(b);
    zeros = b === 0 ? zeros + 1 : 0;
  }
  return out;
}

/**
 * A whole H.264 picture of 320 by 240, plain grey, in 328 bytes: every
 * macroblock predicted flat from its neighbours, with nothing added.
 * `id` (0 or 1) tells two of them in a row apart, as the format asks.
 */
function grey264(id) {
  const [wide, high] = [20, 15];
  const sps = bits();
  sps.put(66, 8); // the plainest profile,
  sps.put(0xc0, 8); // constrained,
  sps.put(31, 8); // level 3.1
  sps.ue(0);
  sps.ue(0); // frame numbers of 4 bits
  sps.ue(2); // shown in the order decoded
  sps.ue(1); // one picture to refer to
  sps.put(0, 1);
  sps.ue(wide - 1);
  sps.ue(high - 1);
  sps.put(1, 1); // frames, not fields
  sps.put(1, 1);
  sps.put(0, 1); // not cropped
  sps.put(0, 1); // nothing more said
  const pps = bits();
  pps.ue(0);
  pps.ue(0);
  pps.put(0, 1); // CAVLC
  pps.put(0, 1);
  pps.ue(0);
  pps.ue(0);
  pps.ue(0);
  pps.put(0, 1);
  pps.put(0, 2);
  pps.ue(0);
  pps.ue(0);
  pps.ue(0);
  pps.put(1, 1); // the slice says whether edges are smoothed
  pps.put(0, 1);
  pps.put(0, 1);
  const slice = bits();
  slice.ue(0); // from the first macroblock
  slice.ue(7); // all of it intra
  slice.ue(0);
  slice.put(0, 4); // frame number
  slice.ue(id);
  slice.put(0, 2);
  slice.ue(0);
  slice.ue(1); // no smoothing of edges
  // 16 by 16, predicted as the mean of its neighbours; chroma the same; no
  // change of step; no coefficients.
  for (let i = 0; i < wide * high; i++) slice.put(0x27, 8);
  return new Uint8Array([...unit(0x67, sps.end()), ...unit(0x68, pps.end()), ...unit(0x65, slice.end())]).buffer;
}

const GREY264 = [grey264(0), grey264(1)];
/**
 * The same in H.265, which is not written by hand so easily: the first
 * frame the laptop's own encoder (NVIDIA's) made of a grey screen of 320
 * by 240, with its parameter sets. 148 bytes.
 */
const GREY265 = Uint8Array.from(atob('AAAAAUABDAH//wFgAAADAJAAAAMAAAMAP6wJAAAAAUIBAQFgAAADAJAAAAMAAAMAP6AKCAQHxOWtKQhGS4wFCAgICCAAAAMAIAAAB4EAAAABRAHA98DMkAAAAAEmAa8K4ECj7/bTAYcw/ao/tJmIXsdwAAADAAADAAADAAADAAADAAADAAADADkFcp//3n+huEACfg=='), (c) => c.charCodeAt(0)).buffer;

/** Whether the browser's player is handed stand-in pictures, and whether it was since it last got real ones. */
let standing = true;
let stood = false;
/**
 * The browser's player takes over from this one: it has had stand-in
 * pictures, and the next real frame it can start from is a whole picture.
 */
let settling = false;

/** One frame back to the browser's player: a grey picture of the laptop's as it is, any other as a stand-in. */
function give(entry) {
  try {
    // A copy each time: the browser may take the bytes it is given for its own.
    if (!entry.grey) entry.frame.data = (entry.hevc ? GREY265 : GREY264[count.stood & 1]).slice(0);
    const done = entry.back.write(entry.frame);
    if (done && done.catch) done.catch(() => {});
    if (entry.grey) count.greys++;
    else count.stood++;
    stood = true;
  } catch (_) {}
}

function busy(frame, back, h265) {
  if (!standing) return;
  const entry = { frame, back, hevc: h265, grey: null };
  if (!queue.length) return give(entry);
  queue.push(entry);
  if (queue.length > 600) flush(true);
}

// Busy as that keeps it, the browser's player still loses its place now and
// then: more than eight frames waiting for its decoder is enough, a thirtieth
// of a second's worth at 240 a second. From there it refuses every frame
// that did not arrive as a whole picture, the stand-ins with the rest, the
// store goes untidied again, and it asks the laptop for a whole picture. The
// laptop sends it one of these grey ones (src/rtc/grey.rs), which comes as a
// frame between two of the picture's and is none of them: it goes to the
// browser's player as it is and nowhere else.

const tail = (bytes, n) => new Uint8Array(bytes).slice(-n);
const SENT264 = tail(GREY264[1], 48);
const SENT265 = tail(GREY265, 48);

/** Whether a whole picture is the laptop's grey one. A real one of so few bytes does not end as it does. */
function grey(data) {
  if (data.byteLength > 420 || data.byteLength < 100) return false;
  const end = tail(data, 48);
  return [SENT264, SENT265].some((known) => known.every((b, i) => b === end[i]));
}

/**
 * A grey picture is a whole picture to the browser, and the browser hands a
 * whole picture on at once, whatever is missing before it, and stops holding
 * back the frames behind it for what is missing. Given to its player there
 * and then, the store would be tidied up to it, and a frame still waiting
 * for a packet to be sent again would be gone for good. So a grey picture
 * that comes before the frame it left the laptop behind (its stamp is one
 * step of the count after that frame's) is kept here until that frame has
 * gone on, and the frames that come behind it meanwhile are kept too and go
 * on to this player in their order after.
 *
 * The browser takes frames back only in the order it handed them over: one
 * given back after a later one is dropped without a word. So while a grey
 * picture is kept, everything for the browser's player waits behind it
 * (`queue`), and goes in the order it came. The frames the grey picture
 * overtook then reach the browser's player after it and mean nothing to it
 * any more, which is as well: they are stand-ins.
 *
 * Not for longer than this: then the frames before it are not coming.
 */
const OVERTAKEN_MS = 500;
/** For the browser's player, behind a grey picture kept back: { frame, back, hevc, grey: { behind, at } or null }. The first is always a grey one. */
let queue = [];
/** The frames for this player that came behind it. */
let kept = [];
/** The stamp of the last grey picture: the same one can come twice. */
let lastGrey = null;

/** Whether the frame a grey picture was sent behind has gone on, or a later one. */
const passed = (g) => lastOn !== null && ((lastOn - g.behind) | 0) >= 0;

/** What waits for the browser's player goes to it, up to a grey picture whose turn has not come (`all`: that too). */
function flush(all) {
  while (queue.length && (all || !queue[0].grey || passed(queue[0].grey))) give(queue.shift());
}

/** How long frames are kept for evenness, from how late the last few seconds' came (`EVEN_FROM_MS`). */
function even(now) {
  if (now - evened < EVEN_EVERY_MS) return;
  evened = now;
  let from = 0;
  while (from < lates.length && now - lates[from][0] > EVEN_OVER_MS) from++;
  if (from) lates.splice(0, from);
  // Too few to go by: a screen that holds still.
  let usual = 0;
  if (lates.length >= 40) {
    const sorted = lates.map((l) => l[1]).sort((a, b) => a - b);
    usual = sorted[Math.floor(sorted.length * 0.95)];
  }
  const aim = usual < evenFrom ? 0 : Math.min(usual, EVEN_MOST_MS);
  own = aim > own ? own + (aim - own) / 2 : Math.max(aim, own - EVEN_FALLS_MS);
  if (own < 0.5) own = 0;
  count.kept = Math.round(Math.max(hold, own));
  count.late = Math.round(usual);
  if (!Math.max(hold, own) && line.length) {
    if (timer) clearTimeout(timer);
    pump();
  }
}

/** A frame in its turn: on to the player, now or when it is due. */
function go(item) {
  lastOn = item.stamp;
  const keep = Math.max(hold, own);
  if (keep > 0 || line.length) {
    item.due = item.ticks / 90 + Math.min(...slots.map((s) => s.least)) + keep;
    line.push(item);
    if (!timer) pump();
  } else {
    feed(item);
  }
}

/** After a frame went on: what waited for it, for the browser's player and for this one. */
function release(now) {
  const mask = (1 << counted) - 1;
  for (;;) {
    flush(false);
    if (!kept.length || kept[0].n !== ((chain + 1) & mask)) break;
    const item = kept.shift();
    chain = item.n;
    go(item);
  }
  // Frames kept, and nothing left that they were kept for: one before them never came.
  if (kept.length && !queue.length) gone(now);
}

function gone(now) {
  count.left += kept.length;
  count.missed++;
  kept = [];
  lapse('missing', now);
}

/** The frames a grey picture overtook have had their time. */
function overdue(now) {
  if (!queue.length || now - queue[0].grey.at < OVERTAKEN_MS) return;
  count.vain++;
  flush(true);
  if (kept.length) gone(now);
}

function place(item, now) {
  if (counted) {
    const mask = (1 << counted) - 1;
    if (item.key) {
      // A whole picture: nothing from before it is of use behind it.
      flush(true);
      count.left += kept.length;
      kept = [];
      since = item.stamp;
    } else if (chain !== null && item.n !== ((chain + 1) & mask)) {
      if (item.from !== null && has(item.from)) {
        // Built on an older frame this player has (`keeps`): as good as
        // a whole picture. What was waited for is not coming.
        flush(true);
        count.left += kept.length;
        kept = [];
        count.from++;
        fromAt = now;
      } else {
        if (item.from === null && queue.length) {
          kept.push(item);
          if (kept.length > 400) {
            flush(true);
            gone(now);
          }
          return;
        }
        // Built on a frame this player has not: nothing to be done with it.
        if (item.from !== null) count.lone++;
        count.left++;
        count.missed++;
        return lapse('missing', now);
      }
    }
    chain = item.n;
  }
  go(item);
  if (queue.length || kept.length) release(now);
  // The laptop is told which frames this player has (`keeps`). Stamps
  // come round again after thirteen hours: a run longer than three is
  // said to have begun three hours ago.
  if (since !== null && lastOn !== null && ((lastOn - since) | 0) > RUN_MOST) since = (lastOn - RUN_MOST) | 0;
  if (keeps && since !== null && now - hadAt >= HAS_EVERY_MS) {
    hadAt = now;
    postMessage({ t: 'has', a: since, b: lastOn });
  }
}

function take(frame, back) {
  const now = at();
  const data = frame.data;
  overdue(now);
  if (frame.type === 'key' && grey(data)) {
    // To the browser's player while it is the one kept busy; to one that
    // shows the picture it would be a grey flash.
    if (mode === 'pass' || !standing) return;
    const about = frame.getMetadata ? frame.getMetadata() : {};
    const stamp = (about.rtpTimestamp != null ? about.rtpTimestamp : frame.timestamp) >>> 0;
    if (lastGrey !== null && ((stamp - lastGrey) | 0) <= 0) return;
    lastGrey = stamp;
    // The stamp of the frame it was sent behind: one step of the count before its own (session.rs).
    const entry = { frame, back, hevc: false, grey: { behind: (stamp - (1 << counted)) >>> 0, at: now } };
    // That frame has gone on, or a later one: nothing was overtaken.
    if (!queue.length && (!counted || waiting || passed(entry.grey))) return give(entry);
    if (!queue.length) count.held++;
    queue.push(entry);
    return;
  }
  count.arrived++;
  count.bytes += data.byteLength;
  if (lastAt !== null) {
    const gap = now - lastAt;
    if (gap > count.most) count.most = gap;
    if (probe) gaps.push(Math.round(gap * 10) / 10);
  }
  lastAt = now;
  if (mode === 'pass') {
    if (settling) {
      if (frame.type !== 'key') return;
      settling = false;
    }
    return void back.write(frame);
  }
  if (frame.type === 'empty' || !data.byteLength) return;

  const about = frame.getMetadata ? frame.getMetadata() : {};
  const stamp = (about.rtpTimestamp != null ? about.rtpTimestamp : frame.timestamp) >>> 0;
  // The stamp runs at 90 000 a second in 32 bits, and wraps.
  if (clock.last !== null) clock.ticks += (stamp - clock.last) | 0;
  clock.last = stamp;
  const key = frame.type === 'key';
  const h265 = about.mimeType ? /h265|hevc/i.test(about.mimeType) : key ? hevc(new Uint8Array(data)) : !!take.hevc;
  take.hevc = h265;
  // One from before the last that went on: it came twice, or a whole picture
  // overtook it. Nothing for either player.
  if (lastOn !== null && ((stamp - lastOn) | 0) <= 0) {
    count.stale++;
    return;
  }
  // From here the frame is the browser's again, and not to be read.
  busy(frame, back, h265);
  if (waiting) {
    if (!key) {
      count.left++;
      return needKey(now, false);
    }
    waiting = false;
  }
  const arrived = came(about, now);
  // Built on an older frame (`keeps`): which, by the note in front of it, which the decoder is spared.
  const note = !key && keeps && counted ? built(data) : null;
  const item = {
    data: note && note.end ? data.slice(note.end) : data,
    from: note ? (stamp - note.back) >>> 0 : null,
    key, stamp, at: arrived, us: Math.max(0, Math.round((clock.ticks * 100) / 9)),
    width: about.width | 0, height: about.height | 0,
    hevc: h265,
    n: counted ? stamp & ((1 << counted) - 1) : 0,
    ticks: clock.ticks,
    due: 0,
  };
  if (!key) {
    item.width = take.width;
    item.height = take.height;
  }
  take.width = item.width;
  take.height = item.height;

  // How far ahead of its stamp a frame arrives says nothing by itself (two
  // clocks), but the least of the last while is a frame that met no queue.
  const ahead = arrived - clock.ticks / 90;
  const slot = Math.floor(now / 5000);
  const last = slots[slots.length - 1];
  if (last && last.slot === slot) last.least = Math.min(last.least, ahead);
  else {
    slots.push({ slot, least: ahead });
    while (slots.length > 3) slots.shift();
  }
  lates.push([now, ahead - Math.min(...slots.map((s) => s.least))]);
  place(item, now);
}

onrtctransform = (event) => {
  const { readable, writable } = event.transformer;
  const reader = readable.getReader();
  const back = writable.getWriter();
  fresh();
  closeDecoder();
  if (app && mode === 'app') start(true);
  (async () => {
    for (;;) {
      const { done: over, value } = await reader.read();
      if (over) break;
      try {
        take(value, back);
      } catch (e) {
        fail(String((e && e.message) || e));
      }
    }
  })().catch(() => {});
};

onmessage = (event) => {
  const m = event.data || {};
  if (m.t === 'clock') {
    skew = performance.timeOrigin - m.origin;
  } else if (m.t === 'mode') {
    closeDecoder();
    fresh();
    lapses = [];
    behinds = [];
    misses = [];
    counted = 0;
    keeps = false;
    fromAt = 0;
    fromBad = 0;
    if (m.port) {
      app = m.port;
      app.onmessage = (word) => heard(word.data);
    }
    if (m.glass) glass = m.glass.getWriter();
    accel = m.accel || '';
    mode = m.mode;
    if (mode === 'app' && !app) mode = 'pass';
    if (mode === 'codecs' && (!glass || typeof VideoDecoder !== 'function')) mode = 'pass';
    standing = true;
    settling = mode === 'pass' && stood;
    stood = false;
    Object.assign(count, { decoded: 0, wholes: 0, shown: 0, skipped: 0, width: 0, height: 0, took: 0, glass: 0, queue: 0, name: '', stalls: 0, stalled: 0 });
    if (app) start(mode === 'app');
  } else if (m.t === 'port') {
    // The app made its player anew (its page loaded again, or it thinks so): the old port leads nowhere.
    app = m.port;
    app.onmessage = (word) => heard(word.data);
    if (mode === 'app') {
      fresh();
      start(true);
    }
  } else if (m.t === 'hold') {
    hold = Math.max(0, Math.min(2000, Number(m.ms) || 0));
    if (!Math.max(hold, own) && line.length) {
      if (timer) clearTimeout(timer);
      pump();
    }
  } else if (m.t === 'even') {
    evenFrom = m.on === false ? EVEN_QUICK_FROM_MS : EVEN_FROM_MS;
  } else if (m.t === 'kept') {
    keeps = !!m.on;
  } else if (m.t === 'stand') {
    standing = !!m.on;
  } else if (m.t === 'counted') {
    counted = Math.max(0, Math.min(12, m.bits | 0));
    chain = null;
  } else if (m.t === 'probe') {
    probe = true;
  }
};

setInterval(() => {
  if (!count.arrived) return;
  even(at());
  overdue(at());
  if (mode === 'app' && sent.length && at() - heardAt > SILENT_MS) {
    start(true);
    lapse('silent', at());
  }
  postMessage({ t: 'tally', mode, count: { ...count }, done, gaps, stamps });
  done = [];
  gaps = [];
  stamps = [];
  count.most = 0;
}, 100);
