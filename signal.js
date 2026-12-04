// The set-up line to the laptop. Every message on it is sealed with keys
// derived from the pairing code (see seal.js). The code itself is never sent.
//
// There are two ways to reach the laptop. At home, a WebSocket straight to
// it (Link). From another network, a relay server that both sides can reach
// (RelayLink). Both offer the same four things: open(), send(), listen() and
// close().
//
// The laptop also says when it is going, and why (to sleep, shut down,
// Connecta closed): {t:'gone', why, ts}. On the direct line that comes as it
// happens. The relay keeps it, and the "here" that follows when the laptop
// is back, for a phone that looks later, so that one can say what happened
// in place of asking for ever (Lookout, at the end).
//
// The pairing code finds the laptop. It does not let a device in: a laptop
// from 0.8.2 also wants to know which device this is, and someone at its
// screen to have allowed it (`admit`, below, and device.js).
//
// Nor does the code say that what answers is the laptop: whoever else has it
// can answer too. So the device keeps its laptop's key (device.js), and a
// laptop from 0.8.3 signs what it says with the value only the two of them
// share: its greeting (`greeting`) and its answer to a request to connect
// (`vouched`). What is not signed, from someone who is not the laptop, can
// get in the way and nothing more.

import { keysFor, sealText, openText, seal, open } from './seal.js';
import { pledge, digest } from './device.js';

const HELLO_WITHIN = 4000;

/** A value made up for one greeting, so that the answer to it is to this one and no other. */
function once() {
  return Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, '0')).join('');
}

const asText = (value) => (typeof value === 'string' ? value : '');

/**
 * What a greeting says, if it is the laptop's, and null if it is not.
 *
 * A laptop from 0.8.3 puts all it says into one text (`said`) and signs it:
 * under the line it came on ('home' for the laptop's own address, 'away'
 * for the relay), the value this device made up for its own greeting, and
 * that text. Then only the text counts, and what stands beside it in the
 * message is for older pages. The key in it has to be the one this device
 * keeps, or, if it keeps none, the first it meets.
 *
 * An older laptop signs nothing and is taken at its word, until the day the
 * laptop has signed once: from then on it is held to that.
 */
function greeting(device, message, line, nonce) {
  if (!device) return message;
  const whole = typeof message.said === 'string' ? message.said : null;
  let said = message;
  if (whole !== null) {
    try { said = JSON.parse(whole); } catch (_) { return null; }
    if (!said || typeof said !== 'object') return null;
  }
  const key = asText(said.key);
  if (!device.fits(key)) return null;
  if (whole !== null) {
    if (!device.vouched(key, message.dev && message.dev.proof, 'hello', line, nonce, digest(whole))) return null;
  } else if (device.expects().signs) {
    return null;
  }
  return device.takes(key, whole !== null) ? said : null;
}

/**
 * Whether `message` carries the laptop's signature under `parts`. A laptop
 * from before 0.8.3 signs nothing and is taken at its word, until the day
 * it has said that it signs.
 */
function vouched(link, message, parts) {
  const device = link.device;
  if (!device || !link.laptop || !device.expects().signs) return true;
  return device.vouched(link.laptop, message.dev && message.dev.proof, ...parts);
}
// The laptop keeps its question up for two minutes.
const ANSWER_WITHIN = 150000;

/**
 * Resolves once the laptop lets this device in: at once if it is one that
 * may connect, else when someone at the laptop has allowed it. `asking` is
 * called with the number that the laptop's window shows too, when it comes
 * to that. Rejects with why not: 'refused' (someone there said no),
 * 'nobody' (no one answered), 'busy' (too many are asking), 'proof' (the
 * laptop could not check this device's signature: a clock far off, away
 * from home), 'again' (start over) or 'closed' (the line went).
 *
 * `sign(what, ...parts)` gives what proves a message is this device's, on
 * this kind of line.
 */
async function admitted(link, asking, sign) {
  // A laptop from before 0.8.2 asks nobody.
  if (!link.device || !link.laptop || link.admitted) return;
  const device = link.device;
  const said = device.describe ? await device.describe() : { name: '', zone: '' };
  // This device's half of the number. The laptop gets a hash of it first,
  // and the half itself only when its own has come: see device.js.
  const mine = crypto.getRandomValues(new Uint8Array(16));
  const pledged = pledge(mine);
  const short = device.key.slice(0, 8);
  await new Promise((resolve, reject) => {
    let revealed = false;
    const done = (why) => {
      clearTimeout(timer);
      stop();
      link.waiting = null;
      if (why) return reject(new Error(why));
      link.admitted = true;
      resolve();
    };
    const timer = setTimeout(() => done('nobody'), ANSWER_WITHIN);
    const stop = link.listen((message) => {
      if (message.t !== 'device' || message.for !== short) return;
      if (message.ok) return done();
      if (typeof message.ask !== 'string') return done(String(message.why || 'refused'));
      // The laptop's half. Only the first one counts: with this device's
      // half given, a second could be picked to make a number.
      if (revealed) return;
      revealed = true;
      let theirs = null;
      try { theirs = base64urlBytes(message.ask); } catch (_) {}
      if (!theirs || theirs.length !== 16) return done('proof');
      asking(device.number(link.laptop, mine, theirs));
      const half = base64url(mine);
      if (!link.send({ t: 'device', key: device.key, reveal: half, ...sign('reveal', half) })) done('closed');
    });
    link.waiting = () => done('closed');
    if (!link.send({ t: 'device', key: device.key, name: said.name, zone: said.zone, pledge: pledged, ...sign('ask', pledged) })) done('closed');
  });
}

export class Link {
  /**
   * @param {string} code    the pairing code
   * @param {string} url     ws://laptop:port/s
   * @param {object} device  which device this is (device.js), if it says
   */
  constructor(code, url, device = null) {
    this.keys = keysFor(code);
    this.url = url;
    this.device = device;
    /** The laptop's own key, and what it wants signed on this line (from 0.8.2). */
    this.laptop = '';
    this.challenge = '';
    this.admitted = false;
    this.waiting = null;
    this.socket = null;
    this.host = '';
    this.version = '';
    /** Where to find this laptop from another network, if it allows that. */
    this.relay = '';
    this.apk = false;
    this.app = '';
    this.slow = false;
    this.beat = 0;
    this.listeners = new Set();
    this.onclose = null;
  }

  /**
   * Connects, and resolves once the laptop has answered in a way only the
   * holder of the same pairing code could. Rejects with 'unreachable' if
   * nothing answers there, 'unpaired' if something answers that does not
   * know the code, and 'stranger' if what answers knows the code and is not
   * the laptop this device listens to.
   */
  open() {
    return new Promise((resolve, reject) => {
      let settled = false;
      let opened = false;
      let socket;
      try {
        socket = this.socket = new WebSocket(this.url);
      } catch (_) {
        // A secure page may not open an insecure socket at all.
        return reject(new Error('unreachable'));
      }
      socket.binaryType = 'arraybuffer';

      const fail = (why) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try { socket.close(); } catch (_) {}
        reject(new Error(why));
      };
      const timer = setTimeout(() => fail(opened ? 'unpaired' : 'unreachable'), HELLO_WITHIN);
      const nonce = once();

      socket.onopen = () => {
        opened = true;
        // With which device this is: a laptop from 0.8.3 signs its answer for it.
        this.send(this.device ? { t: 'hello', n: nonce, dev: this.device.key } : { t: 'hello' });
      };
      socket.onmessage = (event) => {
        if (typeof event.data === 'string') return;
        const text = openText(this.keys.toPhone, new Uint8Array(event.data));
        if (text === null) return;
        let message;
        try { message = JSON.parse(text); } catch (_) { return; }
        if (!settled && message.t === 'hello') {
          const said = greeting(this.device, message, 'home', nonce);
          // It knows the pairing code, and is not the laptop.
          if (!said) return fail('stranger');
          settled = true;
          clearTimeout(timer);
          this.host = asText(said.host);
          this.version = asText(said.v);
          /** Whether the laptop's graphics card encodes H.265 (from 0.8.0). */
          this.hevc = said.hevc === true;
          this.relay = asText(said.relay);
          this.laptop = asText(said.key);
          this.challenge = asText(said.c);
          this.apk = said.apk === true;
          /** The version of the Android app the laptop can hand over. */
          this.app = asText(said.app);
          // The laptop closes a line that stays silent, so say something now and then.
          this.beat = setInterval(() => this.send({ t: 'ping' }), 8000);
          resolve(this);
          return;
        }
        for (const listener of this.listeners) listener(message);
      };
      socket.onclose = socket.onerror = () => {
        clearInterval(this.beat);
        // The laptop hangs up on a message it cannot open: the wrong code.
        fail(opened ? 'unpaired' : 'unreachable');
        if (this.socket === socket) {
          this.socket = null;
          if (this.waiting) this.waiting();
          if (this.onclose) this.onclose();
        }
      };
    });
  }

  get connected() {
    return !!this.socket && this.socket.readyState === WebSocket.OPEN;
  }

  send(message) {
    if (!this.connected) return false;
    this.socket.send(sealText(this.keys.toHost, JSON.stringify(message)));
    return true;
  }

  /** Has the laptop let this device in (see `admitted`, above). */
  admit(asking) {
    // On this line the laptop gave something for this device to sign, once.
    return admitted(this, asking, (what) => (what === 'ask' ? { proof: this.device.proof(this.laptop, 'socket', this.challenge) } : {}));
  }

  /**
   * What goes with a request to connect, to show it is this device's and
   * no other request: {key, proof}. Null for a laptop that asks for none.
   */
  signed(what, ...parts) {
    if (!this.device || !this.laptop) return null;
    return { key: this.device.key, proof: this.device.proof(this.laptop, what, this.challenge, ...parts) };
  }

  /** Whether `message` is signed by the laptop, under `parts` (see `vouched`, at the top). */
  vouched(message, ...parts) {
    return vouched(this, message, parts);
  }

  /** Calls `listener` with every message from the laptop. Returns a function that stops it. */
  listen(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  close() {
    clearInterval(this.beat);
    const socket = this.socket;
    this.socket = null;
    if (socket) {
      socket.onclose = socket.onerror = socket.onmessage = null;
      try { socket.close(); } catch (_) {}
    }
    if (this.waiting) this.waiting();
  }
}

// ------------------------------------------------------------ the long way

// Away from home the phone cannot reach the laptop to set up a session, so
// the two meet on a relay server: the laptop listens on a channel named
// after the pairing, the phone posts there and listens on a second one (see
// src/relay.rs). The relay only sees sealed messages.

const FIND_WITHIN = 9000;
// When the laptop's last word was that it was going, an answer is unlikely.
const FIND_WITHIN_IF_GONE = 4500;
// The relay keeps the laptop's word on whether it is there for twelve hours.
const KEPT = 'since=12h';
const DEFLATE_OVER = 600;
const utf8 = new TextEncoder();

function base64url(bytes) {
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64url(string) {
  const binary = atob(string.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}
const base64urlBytes = fromBase64url;

async function through(bytes, transform) {
  const stream = new Blob([bytes]).stream().pipeThrough(transform);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Seals a message for the relay: a tag, J for JSON or Z for deflated JSON, then the JSON. */
export async function pack(key, message) {
  const json = utf8.encode(JSON.stringify(message));
  const small = json.length <= DEFLATE_OVER || typeof CompressionStream === 'undefined';
  const body = small ? json : await through(json, new CompressionStream('deflate-raw'));
  const payload = new Uint8Array(body.length + 1);
  payload[0] = small ? 0x4a : 0x5a;
  payload.set(body, 1);
  return base64url(seal(key, payload));
}

/** Opens what `pack` made. Null for anything else. */
export async function unpack(key, string) {
  try {
    const payload = open(key, fromBase64url(string.trim()));
    if (!payload || payload.length < 2) return null;
    const body = payload.subarray(1);
    const json = payload[0] === 0x5a ? await through(body, new DecompressionStream('deflate-raw')) : body;
    return JSON.parse(new TextDecoder().decode(json));
  } catch (_) {
    return null;
  }
}

export class RelayLink {
  /**
   * @param {string} code    the pairing code
   * @param {string} server  https://relay.example
   * @param {object} device  which device this is (device.js), if it says
   */
  constructor(code, server, device = null) {
    this.keys = keysFor(code);
    this.server = server.replace(/\/+$/, '');
    this.device = device;
    /** The laptop's own key (from 0.8.2), and whether it said this device may connect. */
    this.laptop = '';
    this.admitted = false;
    this.waiting = null;
    this.socket = null;
    this.host = '';
    this.version = '';
    this.relay = server;
    /** Where the laptop is at home today, as it says in its answer (from 0.8.1). */
    this.lan = '';
    /** The version of the Android app the laptop can hand over (from 0.9.2). */
    this.app = '';
    // Each message is a separate request, so the session sends as few as it can.
    this.slow = true;
    /** The laptop's last word on whether it is there: {t: 'here' | 'gone', why, ts}. */
    this.word = null;
    /** Whether the relay itself was reached. */
    this.opened = false;
    /** How the relay answered a message it would not take (429: too many today), or -1 if it could not be sent. */
    this.refused = 0;
    /** Seconds this phone's clock is ahead of the relay's. */
    this.skew = 0;
    /** Greetings left aside, because they were not from the laptop this device listens to. */
    this.strangers = 0;
    this.onrefused = null;
    /** Called while the laptop is still being looked for, if its last word was that it was going. */
    this.onword = null;
    this.listeners = new Set();
    this.onclose = null;
  }

  /** Why the laptop was not found, as far as the relay could tell. */
  failure() {
    return Object.assign(new Error('unreachable'), { word: this.word, opened: this.opened, refused: this.refused, skew: this.skew, strangers: this.strangers });
  }

  /**
   * Resolves once the laptop has answered on the relay. Rejects with
   * 'unreachable' if it has not, and with what the relay knew of it: `word`,
   * `opened`, `refused`, `skew` and `strangers`, as above.
   */
  open() {
    return new Promise((resolve, reject) => {
      let settled = false;
      let asked = 0;
      let began = Date.now();
      // The relay's clock when this line opened: what is older was kept.
      let since = Infinity;
      const nonce = once();
      let socket;
      try {
        socket = this.socket = new WebSocket(this.server.replace(/^http/, 'ws') + '/c' + this.keys.topic + 'p/ws?' + KEPT);
      } catch (_) {
        return reject(this.failure());
      }

      const fail = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.onrefused = null;
        this.close();
        reject(this.failure());
      };
      let timer = setTimeout(fail, FIND_WITHIN);
      const within = (ms) => {
        clearTimeout(timer);
        timer = setTimeout(fail, Math.max(0, began + ms - Date.now()));
      };
      const ask = () => {
        asked++;
        this.send(this.device ? { t: 'hello', n: nonce, dev: this.device.key } : { t: 'hello', n: nonce });
      };
      // A question the relay would not take gets no answer.
      this.onrefused = fail;

      socket.onopen = ask;
      socket.onmessage = async (event) => {
        let wrapped;
        try { wrapped = JSON.parse(event.data); } catch (_) { return; }
        if (wrapped.event === 'open') {
          this.opened = true;
          since = Number(wrapped.time) || 0;
          if (since) this.skew = Math.round(Date.now() / 1000 - since);
          // What the relay kept comes at once. A moment later the last of it stands.
          setTimeout(() => {
            if (!settled && this.onword && this.word && this.word.t === 'gone') this.onword(this.word);
          }, 600);
          return;
        }
        if (wrapped.event !== 'message') return;
        const message = await unpack(this.keys.toPhone, wrapped.message || '');
        if (!message) return;
        if (message.t === 'here' || message.t === 'gone') {
          const word = asWord(message);
          // The relay hands over what it kept oldest first, but go by the date.
          if (this.word && word.ts < this.word.ts) return;
          this.word = word;
          if (settled) {
            if (this.socket === socket) for (const listener of this.listeners) listener(message);
            return;
          }
          if (word.t === 'here' && Number(wrapped.time) >= since && asked < 3) {
            // Said this moment, not kept from earlier: the laptop came back
            // after the question was put. So it is put again.
            began = Date.now();
            ask();
            within(FIND_WITHIN_IF_GONE);
          } else {
            within(word.t === 'gone' ? FIND_WITHIN_IF_GONE : FIND_WITHIN);
          }
          return;
        }
        if (message.t === 'hello') {
          // Only an answer to this hello counts, not a recording of an old one.
          if (message.n !== nonce) return;
          // And only the laptop's. Everyone who has the pairing code reads
          // this channel and can write to it, so another may answer too,
          // and first: it is left aside, and the wait for the laptop goes
          // on. (The laptop's own greeting is looked at even when one has
          // been taken already: it may be the first that is signed.)
          const said = greeting(this.device, message, 'away', nonce);
          if (!said) {
            this.strangers++;
            return;
          }
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          this.onrefused = null;
          this.host = asText(said.host);
          this.version = asText(said.v);
          this.hevc = said.hevc === true;
          this.lan = asText(said.lan);
          this.laptop = asText(said.key);
          this.app = asText(said.app);
          // Only saves a question: the laptop checks every request itself.
          this.admitted = said.known === true;
          resolve(this);
          return;
        }
        for (const listener of this.listeners) listener(message);
      };
      socket.onclose = socket.onerror = () => {
        fail();
        if (this.socket === socket) {
          this.socket = null;
          if (this.waiting) this.waiting();
          if (this.onclose) this.onclose();
        }
      };
    });
  }

  /** Has the laptop let this device in (see `admitted`, at the top). */
  admit(asking) {
    return admitted(this, asking, (what, ...parts) => this.stamp(what, ...parts));
  }

  /**
   * What goes with a request, to show it is this device's, made now, and
   * no other request: {key, at, proof}. Null for a laptop that asks for none.
   */
  signed(what, ...parts) {
    if (!this.device || !this.laptop) return null;
    return { key: this.device.key, ...this.stamp(what, ...parts) };
  }

  stamp(what, ...parts) {
    const at = String(Math.floor(Date.now() / 1000));
    return { at, proof: this.device.proof(this.laptop, what, at, ...parts) };
  }

  /** Whether `message` is signed by the laptop, under `parts` (see `vouched`, at the top). */
  vouched(message, ...parts) {
    return vouched(this, message, parts);
  }

  get connected() {
    return !!this.socket && this.socket.readyState === WebSocket.OPEN;
  }

  send(message) {
    if (!this.connected) return false;
    const stamped = { ...message, ts: Math.floor(Date.now() / 1000) };
    pack(this.keys.toHost, stamped)
      // The options ride in the address, which keeps this a plain request
      // that needs no permission round trip first.
      .then((body) => fetch(this.server + '/c' + this.keys.topic + 'h?cache=no&firebase=no', { method: 'POST', body }))
      .then((answer) => { if (!answer.ok) this.turnedDown(answer.status); }, () => this.turnedDown(-1));
    return true;
  }

  turnedDown(status) {
    this.refused = status;
    if (this.onrefused) this.onrefused();
  }

  listen(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  close() {
    const socket = this.socket;
    this.socket = null;
    if (socket) {
      socket.onclose = socket.onerror = socket.onmessage = null;
      try { socket.close(); } catch (_) {}
    }
    if (this.waiting) this.waiting();
  }
}

/** The laptop's word on whether it is there, as this page keeps it. */
function asWord(message) {
  return { t: message.t, why: String(message.why || ''), ts: Number(message.ts) || 0 };
}

// ------------------------------------------------------------- the look-out

const LOOK_AGAIN = 5000;
const LOOK_AGAIN_AT_MOST = 120000;

/**
 * Listens on the relay for the laptop's word, and asks nothing. Asking is a
 * message through the relay each time, and the public one takes only so many
 * a day from one network; listening costs nothing, however long it lasts.
 *
 * `heard` is called with each word newer than `after` (the date of the last
 * one already known): {t: 'here' | 'gone', why, ts}. `reached` is called
 * each time the relay itself is reached, which tells a phone that had no
 * way to it that it has one again.
 */
export class Lookout {
  constructor(code, server, after, heard, reached = null) {
    this.keys = keysFor(code);
    this.url = server.replace(/\/+$/, '').replace(/^http/, 'ws') + '/c' + this.keys.topic + 'p/ws';
    this.after = after || 0;
    this.heard = heard;
    this.reached = reached;
    this.socket = null;
    this.timer = 0;
    this.wait = LOOK_AGAIN;
    this.stopped = false;
    this.look();
  }

  look() {
    if (this.stopped) return;
    let socket;
    let since = 0;
    const again = () => {
      if (this.stopped || this.socket !== socket) return;
      this.socket = null;
      // A line that held for a while earns a quick return.
      if (since && Date.now() - since > 60000) this.wait = LOOK_AGAIN;
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.look(), this.wait);
      this.wait = Math.min(this.wait * 2, LOOK_AGAIN_AT_MOST);
    };
    try {
      // What was said in the last minutes too: the laptop may have come back
      // between the look that found nothing and this one.
      socket = this.socket = new WebSocket(this.url + '?since=10m');
    } catch (_) {
      return again();
    }
    socket.onmessage = async (event) => {
      let wrapped;
      try { wrapped = JSON.parse(event.data); } catch (_) { return; }
      if (wrapped.event === 'open') {
        since = Date.now();
        if (this.reached && !this.stopped) this.reached();
        return;
      }
      if (wrapped.event !== 'message') return;
      const message = await unpack(this.keys.toPhone, wrapped.message || '');
      if (this.stopped || !message || (message.t !== 'here' && message.t !== 'gone')) return;
      const word = asWord(message);
      if (word.ts <= this.after) return;
      this.after = word.ts;
      this.heard(word);
    };
    socket.onclose = socket.onerror = again;
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.timer);
    const socket = this.socket;
    this.socket = null;
    if (socket) {
      socket.onclose = socket.onerror = socket.onmessage = null;
      try { socket.close(); } catch (_) {}
    }
  }
}
