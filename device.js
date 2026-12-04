// Which device this is, for the laptop (src/devices.rs).
//
// The pairing code is in every link and QR code, and a link can end up where
// it should not. So the code alone lets nobody in: each phone, and each
// browser, also has a key of its own, made here the first time the page is
// opened and kept in the page's own storage. A key the laptop has not seen
// gets a window on the laptop's screen, and only a click there lets it in.
//
// The key is half of a pair (X25519, RFC 7748). The secret half stays here.
// From it and the laptop's public half this side works out a value that only
// the two of them can, and signs with it what it asks of the laptop. So
// someone who has the pairing code, and reads all the two send each other,
// still cannot pass for a device that was allowed.
//
// The laptop's window and this device show the same four digits, and the
// person allows the device only if they do. That tells the device in their
// hand from another that asks at the same moment under the same name. Each
// side puts in a half the other could not know when it chose its own: this
// side first gives only a hash of its half (`pledge`), and the half itself
// once it has the laptop's. So nobody can steer the number.
//
// The same value works the other way round. The laptop signs with it what it
// says to this device, and the device takes nothing else for its laptop's
// word ("Which laptop this device listens to", below).

import { sha256, hmac, hkdf } from './seal.js';

const utf8 = new TextEncoder();
const P = (1n << 255n) - 19n;

const mod = (a) => {
  const r = a % P;
  return r < 0n ? r + P : r;
};

function power(base, exponent) {
  let result = 1n;
  let b = mod(base);
  for (let e = exponent; e > 0n; e >>= 1n) {
    if (e & 1n) result = (result * b) % P;
    b = (b * b) % P;
  }
  return result;
}

function number(bytes) {
  let n = 0n;
  for (let i = bytes.length - 1; i >= 0; i--) n = (n << 8n) | BigInt(bytes[i]);
  return n;
}

function bytes32(n) {
  const out = new Uint8Array(32);
  for (let i = 0; i < 32; i++) {
    out[i] = Number(n & 255n);
    n >>= 8n;
  }
  return out;
}

/** The shared value of the secret `scalar` and the public key `point`: 32 bytes each. */
export function x25519(scalar, point) {
  const k = Uint8Array.from(scalar);
  k[0] &= 248;
  k[31] &= 127;
  k[31] |= 64;
  const bits = number(k);
  const u = Uint8Array.from(point);
  // The top bit of the 256 is not part of the number.
  u[31] &= 127;
  const x1 = mod(number(u));

  let [x2, z2, x3, z3] = [1n, 0n, x1, 1n];
  let swap = 0n;
  for (let t = 254n; t >= 0n; t--) {
    const bit = (bits >> t) & 1n;
    if (swap ^ bit) {
      [x2, x3] = [x3, x2];
      [z2, z3] = [z3, z2];
    }
    swap = bit;
    const a = x2 + z2;
    const aa = (a * a) % P;
    const b = mod(x2 - z2);
    const bb = (b * b) % P;
    const e = mod(aa - bb);
    const da = (mod(x3 - z3) * a) % P;
    const cb = ((x3 + z3) * b) % P;
    x3 = ((da + cb) * (da + cb)) % P;
    z3 = (x1 * ((mod(da - cb) * mod(da - cb)) % P)) % P;
    x2 = (aa * bb) % P;
    z2 = (e * ((aa + 121665n * e) % P)) % P;
  }
  if (swap) {
    [x2, x3] = [x3, x2];
    [z2, z3] = [z3, z2];
  }
  return bytes32((x2 * power(z2, P - 2n)) % P);
}

/** The public key that belongs to a secret. */
export function publicOf(secret) {
  const nine = new Uint8Array(32);
  nine[0] = 9;
  return x25519(secret, nine);
}

export function base64url(bytes) {
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromBase64url(text) {
  const binary = atob(String(text).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}

function join(...parts) {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/** The SHA-256 of a text, in hex: how a long text goes into what is signed. */
export function digest(text) {
  return Array.from(sha256(utf8.encode(text)), (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * A short print of a laptop's key, as the laptop's links and QR codes carry
 * it after the pairing code (src/devices.rs): 64 bits of a hash of the key,
 * two to a character, in the four digits a pairing code never has. '' for
 * what is not a key.
 */
export function printOf(key) {
  let bytes = null;
  try { bytes = fromBase64url(key); } catch (_) {}
  if (!bytes || bytes.length !== 32) return '';
  const hash = sha256(join(utf8.encode('connecta-laptop'), bytes));
  let out = '';
  for (let i = 0; i < 8; i++) {
    for (let shift = 6; shift >= 0; shift -= 2) out += '0189'[(hash[i] >> shift) & 3];
  }
  return out;
}

// Which laptop this device listens to.
//
// The pairing code finds a laptop, and whoever else has the code can answer
// in the laptop's place: say it is the laptop, and show this device a screen
// of its own. So the device keeps the laptop's key, and goes by two things
// that laptop signs with the value the two of them share: its greeting, the
// whole of it as one text (signal.js, `greeting`), and its answer to this
// device's request to connect (`vouched` there). Anything else that says it
// is the laptop is left aside.
//
// How it comes by the key. A link or QR code from 0.8.3 carries a print of
// it, so from the first moment only the laptop that drew the code will do. A
// link without one (an older laptop's, or a code typed by hand) leaves it to
// the first greeting: the laptop that answers first is the laptop from then
// on.
//
//   key    the laptop's public half, once a greeting has brought it
//   print  the print the link carried, if it carried one
//   signs  whether the laptop signs what it says (from 0.8.3). It only ever
//          turns on: once a signed greeting has come from the laptop, or
//          its link carried a print, word without a signature is not its
//          word, and nobody talks this device out of the check by playing
//          an older laptop.
const LAPTOP = 'connecta.laptop';
const NOBODY = { key: '', print: '', signs: false };

function laptopKept(storage) {
  let last = NOBODY;
  // Read afresh each time: another tab of this page may have paired since.
  const read = () => {
    if (!storage) return last;
    try {
      const saved = JSON.parse(storage.getItem(LAPTOP) || 'null');
      const key = saved && printOf(saved.key) ? saved.key : '';
      const print = saved && /^[0189]{32}$/.test(saved.print) ? saved.print : '';
      last = key || print ? { key, print, signs: saved.signs === true } : NOBODY;
    } catch (_) {}
    return last;
  };
  const write = (next) => {
    last = next;
    if (!storage) return;
    try {
      if (next.key || next.print) storage.setItem(LAPTOP, JSON.stringify(next));
      else storage.removeItem(LAPTOP);
    } catch (_) {}
  };
  return {
    /** The laptop this device listens to: {key, print, signs}, all empty for none yet. */
    expects: () => ({ ...read() }),
    /** Whether a link that carries `print` is for the laptop kept here. */
    knows(print) {
      const kept = read();
      return !!print && (kept.key ? printOf(kept.key) === print : kept.print === print);
    },
    /**
     * A pairing from a link or QR code. `print` is the print it carried, ''
     * for none. `sameCode` says its pairing code is the one already here:
     * then a link without a print changes nothing.
     */
    pairs(print, sameCode = false) {
      const kept = read();
      if (print) write({ key: kept.key && printOf(kept.key) === print ? kept.key : '', print, signs: true });
      else if (!sameCode) write(NOBODY);
    },
    forgets: () => write(NOBODY),
    /**
     * Whether the laptop with this key could be the one: it is the one
     * kept, or the one whose print the link carried, or none is kept yet. A
     * laptop from before 0.8.2 has no key, and fits only while none is kept.
     */
    fits: (key) => fits(read(), key),
    /**
     * Takes the laptop with this key for the one, if it fits. `signs` is
     * whether its greeting came signed.
     */
    takes(key, signs = false) {
      const kept = read();
      if (!fits(kept, key)) return false;
      if (key && (!kept.key || (signs === true && !kept.signs))) write({ key, print: kept.print, signs: kept.signs || signs === true });
      return true;
    },
  };
}

function fits(kept, key) {
  if (!key) return !kept.key && !kept.print;
  const print = printOf(key);
  if (!print) return false;
  return kept.key ? kept.key === key : !kept.print || kept.print === print;
}

/** Whether two signatures are the same, looking at every character of both. */
function same(a, b) {
  if (typeof a !== 'string' || a.length !== b.length) return false;
  let differ = 0;
  for (let i = 0; i < a.length; i++) differ |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return differ === 0;
}

/**
 * A device, from its secret: 32 bytes. What it offers:
 *
 *   key                 its public half, as it goes to the laptop
 *   proof(laptop, ...)  its signature under the parts given, for the laptop
 *                       whose public half is `laptop`
 *   number(laptop, mine, theirs)
 *                       the four digits the laptop's window shows too, from
 *                       the two keys and the half each side put in: 16 bytes
 *   vouched(laptop, proof, ...)
 *                       whether `proof` is that laptop's signature under the
 *                       parts given: it signs with the same shared value
 *   expects, knows, pairs, forgets, fits, takes
 *                       which laptop it listens to (above), kept in
 *                       `storage` where there is one
 */
export function deviceFrom(secret, storage = null) {
  const own = publicOf(secret);
  const key = base64url(own);
  // Working this out takes a phone a few milliseconds: once per laptop.
  const made = new Map();
  const shared = (laptop) => {
    if (!made.has(laptop)) {
      const theirs = fromBase64url(laptop);
      if (theirs.length !== 32) throw new Error('not a key');
      made.set(laptop, hkdf(x25519(secret, theirs), utf8.encode('connecta-device-v1'), join(own, theirs), 32));
    }
    return made.get(laptop);
  };
  const proof = (laptop, ...parts) => base64url(hmac(shared(laptop), utf8.encode(parts.join('\0'))));
  return {
    ...laptopKept(storage),
    key,
    proof,
    vouched(laptop, given, ...parts) {
      try { return same(given, proof(laptop, ...parts)); } catch (_) { return false; }
    },
    number(laptop, mine, theirs) {
      const check = sha256(join(utf8.encode('connecta-check'), own, fromBase64url(laptop), mine, theirs));
      const value = ((check[0] << 24) | (check[1] << 16) | (check[2] << 8) | check[3]) >>> 0;
      return String(value % 10000).padStart(4, '0');
    },
  };
}

/** What a device gives of its half of the number before it has the laptop's: a hash of it. */
export function pledge(mine) {
  return base64url(sha256(join(utf8.encode('connecta-pledge'), mine)));
}

const KEPT = 'connecta.device';
let mine = null;

/**
 * This device: the same one each time the page is opened here. A browser
 * that keeps nothing (a private window, say) is a new device every time,
 * and is asked about on the laptop every time.
 */
export function thisDevice() {
  if (mine) return mine;
  let secret = null;
  try {
    const saved = fromBase64url(localStorage.getItem(KEPT) || '');
    if (saved.length === 32) secret = saved;
  } catch (_) {}
  if (!secret) {
    secret = crypto.getRandomValues(new Uint8Array(32));
    try { localStorage.setItem(KEPT, base64url(secret)); } catch (_) {}
  }
  let storage = null;
  try { storage = localStorage; } catch (_) {}
  mine = deviceFrom(secret, storage);
  mine.describe = describe;
  return mine;
}

/**
 * What this device is, for the person at the laptop to read: "Chrome on
 * Android (Pixel 8)", and the time zone its clock is set for. A device can
 * say anything here, so it proves nothing: the number does that.
 */
export async function describe() {
  const agent = navigator.userAgent || '';
  const system = /Android/.test(agent) ? 'Android'
    : /iPhone|iPod/.test(agent) ? 'iPhone'
      : /iPad/.test(agent) || (/Macintosh/.test(agent) && navigator.maxTouchPoints > 1) ? 'iPad'
        : /Windows/.test(agent) ? 'Windows'
          : /CrOS/.test(agent) ? 'ChromeOS'
            : /Macintosh|Mac OS X/.test(agent) ? 'Mac'
              : /Linux/.test(agent) ? 'Linux' : 'an unknown system';
  const browser = /ConnectaApp\//.test(agent) ? 'Connecta app'
    : /Edg(A|iOS)?\//.test(agent) ? 'Edge'
      : /SamsungBrowser\//.test(agent) ? 'Samsung Internet'
        : /OPR\/|OPT\//.test(agent) ? 'Opera'
          : /Firefox\/|FxiOS\//.test(agent) ? 'Firefox'
            : /Chrome\/|CriOS\//.test(agent) ? 'Chrome'
              : /Safari\//.test(agent) ? 'Safari' : 'A browser';
  // The model, where the browser still says it. Chrome says "K" for "not
  // saying", and tells a secure page the real one when asked.
  let model = ((/Android [\d.]+; ([^;)]+?)(?: Build\/[^;)]*)?[;)]/.exec(agent) || [])[1] || '').trim();
  if (!model || model === 'K' || /^(wv|Mobile|Tablet|rv:)/i.test(model)) {
    model = '';
    try {
      const more = await Promise.race([
        navigator.userAgentData.getHighEntropyValues(['model']),
        new Promise((resolve) => setTimeout(resolve, 500, null)),
      ]);
      model = String((more && more.model) || '').trim();
    } catch (_) {}
  }
  let zone = '';
  try { zone = Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch (_) {}
  return { name: browser + ' on ' + system + (model ? ' (' + model + ')' : ''), zone };
}
