// Locks the messages that set up a connection, the same way src/seal.rs does
// on the laptop: keys derived from the pairing code with HKDF-SHA256, each
// message encrypted and signed with XChaCha20-Poly1305.
//
// Browsers have this built in (Web Crypto), but only on pages loaded over
// HTTPS. This page is served by the laptop over plain HTTP on the home
// network, so the algorithms are written out here. tools/test_crypto.mjs
// checks them against Node's own implementations and against the laptop's.

const utf8 = new TextEncoder();

// ---------------------------------------------------------------- SHA-256

const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

const rotr = (x, n) => (x >>> n) | (x << (32 - n));

export function sha256(data) {
  const h = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  // The message, a 1 bit, zeros, then its length in bits as 64 bits.
  const padded = new Uint8Array(Math.ceil((data.length + 9) / 64) * 64);
  padded.set(data);
  padded[data.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 8, Math.floor(data.length / 0x20000000));
  view.setUint32(padded.length - 4, (data.length << 3) >>> 0);

  const w = new Uint32Array(64);
  for (let at = 0; at < padded.length; at += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(at + i * 4);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
    }
    let [a, b, c, d, e, f, g, hh] = h;
    for (let i = 0; i < 64; i++) {
      const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const t1 = (hh + s1 + ((e & f) ^ (~e & g)) + K[i] + w[i]) | 0;
      const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const t2 = (s0 + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      hh = g; g = f; f = e; e = (d + t1) | 0;
      d = c; c = b; b = a; a = (t1 + t2) | 0;
    }
    h[0] += a; h[1] += b; h[2] += c; h[3] += d; h[4] += e; h[5] += f; h[6] += g; h[7] += hh;
  }
  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  for (let i = 0; i < 8; i++) outView.setUint32(i * 4, h[i]);
  return out;
}

function join(...parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const part of parts) { out.set(part, at); at += part.length; }
  return out;
}

export function hmac(key, data) {
  const block = new Uint8Array(64);
  block.set(key.length > 64 ? sha256(key) : key);
  const inner = block.map((b) => b ^ 0x36);
  const outer = block.map((b) => b ^ 0x5c);
  return sha256(join(outer, sha256(join(inner, data))));
}

// HKDF (RFC 5869): one key in, any number of independent keys out.
export function hkdf(secret, salt, info, length) {
  const prk = hmac(salt, secret);
  const out = new Uint8Array(length);
  let last = new Uint8Array(0);
  for (let at = 0, n = 1; at < length; at += 32, n++) {
    last = hmac(prk, join(last, info, Uint8Array.of(n)));
    out.set(last.subarray(0, Math.min(32, length - at)), at);
  }
  return out;
}

// --------------------------------------------------------------- ChaCha20

const rotl = (x, n) => (x << n) | (x >>> (32 - n));

function quarter(s, a, b, c, d) {
  s[a] = (s[a] + s[b]) | 0; s[d] = rotl(s[d] ^ s[a], 16);
  s[c] = (s[c] + s[d]) | 0; s[b] = rotl(s[b] ^ s[c], 12);
  s[a] = (s[a] + s[b]) | 0; s[d] = rotl(s[d] ^ s[a], 8);
  s[c] = (s[c] + s[d]) | 0; s[b] = rotl(s[b] ^ s[c], 7);
}

function rounds(s) {
  for (let i = 0; i < 10; i++) {
    quarter(s, 0, 4, 8, 12); quarter(s, 1, 5, 9, 13); quarter(s, 2, 6, 10, 14); quarter(s, 3, 7, 11, 15);
    quarter(s, 0, 5, 10, 15); quarter(s, 1, 6, 11, 12); quarter(s, 2, 7, 8, 13); quarter(s, 3, 4, 9, 14);
  }
}

// "expand 32-byte k", the key, then `tail`: four more words.
function state(key, tail) {
  const s = new Uint32Array(16);
  s[0] = 0x61707865; s[1] = 0x3320646e; s[2] = 0x79622d32; s[3] = 0x6b206574;
  const k = new DataView(key.buffer, key.byteOffset, 32);
  for (let i = 0; i < 8; i++) s[4 + i] = k.getUint32(i * 4, true);
  s.set(tail, 12);
  return s;
}

function words(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  return Array.from({ length: bytes.length / 4 }, (_, i) => view.getUint32(i * 4, true));
}

function bytesOf(wordList) {
  const out = new Uint8Array(wordList.length * 4);
  const view = new DataView(out.buffer);
  wordList.forEach((w, i) => view.setUint32(i * 4, w, true));
  return out;
}

// One 64-byte block of key stream.
function block(key, counter, nonce12) {
  const start = state(key, [counter, ...words(nonce12)]);
  const s = start.slice();
  rounds(s);
  return bytesOf(Array.from(s, (w, i) => (w + start[i]) | 0));
}

function xor(key, nonce12, counter, data) {
  const out = new Uint8Array(data.length);
  for (let at = 0; at < data.length; at += 64, counter++) {
    const stream = block(key, counter, nonce12);
    for (let i = 0; i < 64 && at + i < data.length; i++) out[at + i] = data[at + i] ^ stream[i];
  }
  return out;
}

// HChaCha20: turns a key and 16 nonce bytes into a fresh key, which is what
// lets XChaCha20 take a nonce long enough to pick at random.
export function hchacha20(key, nonce16) {
  const s = state(key, words(nonce16));
  rounds(s);
  return bytesOf([s[0], s[1], s[2], s[3], s[12], s[13], s[14], s[15]]);
}

// --------------------------------------------------------------- Poly1305

function little(bytes) {
  let n = 0n;
  for (let i = bytes.length - 1; i >= 0; i--) n = (n << 8n) | BigInt(bytes[i]);
  return n;
}

function poly1305(key, message) {
  const r = little(key.subarray(0, 16)) & 0x0ffffffc0ffffffc0ffffffc0fffffffn;
  const s = little(key.subarray(16, 32));
  const p = (1n << 130n) - 5n;
  let sum = 0n;
  for (let at = 0; at < message.length; at += 16) {
    const part = message.subarray(at, at + 16);
    sum = ((sum + little(part) + (1n << BigInt(part.length * 8))) * r) % p;
  }
  let tag = (sum + s) & ((1n << 128n) - 1n);
  const out = new Uint8Array(16);
  for (let i = 0; i < 16; i++) { out[i] = Number(tag & 0xffn); tag >>= 8n; }
  return out;
}

// The bytes the tag covers when there is no extra signed data: the
// ciphertext padded to 16, then two 64-bit lengths (0 and the ciphertext's).
function tagFor(key, nonce12, sealed) {
  const lengths = new Uint8Array(16);
  new DataView(lengths.buffer).setUint32(8, sealed.length, true);
  const pad = new Uint8Array((16 - (sealed.length % 16)) % 16);
  return poly1305(block(key, 0, nonce12), join(sealed, pad, lengths));
}

// ChaCha20-Poly1305 as in RFC 8439. Returns ciphertext then tag.
export function aeadSeal(key, nonce12, plain) {
  const sealed = xor(key, nonce12, 1, plain);
  return join(sealed, tagFor(key, nonce12, sealed));
}

export function aeadOpen(key, nonce12, sealed) {
  if (sealed.length < 16) return null;
  const body = sealed.subarray(0, sealed.length - 16);
  const tag = sealed.subarray(sealed.length - 16);
  const expected = tagFor(key, nonce12, body);
  let differ = 0;
  for (let i = 0; i < 16; i++) differ |= tag[i] ^ expected[i];
  return differ ? null : xor(key, nonce12, 1, body);
}

// ------------------------------------------------------------- what's used

const NONCE = 24;

function narrow(key, nonce24) {
  return [hchacha20(key, nonce24.subarray(0, 16)), join(new Uint8Array(4), nonce24.subarray(16, 24))];
}

function randomBytes(n) {
  const out = new Uint8Array(n);
  crypto.getRandomValues(out);
  return out;
}

// Encrypts `plain` (bytes). The result is the nonce, then ciphertext and tag.
export function seal(key, plain, nonce = randomBytes(NONCE)) {
  const [subkey, nonce12] = narrow(key, nonce);
  return join(nonce, aeadSeal(subkey, nonce12, plain));
}

// Decrypts what `seal` made. Null if the key is wrong or a byte changed.
export function open(key, sealed) {
  if (sealed.length < NONCE + 16) return null;
  const [subkey, nonce12] = narrow(key, sealed.subarray(0, NONCE));
  return aeadOpen(subkey, nonce12, sealed.subarray(NONCE));
}

// The keys that belong to a pairing code.
export function keysFor(code) {
  const salt = utf8.encode('connecta-v1');
  const secret = utf8.encode(code);
  const make = (name, length) => hkdf(secret, salt, utf8.encode(name), length);
  return {
    toHost: make('to-host', 32),
    toPhone: make('to-phone', 32),
    topic: Array.from(make('topic', 16), (b) => b.toString(16).padStart(2, '0')).join(''),
  };
}

export const sealText = (key, text) => seal(key, utf8.encode(text));
export function openText(key, sealed) {
  const plain = open(key, sealed);
  return plain && new TextDecoder().decode(plain);
}
