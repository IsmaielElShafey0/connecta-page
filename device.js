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
 * A device, from its secret: 32 bytes. What it offers:
 *
 *   key                 its public half, as it goes to the laptop
 *   proof(laptop, ...)  its signature under the parts given, for the laptop
 *                       whose public half is `laptop`
 *   number(laptop, mine, theirs)
 *                       the four digits the laptop's window shows too, from
 *                       the two keys and the half each side put in: 16 bytes
 */
export function deviceFrom(secret) {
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
  return {
    key,
    proof: (laptop, ...parts) => base64url(hmac(shared(laptop), utf8.encode(parts.join('\0')))),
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
  mine = deviceFrom(secret);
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
