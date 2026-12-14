// Connecta on the phone: pairs with the laptop, shows its screen, and turns
// touches and typing into pointer moves and keystrokes there.

import { Link, RelayLink, Lookout } from './signal.js';
import { thisDevice, printOf } from './device.js';
import { Session, takesHevc } from './session.js';
import { View } from './view.js';
import { Pointer } from './pointer.js';
import { Gestures } from './gestures.js';
import { Keys, bindKeys } from './keys.js';
import { Gauge } from './gauge.js';
import { Player } from './player.js';
import { Share, human } from './share.js';
import { Pad } from './pad.js';
import { Controller, keyLabel } from './controller.js';
import { PadPointer } from './padpointer.js';
import { Desk } from './desk.js';

const $ = (id) => document.getElementById(id);
const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
const sideways = matchMedia('(orientation: landscape)');

// ------------------------------------------------------------- what's kept

const store = {
  get(name, fallback) {
    try { return localStorage.getItem('connecta.' + name) ?? fallback; } catch (_) { return fallback; }
  },
  set(name, value) {
    try { localStorage.setItem('connecta.' + name, value); } catch (_) {}
  },
  drop(name) {
    try { localStorage.removeItem('connecta.' + name); } catch (_) {}
  },
};

const settings = {
  height: Number(store.get('height', '0')),
  fps: Number(store.get('fps', '60')),
  // Who draws the picture in the Android app: the app itself, or its browser (player.js).
  drawn: store.get('drawn', 'app'),
  // Whether the app sharpens a picture smaller than the screen as it stretches it (Sharp.java, from 0.11.1).
  sharp: store.get('sharp', 'off'),
  // Whether frames that come a little unevenly are kept a few milliseconds to go on evenly (tap.js, from 0.11.2).
  even: store.get('even', 'on'),
  // In a game: as many pictures a second as can be had, the picture smaller for it ('frames'), or its full size ('size'). From 0.11.6.
  games: store.get('games', 'frames'),
  // Whether the picture goes on from an older frame when part of a frame is lost (tap.js `keeps`, from 0.11.3), or waits for the part.
  kept: store.get('kept', 'on'),
  mbps: Number(store.get('mbps', '15')),
  newline: store.get('newline', 'soft'),
  mode: store.get('mode', 'pad'),
  sound: store.get('sound', 'off'),
  monitor: Number(store.get('monitor', '0')),
  // The picture as H.264, which every phone shows, or as H.265 where both
  // sides can: the same picture in fewer bits (from 0.8.0).
  codec: store.get('codec', 'h264'),
  autokey: store.get('autokey', 'on'),
  // Which of this phone's cameras the laptop's programs get, and whether
  // they get its microphone. Neither is on until a program there uses it.
  camera: store.get('camera', 'off'),
  mic: store.get('mic', 'off'),
  // Whether what is copied on one of the two is ready to paste on the other.
  clip: store.get('clip', 'on'),
  // The laptop's own screen. Not remembered here: the laptop keeps it as it
  // was left, and says which that is each time this phone connects.
  screen: 'on',
};

// Inside the Android app the page is told which version of the app it is in.
const appVersion = (/ConnectaApp\/([\d.]+)/.exec(navigator.userAgent) || [])[1] || '';
let toldUpdate = false;
// Whether the laptop and this phone's browser both do H.265 (see connect).
let hevcOffered = false;

/** Whether version `a` comes before version `b`. */
function older(a, b) {
  const [x, y] = [a, b].map((v) => String(v).split('.').map(Number));
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) < (y[i] || 0);
  }
  return false;
}

// A pairing code is 16 characters. It arrives in the link the QR code holds,
// after the #, which browsers keep to themselves. A link from 0.8.3 says
// after the code which laptop it is for: a dot, and a print of the laptop's
// key (device.js), 32 digits out of the four a code never has. A code typed
// by hand has none.
function readLink(text) {
  const tail = String(text || '').trim().split('#').pop().toLowerCase();
  const whole = /([a-z2-7]{16})\.([0189]{32})(?![0189a-z2-7])/.exec(tail);
  if (whole) return { code: whole[1], print: whole[2] };
  const found = tail.replace(/[^a-z2-7]/g, '');
  return found.length === 16 ? { code: found, print: '' } : null;
}

function readCode(text) {
  const link = readLink(text);
  return link ? link.code : '';
}

/** Pairs this device from a link, a QR code or a typed code. */
function pairFrom(link) {
  thisDevice().pairs(link.print, link.code === code);
  code = link.code;
  store.set('code', code);
}

let code = readCode(store.get('code', ''));
const linked = readLink(location.hash);
// Take it out of the address bar, so a shared screenshot or link does not carry it.
if (linked) history.replaceState(null, '', location.pathname + location.search);
// A link opened in a page that is already showing arrives as a new #.
addEventListener('hashchange', () => { if (readLink(location.hash)) location.reload(); });
// This device listens to one laptop (device.js). A link for another does
// not move it there by itself: anyone can send a link, and theirs would
// put their screen where the laptop's was. It waits for a yes (`askFirst`,
// at the end).
let pending = null;
if (linked) {
  const kept = thisDevice().expects();
  const another = linked.print ? !thisDevice().knows(linked.print) : linked.code !== code;
  if ((kept.key || kept.print) && another) pending = linked;
  else pairFrom(linked);
}

// This page is served by the laptop, packed into the Android app, and can
// stand on the internet as well, for a browser that is nowhere near the
// laptop to load (the link for any network in the Connecta window). There
// it comes over HTTPS, and a browser lets such a page talk to nothing that
// is not secure too: not to the laptop's own address at home. So from there
// the laptop is always found on the relay, at home as well; the picture
// still takes the short way once the two have found each other.
const hosted = location.protocol === 'https:' && !appVersion;
const DEFAULT_RELAY = 'https://ntfy.sh';

// Where to look for the laptop: its own address on the home network, and
// the relay it listens on for phones that are somewhere else. When the
// laptop itself served this page, its address is the page's.
// What the link says of that holds once the link itself does.
const asked = new URLSearchParams(pending ? '' : location.search);
if (hosted && linked && !pending) {
  // The link names the relay when it is not the usual one, and what a link
  // names holds until the next link.
  store.set('relay', asked.get('relay') || DEFAULT_RELAY);
}
const places = {
  lan: asked.get('lan') ?? store.get('lan', location.protocol === 'http:' ? location.host : ''),
  relay: hosted ? store.get('relay', DEFAULT_RELAY) : asked.get('relay') ?? store.get('relay', ''),
};

/** Whether the laptop can be asked directly from this page. */
function directWay() {
  return !!places.lan && places.lan !== 'none' && (!hosted || places.lan === location.host);
}

/**
 * Opens a line to the laptop, the direct way if it answers, the long way
 * round if not. Throws 'unpaired' or 'unreachable', the latter with what
 * the relay knew of the laptop (see RelayLink). `quietly` asks the laptop
 * itself only, which costs the relay nothing.
 */
async function reach(quietly = false) {
  const direct = directWay();
  const errors = [];
  const tries = [];
  let relayed = null;
  const note = (attempt) => attempt.catch((e) => { errors.push(e.message); throw e; });
  if (direct) {
    const secure = location.protocol === 'https:' && places.lan === location.host;
    tries.push(note(new Link(code, (secure ? 'wss://' : 'ws://') + places.lan + '/s', thisDevice()).open()));
  }
  let winner = null;
  if (places.relay && !quietly) {
    // At home the direct line answers within a moment, so give it a head
    // start, and leave the relay alone if it gets there.
    const server = places.relay;
    const head = new Promise((resolve) => setTimeout(resolve, direct ? 1200 : 0));
    tries.push(note(head.then(() => {
      if (winner) throw new Error('unneeded');
      const far = new RelayLink(code, server, thisDevice());
      // What the laptop said as it went is worth saying before the wait
      // for an answer, which will hardly come, is over.
      far.onword = (word) => {
        if (!winner && !session && !hasPicture && !quietly) veil(saidGone(word));
      };
      return far.open().catch((e) => { relayed = e; throw e; });
    })));
  }
  if (!tries.length) throw new Error('unreachable');
  try {
    winner = await Promise.any(tries);
  } catch (_) {
    // On a quiet look a stranger at the laptop's address proves nothing.
    // 'stranger': it knows the pairing code and is not the laptop (signal.js).
    const error = new Error(quietly ? 'unreachable' : ['stranger', 'unpaired'].find((why) => errors.includes(why)) || 'unreachable');
    throw Object.assign(error, relayed ? { word: relayed.word, opened: relayed.opened, refused: relayed.refused, skew: relayed.skew, strangers: relayed.strangers } : {});
  }
  for (const attempt of tries) attempt.then((other) => { if (other !== winner) other.close(); }, () => {});
  if (!winner.slow) {
    // Remember where it was, and where it says to look from elsewhere.
    places.lan = places.lan || location.host;
    places.relay = winner.relay || '';
    store.set('lan', places.lan);
    store.set('relay', places.relay);
  } else if (winner.lan && !hosted && places.lan !== 'none' && winner.lan !== places.lan) {
    // Found the long way round, and the laptop says where it is at home
    // today. Its address there changes now and then, and a phone that kept
    // the old one would go the long way at home too.
    places.lan = winner.lan;
    store.set('lan', winner.lan);
  }
  return winner;
}

// ------------------------------------------------------------- the pieces

const view = new View($('viewport'), $('screen'), $('cursor'));
const gauge = new Gauge($('screen'));
view.preferred = Math.min(4, Math.max(0.2, Number(store.get('zoom', '0.5')) || 0.5));
view.onzoom = (zoom) => store.set('zoom', zoom.toFixed(3));
let link = null;
let session = null;
let hostName = '';
let attempt = 0;
let busy = false;
let leaving = false;
let retryTimer = 0;
let lostTimer = 0;
let parkTimer = 0;
let noteTimer = 0;
let hasPicture = false;
// The laptop said its picture is gone for now (its lock screen, say).
let paused = false;
let wakeLock = null;
let info = { encoder: '', stream: '' };
// What the once-a-second look at the connection remembers (see keepWatch).
const watch = { tick: 0, since: 0, line: 0, decoded: -1, received: 0, stuckAt: 0, stuckFrom: 0, asked: false, restarted: -1e9, report: null, said: '', busy: false, hold: false, bytes: 0, media: 0 };

function pulse() {
  if (!calm && $('pulse').animate) {
    $('pulse').animate([{ opacity: 1 }, { opacity: 0 }], { duration: 320, easing: 'ease-out' });
  }
}

function send(line) {
  if (!session || !session.send(line)) return false;
  pulse();
  return true;
}

function note(text, ms = 3200) {
  clearTimeout(noteTimer);
  $('note').textContent = text;
  $('note').hidden = false;
  noteTimer = setTimeout(() => { $('note').hidden = true; }, ms);
}

const keys = new Keys({ box: $('text'), send, note, host: () => hostName || 'the laptop' });
keys.soft = settings.newline !== 'enter';
// While a game is played and its pointer is hidden, the pointer stays put:
// the game steers by the mouse, and a pointer put somewhere jerks its view.
const pointer = new Pointer({
  view, send, moved: () => keys.forget(), held: (fn) => keys.held(fn),
  // In a game the phone leaves the pointer alone while the game hides it,
  // unless the person took it for the game's menus (setPointerMode).
  still: () => playing() && !game.cursor && !game.pointer,
  shown: () => game.pointer,
});

// -------------------------------------------------------------- screens

function show(which) {
  document.body.dataset.show = which;
  $('pair').hidden = which !== 'pair';
  $('stage').hidden = which !== 'stage';
}

/** Covers the picture with a message. `action` adds a button, [label, fn], and `other` a second, quieter one. `number` shows large under it. */
function veil(text, { spin = true, action = null, other = null, number = '' } = {}) {
  $('veil').hidden = false;
  $('veil').classList.toggle('still', !spin);
  $('veil-text').textContent = text;
  $('veil-number').hidden = !number;
  $('veil-number').textContent = number;
  for (const [id, button] of [['veil-action', action], ['veil-other', other]]) {
    $(id).hidden = !button;
    if (button) {
      $(id).textContent = button[0];
      $(id).onclick = button[1];
    }
  }
}

function unveil() {
  $('veil').hidden = true;
  tellDesk();
}

function setStatus(state) {
  $('status').dataset.state = state;
  $('host').textContent = state === 'connected' ? hostName : state === 'off' ? 'Not connected' : 'Connecting';
  if (state !== 'connected') {
    $('ms').textContent = '';
    $('target').textContent = '';
  }
}

function unpair(message) {
  closeAll();
  store.drop('code');
  code = '';
  // And which laptop it was: the next pairing says which it is to be.
  thisDevice().forgets();
  show('pair');
  stopScan();
  $('pair-error').hidden = !message;
  $('pair-error').textContent = message || '';
}

// ------------------------------------------------------------ connecting

/**
 * Finds the laptop and starts a session. `quietly`: the laptop itself is
 * asked, not the relay, and the screen stays as it is unless it answers
 * (see `rest`).
 */
async function connect({ quietly = false } = {}) {
  clearTimeout(retryTimer);
  // Nothing goes on while a link waits for its yes (askFirst).
  if (busy || !code || pending) return;
  busy = true;
  leaving = false;
  paused = false;
  if (!quietly) {
    away.wanted = false;
    show('stage');
    setStatus('connecting');
    if (!hasPicture) veil(far.note || away.note || (attempt ? 'Reconnecting' : 'Connecting to your laptop'));
  }

  try {
    if (!link || !link.connected) link = await reach(quietly);
  } catch (e) {
    busy = false;
    link = null;
    if (e.message === 'unpaired') {
      return unpair('That pairing code is not the laptop\'s current one. Scan the QR code in the Connecta window again.');
    }
    // The phone moved to another network while this was under way: what
    // it found out belongs to the old one.
    if (moved) {
      moved = false;
      return startOver();
    }
    if (e.message === 'stranger') return posed();
    if (quietly) {
      // Asked for in earnest while this was under way.
      if (away.wanted) return tryAgain();
      return rest();
    }
    if (places.relay) return absent(e);
    // On its own Wi-Fi the laptop says when it is going, and why.
    return retry(away.word && away.word.t === 'gone'
      ? saidGone(away.word)
      : 'Can\'t reach the laptop. Check that Connecta is running on it and that this phone is on the same Wi-Fi. ' +
        'To connect from other networks, turn on "Reach from other networks" in Connecta\'s menu on the laptop.');
  }
  // Let go of while it was being found.
  if (leaving) {
    busy = false;
    link.close();
    link = null;
    return;
  }
  away.wanted = false;
  if (quietly) {
    setStatus('connecting');
    veil('Connecting to your laptop');
  }
  hostName = link.host || 'Laptop';
  store.set('host', hostName);

  // The pairing code found the laptop. Whether this device may connect is
  // for someone at the laptop to say, once (device.js).
  const reached = link;
  try {
    await reached.admit((number) => {
      door.number = number;
      door.note = startOf(laptopName()) + ' is asking whether to let this device in. ' +
        'Check that the window on its screen shows this number, then choose "Always allow" there.';
      if (link === reached && !leaving) {
        show('stage');
        setStatus('connecting');
        veil(door.note, { number });
        // The person is on their way to the laptop: keep this in sight.
        keepAwake();
      }
    });
  } catch (e) {
    busy = false;
    door.note = door.number = '';
    reached.close();
    if (link === reached) link = null;
    if (leaving) return;
    if (moved) {
      moved = false;
      return startOver();
    }
    return shutOut(e.message);
  }
  door.note = door.number = '';
  door.again = 0;
  // Let go of while someone was being asked.
  if (leaving || link !== reached) {
    busy = false;
    reached.close();
    if (link === reached) link = null;
    return;
  }
  if (!link.heeded) {
    link.heeded = true;
    link.listen(onWord);
  }

  // H.265 where this phone's person chose it, the laptop encodes it and
  // this phone's browser takes it.
  hevcOffered = !!link.hevc && takesHevc();
  $('codec-setting').hidden = !hevcOffered;
  const mine = (session = new Session(link, { hevc: hevcOffered && settings.codec === 'h265', tap: (receiver) => { appAgain(); player.attach(receiver); } }));
  gauge.watch(mine);
  share.attach(mine);
  info.aim = 0;
  info.twice = false;
  const on = (name, fn) => mine.addEventListener(name, (e) => { if (session === mine) fn(e.detail); });
  on('state', onState);
  on('video', (stream) => {
    const shown = player.stream(stream);
    if ($('screen').srcObject !== shown) $('screen').srcObject = shown;
    play();
  });
  on('open', () => {
    // Before anything else: a laptop that knows this phone decodes the
    // picture itself does not heed the browser's own player (player.js).
    sayPlayer();
    player.place(view);
    // Game mode starts afresh with each session: the laptop says in its
    // greeting whether a game is in front.
    pad.start();
    gameReset();
    sendPicture();
    sendSound();
    sendTyping();
    send('p' + performance.now());
    // What this phone is, for the laptop's log when something needs looking into.
    // "whole": the browser kept sps-pps-idr-in-keyframe (session.js), and
    // waits for a whole picture's settings before it draws it.
    const local = (session && session.pc && session.pc.localDescription && session.pc.localDescription.sdp) || '';
    // The video formats this phone's browser can take, for the log: H.265
    // would draw the same picture with a quarter fewer bits (from 0.7.3).
    let formats = [];
    try {
      const codecs = (RTCRtpReceiver.getCapabilities && RTCRtpReceiver.getCapabilities('video') || {}).codecs || [];
      formats = [...new Set(codecs.map((c) => c.mimeType.replace('video/', '')).filter((m) => !/^(rtx|red|ulpfec|flexfec-03)$/i.test(m)))];
    } catch (_) {}
    // What was left aside on the way here because it was not from the
    // laptop, for the laptop's log: nobody else should know the pairing code.
    const others = ((link && link.strangers) || 0) + mine.strangers;
    if (others) {
      trouble('on the way to this connection it left aside ' + others + (others === 1 ? ' message' : ' messages') +
        ' sent in this laptop\'s name by something else. Someone else has the pairing code: "New pairing code" in Connecta\'s menu shuts them out');
    }
    send(JSON.stringify({
      t: 'client', app: appVersion, agent: navigator.userAgent,
      page: hosted ? location.host : '',
      screen: [screen.width, screen.height, window.devicePixelRatio || 1],
      whole: local.includes('sps-pps-idr-in-keyframe=1'),
      formats,
      hevc: !!mine.hevc,
    }));
    // Why the last session was given up, if this phone gave it up itself.
    if (watch.said) {
      trouble(watch.said);
      watch.said = '';
    }
    // And what kept it from finding the laptop before this, if something did.
    const missed = store.get('missed', '');
    if (missed) {
      trouble(missed);
      store.drop('missed');
    }
    offerApp();
    // What this phone offers the laptop's programs. Whether the laptop's own
    // screen is dark is the laptop's to say, and it says so as it greets:
    // it stays as it was left, and someone there may have switched it back on.
    offerCamera();
    offerMic();
  });
  on('line', onLine);
  on('shape', (bytes) => view.setShape(bytes));

  try {
    // Not for ever: a connection closed while it is being set up can leave
    // the browser's own steps waiting for good, and with them every later
    // try, which waits for this one.
    const closed = new Promise((resolve) => mine.addEventListener('state', (e) => { if (e.detail === 'closed') resolve(); }));
    await Promise.race([mine.start(), closed]);
  } catch (e) {
    mine.close();
  }
  busy = false;
  // The phone moved to another network while this was under way, on the
  // old one for all anyone knows: start over on the new one.
  if (moved) {
    moved = false;
    if (!leaving) startOver();
  }
}

// A laptop from 0.8.2 lets in only devices that someone at its screen has
// allowed. While it asks about this one, the page says so, with the number
// the laptop's window shows too.
const door = { note: '', number: '', again: 0, barred: 0 };

/** The laptop did not let this device in: `why` is as signal.js gives it. */
function shutOut(why) {
  const laptop = laptopName();
  clearTimeout(retryTimer);
  // The line went while someone was being asked, or the laptop said to
  // start over (the question took too long to put).
  if (why === 'closed' || (why === 'again' && door.again++ < 2)) return retry();
  door.again = 0;
  setStatus('off');
  veil(
    why === 'refused' ? 'Someone at ' + laptop + ' refused this device. It can ask again in ten minutes.'
      : why === 'busy' ? 'Too many devices are asking ' + laptop + ' at once. Try again in a few minutes.'
        : why === 'proof' ? startOf(laptop) + ' could not check which device this is. Set this device\'s date and time to automatic, then ask again.'
          : 'Nobody at ' + laptop + ' answered. A new device has to be allowed on the laptop\'s own screen, once. After that it connects from anywhere.',
    { spin: false, action: ['Ask again', tryAgain] },
  );
  // Not asked again by itself: every question is a window on the laptop.
  if (wakeLock) {
    wakeLock.release().catch(() => {});
    wakeLock = null;
  }
}

function retry(message, wait) {
  attempt++;
  setStatus('connecting');
  if (message && attempt >= 2) veil(message);
  clearTimeout(retryTimer);
  if (!document.hidden && !leaving) retryTimer = setTimeout(connect, wait || Math.min(3000, 400 * 2 ** Math.min(attempt, 3)));
}

// The laptop is not to be found: asleep, switched off, or without a way to
// the internet. Asking again finds out when that changes, but away from home
// every question is a message through the relay, and the public one takes
// only so many a day from one network: a phone left asking every few
// seconds had used them up within the hour, and after that could not find a
// laptop that was back. So the questions get further apart and then stop,
// and the phone listens instead. The laptop leaves word on the relay as it
// goes, and when it is back (src/relay.rs); hearing that costs nothing, and
// tells the person what happened. At home the laptop itself goes on being
// asked, which costs nobody anything.
const away = { tries: 0, note: '', word: null, lookout: null, cut: false, wanted: false };
const AWAY_WAITS = [2500, 6000, 15000, 45000, 120000];
const ASK_AT_HOME_EVERY = 6000;

const laptopName = () => hostName || store.get('host', '') || 'the laptop';
const startOf = (text) => text.charAt(0).toUpperCase() + text.slice(1);

/** "at 09:26", and the day when it was not today. */
function when(ts) {
  const at = new Date(ts * 1000);
  const time = at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(at).setHours(0, 0, 0, 0)) / 86400000);
  return days === 0 ? 'at ' + time : days === 1 ? 'yesterday at ' + time : 'on ' + at.toLocaleDateString([], { day: 'numeric', month: 'short' }) + ' at ' + time;
}

/** What the laptop said as it went. */
function saidGone(word) {
  const laptop = laptopName();
  const at = word.ts ? ' ' + when(word.ts) : '';
  switch (word.why) {
    case 'sleep': return startOf(laptop) + ' went to sleep' + at + '. This connects by itself when it wakes up.';
    case 'off': return startOf(laptop) + ' was shut down or restarted' + at + '. This connects by itself when it is on again.';
    case 'quit': return 'Connecta was closed on ' + laptop + at + '. This connects by itself when it is started again.';
    case 'apart': return '"Reach from other networks" was turned off on ' + laptop + at + '. It can only be reached on its own Wi-Fi until that is turned on again.';
    default: return startOf(laptop) + ' went away' + at + '.';
  }
}

/** Why the laptop was not found, from what the relay knew (see RelayLink). */
function whyAbsent(found, word) {
  const laptop = laptopName();
  if (found.refused === 429) {
    return 'The relay that finds ' + laptop + ' has taken as many messages from this network as it allows for now. Try again in a while.';
  }
  if (!found.opened) {
    return navigator.onLine === false
      ? 'This device is offline.'
      : 'Can\'t reach ' + laptop + '. Check this device\'s internet connection, and that the laptop is switched on and awake.';
  }
  if (word && word.t === 'gone') return saidGone(word);
  if (found.strangers) return notTheLaptop();
  if (Math.abs(found.skew || 0) > 240) {
    return startOf(laptop) + ' does not answer, and this device\'s clock is ' + Math.round(Math.abs(found.skew) / 60) +
      ' minutes off. Set its date and time to automatic: the laptop takes no message with the wrong time on it.';
  }
  if (word) return startOf(laptop) + ' does not answer. It may be asleep, switched off or without internet.';
  return 'Can\'t find the laptop. It has to be switched on and awake, with Connecta running' +
    (hosted || appVersion ? ' and "Reach from other networks" turned on in Connecta\'s menu.' : '.');
}

/** The same for the laptop's log, which gets it when the laptop is next found. */
function noteMissed(found, word) {
  if (store.get('missed', '')) return;
  const said = word ? ', whose last word was "' + (word.t === 'gone' ? word.why || 'gone' : 'here') + '" ' + when(word.ts) : ', which had left no word';
  const why = found.refused === 429 ? 'the relay took no more messages from its network'
    : !found.opened ? 'it could not reach the relay'
      // (The laptop's log takes two hundred characters of this.)
      : found.strangers ? 'something else answered in its name, and not the laptop' + said
        : 'the relay was there and the laptop' + said + ', gave no answer';
  store.set('missed', 'earlier, ' + when(Date.now() / 1000) + ' by its clock, it looked for the laptop and did not find it: ' + why);
}

/**
 * Something that knows the pairing code answers in the laptop's name, and
 * is not the laptop this device listens to (signal.js). It was left aside.
 * Either Connecta was set up afresh on the laptop, which gives it another
 * key, or someone else has the pairing code.
 */
function notTheLaptop() {
  const laptop = laptopName();
  return 'Something answers for ' + laptop + ' that is not the laptop this device is paired with, so this device did not go on. ' +
    'If Connecta was set up again on the laptop, pair again from the QR code in its window. ' +
    'If not, someone else has your pairing code: choose "New pairing code" in Connecta\'s menu on the laptop.';
}

/** The same, met at the laptop's own address, where nothing else is tried. */
function posed() {
  busy = false;
  setStatus('off');
  if (!store.get('missed', '')) {
    store.set('missed', 'earlier, ' + when(Date.now() / 1000) + ' by its clock, something at this laptop\'s address knew the pairing code and was not this laptop. It did not go on');
  }
  veil(notTheLaptop(), { spin: false, action: ['Try again', tryAgain], other: ['Pair again', () => unpair('')] });
  if (wakeLock) {
    wakeLock.release().catch(() => {});
    wakeLock = null;
  }
}

function absent(found) {
  if (found.word && (!away.word || found.word.ts >= away.word.ts)) away.word = found.word;
  const word = away.word;
  away.tries++;
  away.cut = !found.opened;
  away.note = whyAbsent(found, word);
  noteMissed(found, word);
  lookOut();
  // After word that it was going, one more look in case it is just back.
  const more = word && word.t === 'gone' ? 1 : AWAY_WAITS.length;
  if (found.refused === 429 || away.tries > more) {
    setStatus('off');
    veil(away.note, { spin: false, action: ['Try again', tryAgain] });
    // Nothing here needs the phone's screen held on any more.
    if (wakeLock) {
      wakeLock.release().catch(() => {});
      wakeLock = null;
    }
    return rest();
  }
  setStatus('connecting');
  veil(word && word.t === 'gone' ? away.note : away.note + ' Trying again.');
  clearTimeout(retryTimer);
  if (!document.hidden && !leaving) retryTimer = setTimeout(connect, AWAY_WAITS[away.tries - 1]);
}

/** While no more is asked of the relay, the laptop itself still is, where it can be. */
function rest() {
  clearTimeout(retryTimer);
  if (leaving || document.hidden || !directWay()) return;
  retryTimer = setTimeout(() => connect({ quietly: true }), ASK_AT_HOME_EVERY);
}

function tryAgain() {
  away.tries = 0;
  attempt = 0;
  // A quiet look is under way: this one follows it.
  if (busy) {
    away.wanted = true;
    if (door.note) veil(door.note, { number: door.number });
    else if (!hasPicture) veil(away.note || 'Connecting to your laptop');
    return;
  }
  away.wanted = false;
  connect();
}

/** Listens for the laptop's word that it is back. */
function lookOut() {
  if (away.lookout || !places.relay) return;
  away.lookout = new Lookout(code, places.relay, away.word ? away.word.ts : 0, (word) => {
    away.word = word;
    if (session || leaving) return;
    if (word.t === 'here') return tryAgain();
    away.note = saidGone(word);
    if (!busy) veil(away.note, { spin: false, action: ['Try again', tryAgain] });
  }, () => {
    // The relay could not be reached before, and now it can.
    if (away.cut && !session && !leaving) {
      away.cut = false;
      tryAgain();
    }
  });
}

function foundAgain() {
  if (away.lookout) away.lookout.stop();
  Object.assign(away, { tries: 0, note: '', word: null, lookout: null, cut: false, wanted: false });
}

/** The laptop's word on the line of a session: it is going, and why. */
function onWord(message) {
  if (message.t !== 'gone' && message.t !== 'here') return;
  away.word = { t: message.t, why: String(message.why || ''), ts: Number(message.ts) || 0 };
  if (message.t !== 'gone' || leaving) return;
  // No need to find out the slow way, from a picture that stops.
  away.note = saidGone(away.word);
  if (link) link.close();
  link = null;
  if (session) session.close();
}

// Away from home the laptop can be found, through the relay, and still be
// out of reach: its router, or this phone's network, may not let the two
// connect to each other. Trying again helps little then, and every try
// costs the relay a few messages, of which it allows only so many a day.
// So the tries get further apart and then stop, and the phone says why.
const far = { failures: 0, note: '' };
const FAR_WAITS = [1500, 6000, 20000, 60000];

function farFailure(blocked, answered, others) {
  const laptop = hostName || 'the laptop';
  far.failures++;
  far.note = blocked
    ? 'Found ' + laptop + ', but its router is keeping this phone out. Mobile networks need one rule in that router. ' +
      'On ' + laptop + ', open Connecta\'s menu and choose "Mobile networks" for the steps.'
    : answered
      ? 'Found ' + laptop + ', but this network and the one it is on will not let the two connect to each other.'
      : others
        // Only answers that were not the laptop's came (session.js).
        ? 'Found ' + laptop + ', but the answer to this device\'s request came from something else, and this device did not take it. ' +
          'Someone else has your pairing code: choose "New pairing code" in Connecta\'s menu on the laptop.'
        : 'Found ' + laptop + ', but it did not answer the request to connect.';
  if (others && !answered && !store.get('missed', '')) {
    store.set('missed', 'earlier, ' + when(Date.now() / 1000) + ' by its clock, the only answer to its request to connect came from something that is not this laptop. ' +
      'Someone else has the pairing code');
  }
  if (far.failures > FAR_WAITS.length) {
    setStatus('off');
    veil(far.note, { spin: false, action: ['Try again', () => { far.failures = 0; attempt = 0; connect(); }] });
    return;
  }
  veil(far.note + ' Trying again.');
  retry(undefined, FAR_WAITS[far.failures - 1]);
}

function onState(state) {
  clearTimeout(lostTimer);
  if (state === 'connected') {
    attempt = 0;
    watch.since = 0;
    far.failures = 0;
    far.note = '';
    door.barred = 0;
    foundAgain();
    if (session) session.reached = true;
    setStatus('connected');
    if (hasPicture) unveil();
    else veil('Waiting for the screen');
    keepAwake();
  } else if (state === 'lost') {
    setStatus('connecting');
    // The network often comes back by itself. Give it a few seconds.
    lostTimer = setTimeout(() => { if (session) session.close(); }, 6000);
  } else if (state === 'closed') {
    onBarred({ on: false });
    // Found through the relay, and never got through.
    const stranded = session && !session.reached && link && link.slow;
    const [blocked, answered, others] = [!!(session && session.blocked), !!(session && session.answer), session ? session.strangers : 0];
    // The laptop took the request for one from a device nobody has let in.
    const barred = !!(session && session.barred);
    session = null;
    share.attach(null);
    gameReset();
    hasPicture = false;
    stopCamera();
    stopMic();
    // The next look for the laptop asks afresh whether it is there. A line
    // to the relay stays up whatever becomes of the laptop, and a session
    // offered down it to a laptop that has gone waits half a minute for
    // nothing, and then blames the network.
    if (link && link.slow) {
      link.close();
      link = null;
    }
    if (leaving) return;
    if (barred) {
      // It was let in a moment ago, and has been forgotten on the laptop
      // since, or "this time only" ran out: ask afresh, on a new line.
      if (link) link.close();
      link = null;
      if (door.barred++ < 2) return retry(undefined, 400);
      door.barred = 0;
      setStatus('off');
      veil(startOf(laptopName()) + ' is not taking requests from this device.', { spin: false, action: ['Ask again', tryAgain] });
      return;
    }
    if (stranded) return farFailure(blocked, answered, others);
    // The laptop said it was going: no need to ask the relay whether it is there.
    if (places.relay && away.word && away.word.t === 'gone') return absent({ word: away.word, opened: true, refused: 0, skew: 0 });
    veil(away.note || 'Reconnecting');
    retry();
  }
}

function closeAll() {
  leaving = true;
  clearTimeout(retryTimer);
  clearTimeout(lostTimer);
  if (away.lookout) away.lookout.stop();
  away.lookout = null;
  // A session that is still there ends the game as it closes (gameReset).
  // With none, the screen filled and turned for the game is let go here.
  if (session) session.close();
  else endGame();
  if (link) link.close();
  player.leave();
  session = null;
  link = null;
  hasPicture = false;
  if (wakeLock) { wakeLock.release().catch(() => {}); wakeLock = null; }
}

async function keepAwake() {
  try {
    if (!wakeLock && navigator.wakeLock) {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; });
    }
  } catch (_) {}
}

function pictureIsBack() {
  hasPicture = true;
  if (session && session.state === 'connected' && !paused) unveil();
}

// The first frame, and every change of size, shows up as a resize.
// (Not where the app draws the picture: the element then plays the grey
// stand-in the browser's own player is kept busy with, see tap.js.)
$('screen').addEventListener('resize', () => { if (player.mode !== 'app') pictureIsBack(); });

// A stream that starts again at the size it had makes no 'resize'. Then the
// next frame to be shown says the picture is back. Where a phone cannot say
// when one is shown, the picture it still has is uncovered after a moment:
// a cover left up for good would keep every touch from the laptop.
function awaitPicture() {
  const screen = $('screen');
  const mine = session;
  const back = () => { if (session === mine && !paused) pictureIsBack(); };
  if (screen.requestVideoFrameCallback && player.mode !== 'app') screen.requestVideoFrameCallback(back);
  player.next(back);
  setTimeout(() => { if (screen.videoWidth && player.mode !== 'app') back(); }, 1500);
}

// ------------------------------------------------- lines from the laptop

function onLine(line) {
  watch.line = performance.now();
  const body = line.slice(1);
  switch (line[0]) {
    case 'p': {
      if (body === '') break;       // "still here" during a long edit, not a timed echo
      const trip = performance.now() - Number(body);
      if (trip >= 0) $('ms').textContent = Math.max(1, Math.round(trip)) + ' ms';
      break;
    }
    case 'c': {
      const [x, y, visible] = body.split(',').map(Number);
      // Whether the laptop's own pointer shows, as against where this phone last put it.
      game.cursor = visible !== 0;
      pointer.fromLaptop(x, y, visible !== 0);
      break;
    }
    case 'w':
      $('target').textContent = body;
      game.title = body;
      break;
    case 'x': {
      // A window run as administrator is in front and the phone has been
      // told so (the bar, or the game's chip): not again with every key.
      // Nothing at all while a controller is what plays the game.
      const now = performance.now();
      if (game.barred && ((playing() && game.notice.mode === 'pad') || now - game.refusedAt < 60000)) break;
      game.refusedAt = now;
      note(hostName + ' could not take that key.', 4000);
      break;
    }
    case 'r': {
      // The game's rumble, from 0.9.0: both motors 0 to 255, and for how long.
      const [large, small, ms] = body.split(',').map(Number);
      if (playing() || pad.hasPads) pad.rumble(large, small, ms, padPrefs.buzz);
      break;
    }
    case '{': {
      let message;
      try { message = JSON.parse(line); } catch (_) { break; }
      if (message.t === 'format') {
        view.setScreen(message.screen[0], message.screen[1]);
        showSizes(message.screen[0], message.screen[1]);
        // A limit on the frames a second belongs to the size it was found
        // at: the laptop says so again after this if one holds.
        Object.assign(info, { encoder: message.encoder, stream: message.stream.join(' × ') + ' at up to ' + message.fps + ' a second', pace: 0 });
        checkDecoder(message.stream[0], message.stream[1], message.fps, message.codec === 'H265' ? 'H265' : 'H264');
        showScreens(message.monitors || 1, message.monitor || 0);
        paused = false;
        if (hasPicture) unveil();
        else awaitPicture();
      } else if (message.t === 'paused') {
        paused = true;
        hasPicture = false;
        veil(message.why, { spin: false });
      } else if (message.t === 'camera') {
        onCamera(message);
      } else if (message.t === 'mic') {
        onMic(message);
      } else if (message.t === 'screen') {
        settings.screen = message.on ? 'on' : 'off';
        showChoices();
      } else if (message.t === 'barred') {
        onBarred(message);
      } else if (message.t === 'playing') {
        onPlaying(message);
      } else if (message.t === 'counted') {
        player.counted(message.bits);
      } else if (message.t === 'kept') {
        player.kept(!!message.on);
      } else if (message.t === 'aim') {
        info.aim = message.kbps;
        info.twice = !!message.twice;
      } else if (message.t === 'hevc' && !message.on) {
        // The laptop saw that this phone shows nothing of an H.265 picture,
        // and went back to H.264. Not asked for again.
        settings.codec = 'h264';
        store.set('codec', 'h264');
        showChoices();
        note('This phone did not show the H.265 picture. Back to H.264.', 6000);
      } else if (message.t === 'pace') {
        // The laptop sends fewer frames a second than asked for, as many as
        // this phone's decoder was seen to keep up with (from 0.8.0).
        info.pace = message.fps && message.fps < message.of ? message.fps : 0;
      } else if (message.t === 'refused') {
        note('The laptop could not take that: ' + message.why, 5000);
      } else if (message.t === 'text' && message.on) {
        wantKeyboard();
      } else if (message.t === 'game') {
        onGame(message);
      } else if (message.t === 'padstate') {
        onPadState(message);
      } else if (message.t === 'front') {
        game.front = message;
      } else if (message.t === 'notgame') {
        onNotGame(message);
      } else if (message.t === 'padprefs') {
        onPadPrefs(message);
      }
      break;
    }
  }
}

function sendPicture() {
  send(JSON.stringify({ t: 'video', height: settings.height, fps: settings.fps, mbps: settings.mbps, monitor: settings.monitor, games: settings.games === 'size' ? 'size' : 'frames' }));
}

// Whether the laptop should say when a tap lands in a place that takes text.
// Not while a game is played: a keyboard that pops up over it is in the way.
function sendTyping() {
  // Nor on a computer, whose keyboard is always there.
  const auto = settings.autokey === 'on' && !playing() && !desk.computer;
  game.typing = auto;
  send(JSON.stringify({ t: 'keyboard', auto }));
}

// ------------------------------------------- a window that cannot be worked

// Windows drops every tap and key Connecta sends while a window that runs
// as administrator is in front (Task Manager, for one), wherever the tap
// lands, and does not say so. The laptop tells the phone when such a window
// arrives. All that can be done from here is to watch it, or to have the
// window that was in front before put back there.
//
// It waits two seconds, for a window that is gone by then is not worth the
// words, and stays away while a game is played: a controller still reaches
// a game run as administrator, and the game's own chip says what does not.
let barredTimer = 0;
function onBarred(message) {
  game.barred = message.on ? message : null;
  clearTimeout(barredTimer);
  barredTimer = 0;
  if (message.on) {
    $('barred-text').textContent = (message.title || 'The window in front') +
      ' runs as administrator, and Windows drops every tap and key while it is in front. To work it from here, turn on' +
      ' "Let phones work windows that run as administrator" in Connecta\'s menu on the laptop.';
    barredTimer = setTimeout(() => { barredTimer = 0; showBarred(); }, 2000);
  }
  showBarred();
}
function showBarred() {
  $('barred').hidden = !game.barred || !!barredTimer || playing();
}
$('barred-leave').addEventListener('click', () => send(JSON.stringify({ t: 'leave' })));

// ------------------------------------------------------------ keeping watch

// A connection can look alive and be of no use: the control line gone
// quiet, or frames arriving that this phone cannot turn into a picture.
// Once a second this looks for both and does what a person would: asks for
// a fresh picture and, failing that, connects again. It also sends the
// laptop a line now and then on how the picture is doing, for its log.
const SILENT_MS = 8000;
// With the picture still arriving, a quiet control line is a line held up,
// not a dead one: a lost packet on it is sent again after a wait that
// doubles each time. Connecting again would cost more than waiting it out.
const SILENT_WITH_PICTURE_MS = 20000;
const STUCK_MS = 2500;
const TELL_EVERY_MS = 15000;

function trouble(what) {
  if (session) session.send(JSON.stringify({ t: 'trouble', what }));
}

/** Gives the session up and starts another. `why` reaches the laptop's log on the new one. */
function again(why, say) {
  watch.said = why;
  note(say, 4000);
  if (session) session.close();
}

async function keepWatch() {
  const now = performance.now();
  const slept = now - watch.tick > 3000;
  watch.tick = now;
  const mine = session;
  fastPanel(!!(mine && mine.state === 'connected' && !document.hidden));
  if (!mine || mine.state !== 'connected' || document.hidden) {
    watch.since = 0;
    return;
  }
  if (slept || !watch.since) {
    // Just connected, or this phone has been asleep: count from here.
    Object.assign(watch, { since: now, line: now, decoded: -1, received: 0, stuckAt: 0, asked: false, report: null, bytes: 0, media: now });
    return;
  }
  // The laptop answers a ping every two seconds. Silence for this long
  // means the line is dead, whatever the connection says of itself.
  const quiet = now - watch.line;
  if (quiet > SILENT_MS && (now - watch.media > 3000 || quiet > SILENT_WITH_PICTURE_MS)) {
    again('no word from the laptop for ' + Math.round((now - watch.line) / 1000) + ' s on a connection that looked alive; connected again',
      'Lost touch with ' + (hostName || 'the laptop') + '. Connecting again.');
    return;
  }
  if (watch.busy) return;
  watch.busy = true;
  let report = null;
  try { report = await mine.pc.getStats(); } catch (_) {}
  watch.busy = false;
  if (!report || session !== mine) return;
  let video = null, pair = null, sound = null, playout = null;
  report.forEach((s) => {
    if (s.type === 'inbound-rtp' && s.kind === 'video') video = s;
    if (s.type === 'inbound-rtp' && s.kind === 'audio') sound = s;
    if (s.type === 'media-playout') playout = s;
    if (s.type === 'candidate-pair' && s.nominated && s.state === 'succeeded') pair = s;
  });
  if (!video) return;
  video = player.dress(video);
  // Something of the picture arrived since the last look: the connection is alive.
  if ((video.bytesReceived || 0) !== watch.bytes) {
    watch.bytes = video.bytesReceived || 0;
    watch.media = now;
  }

  // Frames that arrive whole and are not shown: the decoder has lost its place.
  const decoded = video.framesDecoded || 0;
  const received = video.framesReceived || 0;
  if (decoded !== watch.decoded) {
    watch.stuckAt = 0;
    watch.asked = false;
  } else if (received > watch.received && !watch.stuckAt) {
    watch.stuckAt = now;
    watch.stuckFrom = watch.received;
  }
  watch.decoded = decoded;
  watch.received = received;
  if (watch.stuckAt && now - watch.stuckAt >= STUCK_MS && received - watch.stuckFrom >= 5) {
    const what = (received - watch.stuckFrom) + ' frames arrived in ' + ((now - watch.stuckAt) / 1000).toFixed(1) + ' s and none could be shown';
    if (!watch.asked) {
      watch.asked = true;
      watch.stuckAt = now;
      watch.stuckFrom = received;
      trouble(what + '; asked for a whole picture');
      mine.send('{"t":"key"}');
      play();
    } else if (now - watch.restarted > 30000) {
      watch.restarted = now;
      again(what + ' after a whole picture was asked for; connected again', 'The picture got stuck. Connecting again.');
      return;
    }
  }
  tell(video, pair, now, sound, playout);
}
setInterval(keepWatch, 1000);

// The panel at its highest refresh rate while the laptop's picture is on
// screen: from 0.7.3 the app can ask Android for it (MainActivity.quick).
let panelFast = null;
function fastPanel(on) {
  if (on === panelFast || !shell || !shell.fast) return;
  panelFast = on;
  try { shell.fast(on); } catch (_) {}
}

// How often the panel refreshes as this page sees it: the time between
// forty animation frames, at the middle. Measured as a session begins and
// shortly before each line for the log.
let panelHz = 0;
let panelMeasuring = false;
function measurePanel() {
  if (panelMeasuring) return;
  panelMeasuring = true;
  const times = [];
  const step = (t) => {
    times.push(t);
    if (times.length < 41) return requestAnimationFrame(step);
    panelMeasuring = false;
    const gaps = times.slice(1).map((t, i) => t - times[i]).sort((a, b) => a - b);
    const middle = gaps[gaps.length >> 1];
    if (middle > 0) panelHz = Math.round(1000 / middle);
  };
  requestAnimationFrame(step);
}

// Whether this phone says it decodes the stream as it is sent smoothly and
// in its hardware. Its browser names the decoder it uses only while the page
// films or fills the screen, so this is asked instead, once for each format
// the laptop sends (from 0.7.3).
let decoderFit = null;
function checkDecoder(width, height, fps, codec = 'H264') {
  const size = (codec === 'H264' ? '' : codec + ' ') + width + 'x' + height + ' at ' + fps;
  if (decoderFit && decoderFit.size === size) return;
  const fit = (decoderFit = { size });
  if (!navigator.mediaCapabilities || !navigator.mediaCapabilities.decodingInfo) return;
  navigator.mediaCapabilities.decodingInfo({
    type: 'webrtc', video: { contentType: 'video/' + codec, width, height, bitrate: 8000000, framerate: fps },
  }).then((answer) => {
    Object.assign(fit, { supported: !!answer.supported, smooth: !!answer.smooth, efficient: !!answer.powerEfficient });
  }).catch(() => {});
}

let ownBefore = null;
function ownSince(count) {
  // A count that ran backwards is the player counting from nothing again,
  // after a new session. Any of them, not only the frames arrived: a busy
  // second session had more arrive than the last before fewer were shown,
  // and the log read "-43978 went on the glass" (0.10.5).
  const again = !ownBefore || ['arrived', 'shown', 'skipped', 'lapses', 'left'].some((name) => (count[name] || 0) < (ownBefore[name] || 0));
  // Only what ran backwards counts from nothing: the player begins some of
  // its counts again for a new session and goes on with the rest. (Mobile
  // data, 0.11.3: a session's first quarter of a minute read "0 sent, 40
  // gone on from by the phone", the 40 being the sessions before it.)
  const went = Object.entries(ownBefore || {}).filter(([name, was]) => name !== 'took' && typeof was === 'number' && (count[name] || 0) >= was);
  const before = !again ? ownBefore : { arrived: 0, shown: 0, skipped: 0, lapses: 0, left: 0, stalls: 0, stalled: 0, timed: 0, missed: 0, stale: 0, stood: 0, ...Object.fromEntries(went), took: 0 };
  ownBefore = { ...count, took: player.took || 0 };
  return {
    kind: player.mode, arrived: count.arrived - before.arrived, shown: count.shown - before.shown, skipped: count.skipped - before.skipped,
    lapses: count.lapses - before.lapses, left: count.left - before.left, queue: count.queue,
    hz: count.hz || undefined, hold: count.hold || undefined,
    // Kept before the decoder for evenness, how late 95 in 100 arrive, and how often a frame was handed on late enough to see.
    kept: count.kept || undefined, late: count.late || undefined, out: count.out || undefined,
    rough: Math.max(0, (count.rough || 0) - (before.rough || 0)), roughMs: Math.max(0, (count.roughMs || 0) - (before.roughMs || 0)),
    dec: Math.max(0, (count.dec || 0) - (before.dec || 0)), decoded: Math.max(0, (count.decoded || 0) - (before.decoded || 0)),
    stalls: Math.max(0, (count.stalls || 0) - (before.stalls || 0)), stalled: Math.max(0, (count.stalled || 0) - (before.stalled || 0)),
    timed: Math.max(0, (count.timed || 0) - (before.timed || 0)), missed: Math.max(0, (count.missed || 0) - (before.missed || 0)),
    stale: Math.max(0, (count.stale || 0) - (before.stale || 0)),
    // The stand-in pictures the browser's own player was handed, and how
    // many it decoded; `idle` once it is handed none for decoding too few.
    stood: Math.max(0, (count.stood || 0) - (before.stood || 0)), took: Math.max(0, (player.took || 0) - (before.took || 0)),
    idle: player.idle || undefined,
    // Grey pictures from the laptop that came before the frames they were sent behind, and how often those never came.
    held: Math.max(0, (count.held || 0) - (before.held || 0)), vain: Math.max(0, (count.vain || 0) - (before.vain || 0)),
    // Frames built on an older one that the player went on from, and those it could not use.
    from: Math.max(0, (count.from || 0) - (before.from || 0)), lone: Math.max(0, (count.lone || 0) - (before.lone || 0)),
  };
}

/** A line for the laptop's log on how the last while went. Numbers only. */
function tell(video, pair, now, sound, playout) {
  const seen = {
    at: now, decoded: video.framesDecoded || 0, bytes: video.bytesReceived || 0, lost: video.packetsLost || 0,
    nack: video.nackCount || 0, pli: video.pliCount || 0, freezes: video.freezeCount || 0, dropped: video.framesDropped || 0,
    delay: video.jitterBufferDelay || 0, emitted: video.jitterBufferEmittedCount || 0,
    // How long the decoder took, from the first packet of a frame to its
    // last, and from its first packet to decoded; and whole pictures.
    decoding: video.totalDecodeTime || 0, gathering: video.totalAssemblyTime || 0, gathered: video.framesAssembledFromMultiplePackets || 0,
    processing: video.totalProcessingDelay || 0, keys: video.keyFramesDecoded || 0, least: video.jitterBufferMinimumDelay || 0,
    // The sound: how long it is held, what it is held for, and how much of
    // it was made up for packets that were missing or stretched to fit.
    sDelay: (sound && sound.jitterBufferDelay) || 0, sTarget: (sound && sound.jitterBufferTargetDelay) || 0,
    sEmitted: (sound && sound.jitterBufferEmittedCount) || 0, sSamples: (sound && sound.totalSamplesReceived) || 0,
    sMade: sound ? (sound.concealedSamples || 0) - (sound.silentConcealedSamples || 0) : 0,
    sStretched: sound ? (sound.insertedSamplesForDeceleration || 0) + (sound.removedSamplesForAcceleration || 0) : 0,
    sOut: (playout && playout.totalPlayoutDelay) || 0, sOutCount: (playout && playout.totalSamplesCount) || 0,
  };
  const last = watch.report;
  if (!last) {
    watch.report = seen;
    panelHz = 0;
    measurePanel();
    return;
  }
  if (now - last.at < TELL_EVERY_MS) {
    if (now - last.at >= TELL_EVERY_MS - 2000) measurePanel();
    return;
  }
  watch.report = seen;
  const since = (name) => seen[name] - last[name];
  // Nothing moved and nothing went wrong: not worth a line. Nor is a count
  // that ran backwards, which is the phone starting its counting again.
  if (since('decoded') < 0 || since('bytes') < 0) return;
  if (!since('decoded') && !since('lost') && !since('freezes') && !since('pli')) return;
  const seconds = (now - last.at) / 1000;
  // Seconds a frame or a sound sample, in ms to a tenth; and a share, in 1000.
  const per = (total, count) => since(count) > 0 ? Math.round((since(total) / since(count)) * 10000) / 10 : 0;
  const share = (part, all) => since(all) > 0 ? Math.round((since(part) / since(all)) * 1000) : 0;
  let panel = '';
  if (shell && shell.refresh) try { panel = String(shell.refresh() || ''); } catch (_) {}
  session.send(JSON.stringify({
    t: 'stats', seconds: Math.round(seconds), frames: since('decoded'),
    size: [video.frameWidth || 0, video.frameHeight || 0],
    kbps: Math.round((since('bytes') * 8) / 1000 / seconds),
    wait: since('emitted') > 0 ? Math.round((since('delay') / since('emitted')) * 1000) : 0,
    lost: since('lost'), nack: since('nack'), pli: since('pli'), freezes: since('freezes'), dropped: since('dropped'),
    rtt: pair && pair.currentRoundTripTime != null ? Math.round(pair.currentRoundTripTime * 1000) : -1,
    held: watch.hold,
    // How long frames were held up on the way: as a rule, and at worst.
    ...gauge.summary(),
    // The phone's decoder and panel, and its sound (from 0.7.3). A figure
    // the browser does not give is left out.
    dec: per('decoding', 'decoded'), proc: per('processing', 'decoded'), asm: per('gathering', 'gathered'),
    least: per('least', 'emitted'), kd: since('keys'),
    impl: video.decoderImplementation ? String(video.decoderImplementation).slice(0, 80) : undefined,
    // A player of this page's own (player.js): how many frames it put on
    // the glass and how many it let go for a newer one, how often it lost
    // its place, how many frames wait for its decoder.
    own: player.own && player.count ? ownSince(player.count) : undefined,
    pe: video.powerEfficientDecoder,
    fit: decoderFit && decoderFit.supported != null ? decoderFit : undefined,
    hz: panelHz || undefined, panel,
    sound: since('sEmitted') > 0 ? {
      wait: per('sDelay', 'sEmitted'), aim: per('sTarget', 'sEmitted'), made: share('sMade', 'sSamples'),
      stretched: share('sStretched', 'sSamples'), out: per('sOut', 'sOutCount'),
    } : undefined,
  }));
}

// ------------------------------------------------- camera and microphone

// This phone's camera and microphone, standing in for the laptop's. A page
// may only use them where the browser counts it as secure: in the app, not
// on the page the laptop serves over plain HTTP.
//
// Choosing one in the settings does not switch it on. It tells the laptop it
// is on offer. The laptop says when a program there starts using it (a call
// begins in Discord, say) and again when it stops, and only between those
// two is anything recorded.
const mediaAllowed = !!(window.isSecureContext && navigator.mediaDevices);
$('camera-offer').hidden = !mediaAllowed;
let cameraStream = null;
let cameraWanted = false;
let micStream = null;
let micWanted = false;
let micCable = '';

// The app asks Android for the permission before anything needs it, so the
// question comes while the settings are open and not in the middle of a call.
const awaited = {};
function allow(kind) {
  if (!shell || !shell.allow) return Promise.resolve(true);
  return new Promise((resolve) => {
    awaited[kind] = resolve;
    try { shell.allow(kind); } catch (_) { resolve(true); }
  });
}
window.connectaAllowed = (kind, granted) => {
  const answer = awaited[kind];
  delete awaited[kind];
  if (answer) answer(!!granted);
};

function forget(name) {
  settings[name] = 'off';
  store.set(name, 'off');
  showChoices();
}

/** Tells the laptop whether this phone's camera is on offer. */
async function offerCamera() {
  if (!mediaAllowed) return;
  if (settings.camera === 'off') {
    stopCamera();
    send(JSON.stringify({ t: 'camera', arm: false }));
    return showHelp();
  }
  if (!(await allow('camera'))) {
    note('Connecta needs permission to use the camera.', 4000);
    return forget('camera');
  }
  send(JSON.stringify({ t: 'camera', arm: true }));
  // Front changed to back, or back to front, while it is on.
  if (cameraStream) startCamera();
  showHelp();
}

function onCamera(message) {
  if ('offered' in message && message.armed && !message.offered) {
    note('This build of Connecta on the laptop cannot offer a camera to its programs.', 5000);
    return forget('camera');
  }
  if ('want' in message) {
    cameraWanted = !!message.want;
    if (cameraWanted && settings.camera !== 'off') startCamera();
    else stopCamera();
  }
  if ('fps' in message) cameraSeen = message;
  showHelp();
}
let cameraSeen = null;

function stopCamera() {
  if (cameraStream) for (const track of cameraStream.getTracks()) track.stop();
  const was = cameraStream;
  cameraStream = null;
  cameraSeen = null;
  $('selfie').srcObject = null;
  $('selfie').hidden = true;
  if (was && session) session.setCamera(null).catch(() => {});
}

async function startCamera() {
  if (!session || session.state !== 'connected') return;
  if (cameraStream) for (const track of cameraStream.getTracks()) track.stop();
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: settings.camera, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } },
      audio: false,
    });
  } catch (_) {
    note('Connecta needs permission to use the camera.', 4000);
    return forget('camera');
  }
  // The program on the laptop may have let go while the camera was starting.
  if (!cameraWanted || settings.camera === 'off' || !session) {
    for (const track of stream.getTracks()) track.stop();
    return;
  }
  cameraStream = stream;
  if (!(await session.setCamera(stream).catch(() => false))) {
    note('This phone cannot send video in a form the laptop understands.', 5000);
    stopCamera();
    return forget('camera');
  }
  $('selfie').srcObject = stream;
  $('selfie').hidden = false;
  $('selfie').play().catch(() => {});
  showHelp();
}

/** Tells the laptop whether this phone's microphone is on offer. */
async function offerMic() {
  if (!mediaAllowed) return;
  if (settings.mic === 'off') {
    stopMic();
    send(JSON.stringify({ t: 'mic', arm: false }));
    return showHelp();
  }
  if (!(await allow('microphone'))) {
    note('Connecta needs permission to use the microphone.', 4000);
    return forget('mic');
  }
  send(JSON.stringify({ t: 'mic', arm: true }));
  showHelp();
}

function onMic(message) {
  if ('cable' in message && message.armed) {
    if (!message.cable) {
      // The laptop has nothing to play a voice into. Say what it takes, in the settings.
      micCable = '';
      micMissing = true;
      return forget('mic');
    }
    micCable = message.cable;
    micMissing = false;
    // Someone who talks through the phone wants to hear the answer there too.
    if (settings.sound !== 'on') {
      settings.sound = 'on';
      store.set('sound', 'on');
      sendSound();
      note('The laptop\'s sound now plays on this phone too, so you can hear who you are talking to.', 5000);
    }
  }
  if ('want' in message) {
    micWanted = !!message.want;
    if (micWanted && settings.mic !== 'off') startMic();
    else stopMic();
  }
  showHelp();
}
let micMissing = false;

function stopMic() {
  if (micStream) for (const track of micStream.getTracks()) track.stop();
  const was = micStream;
  micStream = null;
  if (was && session) session.setMic(null).catch(() => {});
}

async function startMic() {
  if (!session || session.state !== 'connected' || micStream) return;
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      // The phone takes its own loudspeaker out of what the microphone hears.
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      video: false,
    });
  } catch (_) {
    note('Connecta needs permission to use the microphone.', 4000);
    return forget('mic');
  }
  if (!micWanted || settings.mic === 'off' || !session) {
    for (const track of stream.getTracks()) track.stop();
    return;
  }
  micStream = stream;
  await session.setMic(stream).catch(() => {});
  showHelp();
}

/** What the settings say under the camera and the microphone. */
function showHelp() {
  const laptop = hostName || 'the laptop';
  $('camera-help').textContent = settings.camera === 'off'
    ? 'Off. Programs on ' + laptop + ' use its own camera.'
    : cameraStream
      ? 'On now: a program on ' + laptop + ' is using it' +
        (cameraSeen && cameraSeen.fps ? ', ' + cameraSeen.width + ' × ' + cameraSeen.height + ' at ' + cameraSeen.fps + ' a second.' : '.')
      : 'Ready, and off. In Discord, in a browser (Messenger, Meet, Zoom) or another program on ' + laptop +
        ', choose the camera called Connecta Phone Camera. This phone\'s camera comes on when that program starts using it and goes off when it stops. ' +
        'Windows\' own Camera app does not list it: that app only shows cameras built into Windows.';
  $('mic-help').textContent = micMissing
    ? laptop + ' has nowhere to play your voice into. Windows only takes a microphone from a driver, and Connecta has none of its own. ' +
      'Install the free VB-CABLE driver on ' + laptop + ' (vb-audio.com/Cable), then switch this on again.'
    : settings.mic === 'off'
      ? 'Off. Programs on ' + laptop + ' use its own microphone.'
      : micStream
        ? 'On now: a program on ' + laptop + ' is listening.'
        : 'Ready, and off. In the program on ' + laptop + ', choose the microphone called ' + (micCable || 'CABLE Output') +
          '. This phone\'s microphone comes on while that program is listening.';
  $('sound-help').textContent = settings.sound === 'on'
    ? laptop + '\'s own speakers are muted while its sound plays here. They come back on when you switch this off or disconnect.'
    : 'Switch it on to hear ' + laptop + ' here. Its own speakers are muted for as long.';
  $('screen-help').textContent = settings.screen === 'off'
    ? laptop + ' shows black, with its backlight turned down, and stays black when you leave this app or lose the connection. ' +
      'It comes back when you switch it on here, or when Esc is pressed three times on its own keyboard.'
    : 'Switch it off and ' + laptop + ' shows black to anyone near it, while you still see it here. It stays black until you switch it on again, ' +
      'here or with Esc three times on its keyboard. Windows\' own pop-ups, such as the Start menu, can still show faintly.';
}

// ------------------------------------------------------- a video is playing

// The laptop says when a video is playing on its screen. Then an even
// picture matters more than a quick one, so a little of the stream is kept
// in hand, sound and picture alike, instead of showing each frame on arrival.
let toldAboutSound = false;
function onPlaying(message) {
  watch.hold = !!message.on;
  if (session) session.hold(message.on ? Number(message.hold) || 100 : 0);
  player.hold(message.on ? Number(message.hold) || 100 : 0);
  if (message.on && settings.sound !== 'on' && !toldAboutSound) {
    toldAboutSound = true;
    note('A video is playing. To hear it here, set Sound to "Plays on this phone" in the settings.', 6000);
  }
}

// A laptop with a second monitor attached offers the choice between them.
function showScreens(count, current) {
  const group = document.querySelector('[data-setting="monitor"]');
  $('screens').hidden = count < 2;
  settings.monitor = current;
  if (group.children.length !== count) {
    group.replaceChildren(...Array.from({ length: count }, (_, n) => {
      const option = document.createElement('button');
      option.type = 'button';
      option.setAttribute('role', 'radio');
      option.dataset.value = String(n);
      option.textContent = n === 0 ? 'Main' : count === 2 ? 'Second' : String(n + 1);
      return option;
    }));
  }
  showChoices();
}

function sendSound() {
  send(JSON.stringify({ t: 'sound', on: settings.sound === 'on' }));
  play();
}

// A browser only lets a page make sound after the person has touched it.
// If it refuses, play silently now and try again on the next touch.
function play() {
  const screen = $('screen');
  screen.muted = settings.sound !== 'on';
  screen.play().catch(() => {
    screen.muted = true;
    screen.play().catch(() => {});
    // On the way down, so that a touch the game controller keeps to itself counts too.
    if (settings.sound === 'on') window.addEventListener('pointerdown', play, { once: true, capture: true });
  });
}

setInterval(() => {
  if (session && session.state === 'connected' && !document.hidden) session.send('p' + performance.now());
}, 2000);

// --------------------------------------------------------------- gestures

function ring(x, y, alt) {
  if (calm) return;
  const mark = document.createElement('i');
  mark.className = alt ? 'ring alt' : 'ring';
  mark.style.left = x + 'px';
  mark.style.top = y + 'px';
  $('rings').append(mark);
  mark.animate(
    [{ opacity: 0.9, transform: 'scale(0.4)' }, { opacity: 0, transform: 'scale(1)' }],
    { duration: 380, easing: 'ease-out' },
  );
  setTimeout(() => mark.remove(), 420);
  if (alt) try { navigator.vibrate && navigator.vibrate(8); } catch (_) {}
}

const asPad = pointer.asTrackpad(ring);
const asTouch = pointer.asTouch(ring);

// The trackpad under the screen.
new Gestures($('pad'), {
  ...asPad,
  drag: (...args) => { $('pad').classList.add('used'); asPad.drag(...args); },
  tap: (...args) => { $('pad').classList.add('used'); asPad.tap(...args); },
});

// The picture of the screen. Upright, a touch acts where it lands. On its
// side there is no trackpad, so the picture can be one.
const onScreen = () => (sideways.matches && settings.mode === 'pad' ? asPad : asTouch);
const forward = (name) => (...args) => {
  wake();
  return onScreen()[name](...args);
};
const onPicture = new Gestures($('viewport'), Object.fromEntries(
  ['drag', 'tap', 'hold', 'grab', 'release', 'slide', 'pinch'].map((name) => [name, forward(name)]),
));

// ------------------------------------------------------ from a computer

// Opened in a browser on another computer, the page passes on that
// computer's mouse and keyboard as they are (desk.js). The app is always a
// phone's; a phone with a mouse plugged in gets the mouse and keeps the rest.
const sheetOpen = () => [...document.querySelectorAll('.sheet')].some((sheet) => !sheet.hidden);
const desk = new Desk({
  surface: $('viewport'), view, pointer, send,
  live: () => !!session && session.state === 'connected' && $('veil').hidden && !sheetOpen(),
  onchange: () => showDesk(),
  start: !appVersion && matchMedia('(hover: hover) and (pointer: fine)').matches,
});
onPicture.leave = (e) => desk.takes(e);
const deskWas = { on: false, locked: false, full: false };

/** Puts the page in step with the mouse and keyboard of a computer. */
function showDesk() {
  if (desk.on) document.body.dataset.desk = desk.computer ? 'computer' : 'mouse';
  $('full-tool').hidden = !desk.computer;
  $('mouse-tool').hidden = !desk.on;
  $('full-tool').setAttribute('aria-pressed', String(desk.full));
  $('mouse-tool').setAttribute('aria-pressed', String(desk.locked));
  if (desk.locked !== deskWas.locked) {
    if (desk.locked) {
      chip('gamemouse', "The mouse is the laptop's now, whole, as a game that turns with it wants. Ctrl+Alt+Shift+Z gives it back"
        + (desk.keysLocked ? '.' : ', and so does Esc.'), [], 7000);
    } else {
      unchip('gamemouse');
      if (deskWas.locked) note('The mouse is yours again.', 1800);
    }
  }
  if (desk.full && !deskWas.full && desk.computer) {
    note(desk.keysLocked
      ? 'Every key goes to the laptop now: Alt+Tab, the Windows key, Ctrl+W. Hold Esc to leave.'
      : 'Full screen. This browser keeps Alt+Tab and the Windows key for this computer: Chrome and Edge pass them on, on a page from an https address.', 5200);
  }
  Object.assign(deskWas, { on: desk.on, locked: desk.locked, full: desk.full });
  tellDesk();
}
showDesk();

/** Once, on a computer: what its mouse and keys do here, and what full screen adds. */
function tellDesk() {
  if (!desk.computer || store.get('desk-told', '') || !session || session.state !== 'connected' || !$('veil').hidden) return;
  store.set('desk-told', '1');
  chip('desk', "This computer's mouse and keyboard work the laptop. In full screen Alt+Tab and the Windows key go to it too"
    + (desk.canLockKeys ? '.' : ', in Chrome or Edge.') + ' Ctrl+Alt+Shift+X is full screen, Ctrl+Alt+Shift+Z gives a game the mouse.',
  [['Full screen', () => desk.setFull(true)]], 14000);
}

for (const surface of [$('pad'), $('viewport')]) {
  // Keep a touch from taking focus, which would close the phone keyboard.
  surface.addEventListener('touchstart', (e) => { if (!e.target.closest('button')) e.preventDefault(); }, { passive: false });
  surface.addEventListener('mousedown', (e) => { if (!e.target.closest('button')) e.preventDefault(); });
}

function setMode(mode) {
  settings.mode = mode;
  document.body.dataset.mode = mode;
  store.set('mode', mode);
}
setMode(settings.mode === 'touch' ? 'touch' : 'pad');

// The floating tools fade when left alone.
let idleTimer = 0;
function wake() {
  $('float').classList.remove('idle');
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => $('float').classList.add('idle'), 3500);
}
$('float').addEventListener('pointerdown', wake);
wake();

// With the phone on its side the tools fold to one small button (style.css).
// Opened, they fold again a moment after one of them is used, or after a few
// seconds without one.
const TOOLS_OPEN_MS = 6000;
let foldTimer = 0;
function setTools(open) {
  $('float').classList.toggle('open', open);
  $('float-more').setAttribute('aria-expanded', String(open));
  clearTimeout(foldTimer);
  if (open) foldTimer = setTimeout(() => setTools(false), TOOLS_OPEN_MS);
  wake();
}
$('float').addEventListener('pointerup', (e) => {
  const tool = e.target.closest('.tool');
  if (!tool || tool.id === 'float-more' || !$('float').classList.contains('open')) return;
  clearTimeout(foldTimer);
  foldTimer = setTimeout(() => setTools(false), 150);
});

// ------------------------------------------------------------------- keys

const fkeys = $('fkeys');
for (let n = 1; n <= 12; n++) {
  const key = document.createElement('button');
  key.type = 'button';
  key.className = 'key';
  key.dataset.key = 'f' + n;
  key.dataset.moves = '';
  key.textContent = 'F' + n;
  fkeys.append(key);
}

const text = $('text');

// The app's own helpers. A browser has none.
const shell = window.ConnectaShell || null;

// Which player shows the picture (player.js): the browser's own, or a
// quicker one that this page feeds and answers for.
const player = new Player({ screen: $('screen'), shell, inApp: !!appVersion, gauge, wants: () => settings.drawn });
$('drawn-setting').hidden = !player.shell;
// An app from 0.11.1 on sharpens a small picture if asked to, where it draws the picture itself.
const canSharpen = !!(player.shell && shell.pictureSharp);
function tellSharp() {
  $('sharp-setting').hidden = !canSharpen || settings.drawn !== 'app';
  if (canSharpen) try { shell.pictureSharp(settings.sharp === 'on' ? 1 : 0); } catch (_) {}
}
tellSharp();
player.even(settings.even !== 'off');
gauge.dress = (video) => player.dress(video);
view.onchange = () => player.place(view);
let playerAsked = 0;
// This phone's decoder made nothing of a frame built on an older one: none are asked for until the page is loaded again.
let keptFailed = false;
function sayPlayer() {
  // Only a player of the page's own goes on from an older frame; the browser's waits for what is missing.
  $('kept-setting').hidden = !player.own;
  // "kept": this player goes on from a frame built on an older one it has (tap.js `keeps`). A laptop older than 0.11.3 passes it over.
  if (player.mode !== 'browser') send(JSON.stringify({ t: 'player', own: player.own, kind: player.mode, kept: player.own && settings.kept !== 'off' && !keptFailed }));
  // A laptop from before 0.10 knows nothing of such a player. It goes on
  // heeding the browser's own, which asks for a whole picture five times a
  // second with nothing to show for them, and it numbers no frames
  // (`counted`). It says nothing back, and the browser's player takes over.
  clearTimeout(playerAsked);
  if (!player.own) return;
  const mine = session;
  playerAsked = setTimeout(() => {
    if (session === mine && player.own && !player.bits) player.drop('the laptop is older than this player');
  }, 6000);
}
// It lost its place: only a whole picture puts it back. `behind`: for
// having more frames to decode than it got through.
player.onneed = (behind) => send(behind ? '{"t":"key","behind":true}' : '{"t":"key"}');
// Frames wait for the app's decoder, or no longer: the laptop makes half as
// many pictures meanwhile (`Easing` in `src/rtc/session.rs`). A laptop
// older than 0.10.4 passes it over.
player.onease = (ms, waiting, burst) => send(ms > 0 ? `{"t":"ease","ms":${ms | 0},"q":${waiting | 0}${burst ? ',"burst":true' : ''}}` : '{"t":"ease"}');
// Which frames the player has, for a laptop that builds a frame on an older
// one when part of a frame is lost (`src/rtc/kept.rs`); and that this
// phone's decoder makes nothing of such frames.
player.onhas = (first, last) => send(`{"t":"has","a":${first},"b":${last}}`);
player.onkept = (why) => {
  keptFailed = true;
  send(JSON.stringify({ t: 'kept', on: false, why }));
};
player.onpicture = () => pictureIsBack();
// The app's player gave up: when, of late (ms on this page's clock), and
// since when it is left alone, and with what words.
const appFails = [];
const appOut = { at: 0, why: '' };
// How many times in ten minutes it gets another session to try in.
const APP_TRIES = 2;
const APP_FAILS_MS = 600000;
/** A new session: an app's player given up long enough ago gets another try. */
function appAgain() {
  if (!appOut.at || performance.now() - appOut.at < APP_FAILS_MS) return;
  if (player.gaveUp === appOut.why) player.gaveUp = '';
  appOut.at = 0;
}
player.onsay = (what) => trouble(what);
// It cannot play this.
player.onfail = (kind, why) => {
  if (kind === 'app' && session) {
    // The app's player is the quick one, the only one that shows 200 a
    // second, and up to 0.10.1 one failure put it away until the app was
    // started again. Nor does the web view's own player take a stream
    // over in the middle on every phone: on one it showed nothing for
    // eight seconds, until this page gave the session up (from outside,
    // 2026-12-08). So: a new session at once, and the app's player again
    // in it, a few times.
    const now = performance.now();
    while (appFails.length && now - appFails[0] > APP_FAILS_MS) appFails.shift();
    appFails.push(now);
    const more = appFails.length <= APP_TRIES;
    if (more) player.gaveUp = '';
    else Object.assign(appOut, { at: now, why: player.gaveUp });
    again('this phone\'s own player (app) gave up: ' + why + (more ? '; it is tried again in a new session' : '; the browser\'s plays in a new session'), 'Starting the picture again');
    return;
  }
  // The browser's own player takes over where it stands.
  trouble('this phone\'s own player (' + kind + ') gave up: ' + why + '; the browser\'s plays from here');
  sayPlayer();
  if (session && player.media) {
    $('screen').srcObject = player.stream(player.media);
    play();
  }
  send('{"t":"key"}');
};
// The app was slower than the page to hand its player over.
player.onport = () => {
  if (!session || !player.late()) return;
  sayPlayer();
  player.place(view);
  send('{"t":"key"}');
};
const keyboard = { up: false, seen: false, openedAt: 0, timer: 0 };

/** Shows the text box and brings up the phone keyboard for it. */
function openKeyboard() {
  keyboard.openedAt = performance.now();
  // The box is only laid out while typing, and only a laid-out box takes focus.
  document.body.dataset.typing = '';
  text.focus({ preventScroll: true });
  // In the app, ask Android as well. The page asking is not always enough.
  if (shell) try { shell.showKeyboard(); } catch (_) {}
  // Do not stay in a typing layout with nothing to type into.
  setTimeout(() => { if (document.activeElement !== text) delete document.body.dataset.typing; }, 500);
}

function closeKeyboard() {
  text.blur();
}

/** The keyboard came up or went away, as far as that can be told. */
function keyboardIs(up) {
  const was = keyboard.up;
  keyboard.up = up;
  keyboard.seen = keyboard.seen || up;
  // Android leaves the text box selected when the keyboard is put away with
  // the back gesture. Typing is over all the same.
  if (was && !up && document.activeElement === text && performance.now() - keyboard.openedAt > 700) closeKeyboard();
}

// The app says outright when the keyboard comes and goes.
window.connectaKeyboard = (up) => {
  clearTimeout(keyboard.timer);
  // Changing from one keyboard to another hides the first before the next
  // shows. Wait a moment before believing it has gone.
  keyboard.timer = setTimeout(() => keyboardIs(!!up), up ? 0 : 250);
};

/** The laptop says the last tap or key landed in a place that takes text. */
function wantKeyboard() {
  if (settings.autokey !== 'on' || document.hidden || playing() || desk.computer) return;
  if ([...document.querySelectorAll('.sheet')].some((sheet) => !sheet.hidden)) return;
  if (document.activeElement !== text) openKeyboard();
  else if (keyboard.seen && !keyboard.up) {
    text.blur();
    openKeyboard();
  }
}

const actions = {
  tab: () => keys.tab(),
  back: () => keys.backspace(),
  enter: () => keys.enter(),
  keyboard: () => {
    if (document.activeElement !== text) return openKeyboard();
    // The box is selected but the keyboard was put away: bring it back.
    if (keyboard.seen && !keyboard.up) {
      text.blur();
      return openKeyboard();
    }
    closeKeyboard();
  },
  hide: () => closeKeyboard(),
  more: () => openSheet('more'),
  menu: () => openSheet('menu'),
  share: () => openSheet('share'),
  fit: () => view.toggleFit(),
  mode: () => {
    setMode(settings.mode === 'pad' ? 'touch' : 'pad');
    note(settings.mode === 'pad'
      ? 'Trackpad: slide anywhere to move the pointer, tap to click.'
      : 'Touch: tap the spot you want to click. Slide to move the picture.', 2600);
  },
  // A game's menu that wants the pointer: the game rests while it is taken.
  pointer: () => setPointerMode(!game.pointer),
  // The tools fold to one button; this opens them, and folds them again.
  tools: () => setTools(!$('float').classList.contains('open')),
  // On a computer (desk.js): the whole screen and every key, and the mouse for a game.
  full: () => desk.setFull(!desk.full),
  gamemouse: () => desk.setLock(!desk.locked),
};
bindKeys($('stage'), keys, actions);

keys.onmods = () => {
  for (const button of document.querySelectorAll('.key.mod')) {
    const state = keys.mods.get(button.dataset.mod);
    button.setAttribute('aria-pressed', String(!!state));
    button.toggleAttribute('data-lock', state === 'lock');
  }
};

text.addEventListener('focus', () => { document.body.dataset.typing = ''; });
text.addEventListener('blur', () => { delete document.body.dataset.typing; });

// ----------------------------------------------------------------- sheets

function openSheet(id) {
  const sheet = $(id);
  sheet.hidden = false;
  if (id === 'menu') {
    offerApp();
    showFacts();
  }
  if (id === 'share') showShare();
  if (id === 'gamepad') showGameMenu();
}

for (const sheet of document.querySelectorAll('.sheet')) {
  // A touch outside the panel closes it.
  sheet.addEventListener('click', (e) => { if (e.target === sheet) sheet.hidden = true; });
  for (const key of sheet.querySelectorAll('.key[data-key]')) {
    // These sit in a list that scrolls, so they act on a finished tap.
    key.addEventListener('mousedown', (e) => e.preventDefault());
    key.addEventListener('click', () => {
      keys.press(key.dataset.key, 'moves' in key.dataset);
      try { navigator.vibrate && navigator.vibrate(8); } catch (_) {}
    });
  }
}

const HELP = {
  soft: () => 'Your text stays in one piece on ' + (hostName || 'the laptop') + ', and nothing is sent by accident. The Enter key above the keyboard presses Enter.',
  enter: () => 'Every new line presses Enter on ' + (hostName || 'the laptop') + '. In a chat that sends the message.',
};

// The steps the slider for the most data stops at, in megabits a second.
const MBPS = [0.5, 1, 1.5, 2, 3, 4, 5, 6, 8, 10, 12, 15, 20, 25, 30, 40, 50, 60, 80, 100, 150];
/** The step nearest to an amount. */
function mbpsStep(mbps) {
  let best = 0;
  for (let i = 1; i < MBPS.length; i++) if (Math.abs(MBPS[i] - mbps) < Math.abs(MBPS[best] - mbps)) best = i;
  return best;
}
function showMbps() {
  const at = mbpsStep(settings.mbps);
  $('mbps-range').max = String(MBPS.length - 1);
  $('mbps-range').value = String(at);
  $('mbps-now').textContent = MBPS[at] + ' Mbit/s';
}
/** `tell`: the laptop is told now, not only shown here (a slider on its way is not told at every step). */
function setMbps(step, tell) {
  settings.mbps = MBPS[Math.max(0, Math.min(MBPS.length - 1, step))];
  store.set('mbps', String(settings.mbps));
  showMbps();
  if (tell) sendPicture();
}
$('mbps-range').addEventListener('input', (e) => setMbps(Number(e.target.value), false));
$('mbps-range').addEventListener('change', (e) => setMbps(Number(e.target.value), true));
$('mbps-less').addEventListener('click', () => setMbps(mbpsStep(settings.mbps) - 1, true));
$('mbps-more').addEventListener('click', () => setMbps(mbpsStep(settings.mbps) + 1, true));

// The sizes to choose from go by the laptop's screen: its own size ("Full",
// whatever that is, 4K too), and the usual ones under it.
let screenSize = [0, 0];
function showSizes(width, height) {
  if (screenSize[0] === width && screenSize[1] === height) return;
  screenSize = [width, height];
  const group = document.querySelector('[data-setting="height"]');
  const lines = [2160, 1440, 1080, 720, 540].filter((n) => n < height);
  group.replaceChildren(...[0, ...lines].map((n) => {
    const option = document.createElement('button');
    option.type = 'button';
    option.setAttribute('role', 'radio');
    option.dataset.value = String(n);
    option.textContent = n ? n + 'p' : lines.length > 3 ? 'Full' : 'Full, ' + height + 'p';
    return option;
  }));
  showChoices();
}

function showChoices() {
  for (const group of document.querySelectorAll('.choice[data-setting]')) {
    const current = String(settings[group.dataset.setting]);
    let found = false;
    for (const option of group.children) {
      const is = option.dataset.value === current;
      found = found || is;
      option.setAttribute('aria-checked', String(is));
    }
    // A size chosen on a larger screen than this laptop has is all of this one.
    if (!found && group.dataset.setting === 'height' && group.firstElementChild) group.firstElementChild.setAttribute('aria-checked', 'true');
  }
  showMbps();
  $('newline-help').textContent = HELP[settings.newline === 'enter' ? 'enter' : 'soft']();
  showHelp();
  $('picture-help').textContent = 'Connecta finds out what the connection carries and stays within it, and never goes over the most data you set here. While the screen holds still, the picture sharpens until it matches the laptop. On a slow connection a smaller size or fewer pictures a second leaves more data for each picture, so it looks cleaner while it moves.'
    + (settings.fps > 120 ? ' At 240 the laptop sends every picture its screen draws, as many as 240 a second, and this phone shows the newest one each time its own screen redraws. That takes more data: give it 40 Mbit/s or more.' : '');
}

for (const group of document.querySelectorAll('.choice[data-setting]')) {
  group.addEventListener('click', (e) => {
    const option = e.target.closest('button[data-value]');
    if (!option) return;
    const name = group.dataset.setting;
    const words = ['newline', 'sound', 'camera', 'mic', 'screen', 'autokey', 'clip', 'codec', 'drawn', 'sharp', 'even', 'kept', 'games'].includes(name);
    settings[name] = words ? option.dataset.value : Number(option.dataset.value);
    if (name !== 'screen') store.set(name, String(settings[name]));
    if (name === 'newline') keys.soft = settings.newline !== 'enter';
    else if (name === 'sound') sendSound();
    else if (name === 'autokey') sendTyping();
    else if (name === 'clip') share.setSync(clipsShared());
    else if (name === 'camera') offerCamera();
    else if (name === 'mic') {
      micMissing = false;
      offerMic();
    } else if (name === 'screen') send(JSON.stringify({ t: 'screen', on: settings.screen === 'on' }));
    else if (name === 'codec') {
      // Which formats a connection may use is settled as it is made:
      // make it again.
      if (session && session.state === 'connected' && session.hevc !== (hevcOffered && settings.codec === 'h265')) {
        $('menu').hidden = true;
        again('', 'Connecting again for the new picture format.');
      }
    } else if (name === 'sharp') tellSharp();
    else if (name === 'even') player.even(settings.even !== 'off');
    else if (name === 'kept') {
      keptFailed = false;
      sayPlayer();
    }
    else if (name === 'drawn') {
      // Who draws the picture is settled as a connection is made: make it
      // again. Asked for anew, the app's player gets another try.
      player.gaveUp = '';
      tellSharp();
      if (session && session.state === 'connected' && (player.mode === 'app') !== (settings.drawn === 'app')) {
        $('menu').hidden = true;
        again('', 'Connecting again to draw the picture the other way.');
      }
    } else sendPicture();
    showChoices();
  });
}
showChoices();

// What the connection is doing, while the menu is open.
let before = null;
async function showFacts() {
  const facts = $('facts');
  const rows = [['Laptop', hostName || 'not connected']];
  if (session && session.pc) {
    const report = await session.pc.getStats();
    let video = null, pair = null;
    report.forEach((s) => {
      if (s.type === 'inbound-rtp' && s.kind === 'video') video = s;
      if (s.type === 'candidate-pair' && s.nominated && s.state === 'succeeded') pair = s;
    });
    if (video) {
      video = player.dress(video);
      const now = { t: video.timestamp, bytes: video.bytesReceived, frames: video.framesDecoded, shown: player.count ? player.count.shown : 0 };
      if (before && now.t > before.t) {
        const seconds = (now.t - before.t) / 1000;
        rows.push(['Picture', (video.frameWidth || $('screen').videoWidth) + ' × ' + (video.frameHeight || $('screen').videoHeight) + ', ' +
          Math.round((now.frames - before.frames) / seconds) + ' a second']);
        if (player.mode === 'app' && now.shown >= before.shown) {
          rows.push(['On the glass', Math.round((now.shown - before.shown) / seconds) + ' a second, by this phone\'s own decoder']);
        }
        rows.push(['Data', (((now.bytes - before.bytes) * 8) / seconds / 1e6).toFixed(1) + ' Mbit/s']);
      }
      before = now;
      rows.push(['Lost packets', String(video.packetsLost || 0)]);
      if (info.aim) rows.push(['Laptop sends up to', (info.aim / 1000).toFixed(1) + ' Mbit/s' + (info.twice ? ', every packet twice' : '')]);
      if (info.pace) rows.push(['Pictures a second', 'at most ' + info.pace + ', as many as this phone keeps up with at this size']);
      if (gauge.lately.at) rows.push(['Held up on the way', gauge.lately.late + ' ms, ' + gauge.lately.most + ' ms at worst']);
    }
    if (pair) {
      const remote = report.get(pair.remoteCandidateId);
      const local = report.get(pair.localCandidateId);
      const relayed = [remote, local].some((c) => c && c.candidateType === 'relay');
      const direct = [remote, local].every((c) => c && (c.candidateType === 'host' || c.candidateType === 'prflx'));
      rows.push(['Route', relayed ? 'through a relay' : direct ? 'same network, direct' : 'across the internet, direct']);
      if (pair.currentRoundTripTime != null) rows.push(['Round trip', Math.round(pair.currentRoundTripTime * 1000) + ' ms']);
    }
    if (info.encoder) rows.push(['Encoder', info.encoder]);
  }
  facts.replaceChildren(...rows.flatMap(([name, value]) => {
    const dt = document.createElement('dt');
    const dd = document.createElement('dd');
    dt.textContent = name;
    dd.textContent = value;
    return [dt, dd];
  }));
}
setInterval(() => { if (!$('menu').hidden) showFacts(); }, 1000);

$('leave').addEventListener('click', () => {
  $('menu').hidden = true;
  closeAll();
  setStatus('off');
  veil('Disconnected from ' + (hostName || 'the laptop') + '.', { spin: false, action: ['Connect', () => { attempt = 0; connect(); }] });
});

$('forget').addEventListener('click', () => {
  $('menu').hidden = true;
  unpair('');
});

// -------------------------------------------------------------- game mode

// From 0.9.0 the laptop says when a game is in front (src/game), and this
// phone becomes its controller: the controls drawn over the picture
// (controller.js) and any controller paired to the phone, sent as one
// (pad.js). A laptop from before says nothing of games, and none of this
// shows: the controller button only appears once the laptop has spoken of
// games in the session.

const PAD_PREFS = { size: 1, opacity: 0.4, swap: false, look: 1, lookas: 'stick', buzz: true };
let padPrefs = { ...PAD_PREFS };
try { padPrefs = { ...PAD_PREFS, ...JSON.parse(store.get('padprefs', '{}')) }; } catch (_) {}

const BACK_AGAIN_MS = 2500;
// A phone touched this recently is in someone's hands: a game that comes up
// starts on it by itself. Others are only told.
const PLAYER_MS = 60000;
// How long a game is played before "Not reacting?" is asked, once.
const REACT_MS = 20000;

const game = {
  aware: false,       // the laptop has said something of games in this session
  notice: null,       // what it last said of the game in front, while there is one
  active: false,      // this phone plays the game: its controls go to the laptop
  hidden: false,      // the person put the drawn controls away
  forPad: false,      // put away because a controller paired to the phone is in use
  cursor: false,      // whether the laptop's own pointer shows
  pointer: false,     // the person took the pointer for the game's menus: the game rests (from 0.9.1)
  title: '',          // the window in front, as the laptop names it
  touched: -1e9,      // when this screen was last touched
  state: null,        // the laptop's virtual controller, as it last said
  wanted: false,      // the person just said yes to playing what is in front
  fromPad: false,     // and said it with a controller's button
  declined: null,     // the window a controller's button was not to play
  asked: new Set(),   // games this phone has asked about
  told: new Set(),    // games whose word has been shown
  nagged: new Set(),  // games already asked "Not reacting?"
  typing: null,       // whether the laptop was last told to open the keyboard by itself
  sideways: false,    // the app was asked to stay on its side
  guarded: '[]',      // where the app was last told to keep its edge gestures out
  back: false,        // a history entry stands guard against Back (in a browser)
  popping: false,
  rearm: 0,
  backAt: -1e9,
  firstInput: 0,
  fullAsked: false,
  full: false,        // the page went full screen for the game
  locked: false,      // the page was locked on its side for the game (in a browser)
  vouched: null,      // the game this phone told the laptop is one, by playing it
  passed: new Set(),  // games whose chip was closed here: they wait for the controller button
  resume: null,       // the game this phone played when its session dropped
  between: false,     // a session dropped: the next one's greeting says whether the game goes on
  played: false,      // whether this phone was playing when last put in step (showGame)
  front: null,        // what is in front when no game is: part of Windows, and the game to put back (from 0.9.2)
  barred: null,       // the laptop's last word on a window run as administrator in front
  refusedAt: -1e9,    // when "could not take that key" was last said of such a window
  adminSaid: new Set(), // the games run as administrator this page has said so of
};

// What the laptop calls a kind of game, as words.
const KINDS = {
  shooter: 'a shooter', 'third-person': 'a third-person game', platformer: 'a platformer',
  racing: 'a racing game', cursor: 'a game played with the pointer', action: 'an action game',
};

/** Whether this phone is playing a game now: its controls go to the laptop. */
function playing() {
  return !!(game.active && game.notice && (game.notice.mode === 'pad' || game.notice.mode === 'keys'));
}

const pad = new Pad({
  send: (line, loose) => !!(session && session.send(line, loose)),
  shell,
  inApp: !!appVersion,
});

// A controller paired to the phone, while the pointer is taken for a game's menus.
const padPointer = new PadPointer({ pointer, view, key: (name) => keys.press(name, true) });
pad.onstate = (state) => padPointer.feed(state);
// Its own button (PlayStation, Xbox) takes the pointer and gives it back.
pad.onguide = () => { if (playing()) setPointerMode(!game.pointer); };

/** A press, felt: the app's own tick where it has one. */
function tick() {
  if (!padPrefs.buzz) return;
  if (shell && typeof shell.tick === 'function') {
    try { shell.tick(); } catch (_) {}
    return;
  }
  try { if (navigator.vibrate) navigator.vibrate(8); } catch (_) {}
}

const controller = new Controller({
  root: $('controller'),
  pad,
  tick,
  // A tap on no control clicks there only while the laptop's own pointer
  // shows, in a menu say. While it is hidden the game steers by the mouse.
  tap: (x, y) => { if (game.cursor) asTouch.tap(1, x, y); },
  touched: () => { if ($('float').classList.contains('open')) setTools(false); },
});
controller.setPrefs(padPrefs);
controller.onlayout = guardGestures;

document.addEventListener('pointerdown', () => { game.touched = performance.now(); }, true);

// A controller paired to the phone was used.
pad.onused = () => {
  if (!game.aware || !session) return;
  const notice = game.notice;
  if (!notice) return game.front && game.front.back ? offerBack() : game.front && game.front.windows ? undefined : askToPlay(true);
  if (notice.mode === 'off') return;
  if (!game.active) {
    // Only a guess that this is a game: its chip asks first.
    if (notice.sure) startPlaying(true);
  } else if (!game.forPad && !game.hidden) {
    // Played with the controller in hand: the drawn one makes way, until
    // the controller button brings it back.
    game.forPad = true;
    showGame();
  }
};
pad.onpads = () => {
  // The controller in hand went away (switched off, say): the drawn one comes back.
  if (!pad.hasPads && game.forPad) {
    game.forPad = false;
    showGame();
  }
  if (!$('gamepad').hidden) showGameMenu();
};
pad.onactive = () => {
  if (game.firstInput || !game.notice) return;
  game.firstInput = performance.now();
  const id = game.notice.id;
  setTimeout(() => notReacting(id), REACT_MS);
};

/** The laptop's word on the game in front. */
function onGame(message) {
  game.aware = true;
  // The first word after the line came back: a game this phone was not
  // playing then does not start by itself now.
  const back = game.between;
  game.between = false;
  if (!message.on) return endGame();
  const was = game.notice;
  const fresh = !was || was.id !== message.id;
  // A game starts by itself only as it comes up, or as the laptop becomes
  // sure of it: not on every later word of it.
  const turned = fresh || (!was.sure && !!message.sure);
  const resume = game.resume === message.id;
  game.resume = null;
  game.notice = message;
  if (fresh) {
    game.hidden = false;
    // The pointer was taken for the last game's menus, not this one's.
    game.pointer = false;
    game.firstInput = 0;
    for (const id of ['ask', 'player', 'noticed', 'driver', 'admin', 'cheat', 'react', 'unplugged', 'pointer', 'nopointer']) unchip(id);
    // Only a guess that this is a game: the person is asked first.
    if (!message.sure && !game.wanted) game.active = false;
  }
  const name = message.name || game.title || 'The game in front';
  const plays = message.mode === 'pad' || message.mode === 'keys';
  if (!game.active && plays) {
    const recent = performance.now() - game.touched < PLAYER_MS;
    if (desk.computer && !pad.hasPads && !game.wanted) {
      // A computer's keys and mouse reach the game as they are. The drawn
      // controller is a phone's: it stays behind its button.
      if (fresh && !game.asked.has(message.id)) {
        game.asked.add(message.id);
        chip('player', name + ' is in front on the laptop. Your keys and mouse reach it as they are. If it turns with the mouse, give it yours.',
          [['Game mouse', () => desk.setLock(true)]], 12000);
      }
    } else if (game.wanted) {
      startPlaying(game.fromPad);
    } else if (!message.sure) {
      if (!game.asked.has(message.id)) {
        game.asked.add(message.id);
        chip('ask', 'Play ' + name + ' with the controller?', [
          // Playing it tells the laptop it is a game (startPlaying).
          ['Yes', () => startPlaying(false)],
          ['No', () => send(JSON.stringify({ t: 'isgame', on: false }))],
        ]);
      }
    } else if (game.passed.has(message.id)) {
      // Its chip was closed here: it waits for the controller button.
    } else if (turned && (back ? resume : recent || pad.hasPads || resume)) {
      startPlaying(!recent && pad.hasPads);
    } else if (!game.asked.has(message.id)) {
      game.asked.add(message.id);
      chip('player', name + ' is in front on the laptop. Play it from this phone?', [['Play', () => startPlaying(false)]]);
    }
  }
  game.wanted = false;
  if (playing()) tellAboutGame(message);
  showGame();
  if (!$('gamepad').hidden) showGameMenu();
}

/** This phone plays the game in front. `forPad`: with a controller paired to it, not the drawn one. */
function startPlaying(forPad = false) {
  game.active = true;
  game.hidden = false;
  game.forPad = forPad && pad.hasPads;
  if (game.notice) game.passed.delete(game.notice.id);
  for (const id of ['ask', 'player', 'use']) unchip(id);
  vouch();
  if (playing()) tellAboutGame(game.notice);
  showGame();
}

/**
 * This phone plays a game the laptop only guessed at: the laptop is told it
 * is one, as the chip's Yes tells it, for it takes the controls of a game
 * only once it is sure of it. Once for each game.
 */
function vouch() {
  const notice = game.notice;
  if (!notice || notice.sure || game.vouched === notice.id) return;
  // Only once it has gone: a word lost with the line is said again next time.
  if (send(JSON.stringify({ t: 'isgame', on: true }))) game.vouched = notice.id;
}

// The chips of the game in front, which go with it.
const GAME_CHIPS = ['ask', 'player', 'noticed', 'driver', 'admin', 'cheat', 'react', 'busy', 'unplugged', 'pointer', 'nopointer'];

/** What is known of the game in front goes, and the controls with it. */
function dropGame() {
  game.notice = null;
  game.active = false;
  game.hidden = false;
  game.forPad = false;
  game.pointer = false;
  game.vouched = null;
  game.firstInput = 0;
  for (const id of GAME_CHIPS) unchip(id);
}

/** Game mode is over: the controls go away, and nothing is left held. */
function endGame() {
  dropGame();
  game.fullAsked = false;
  game.vouched = null;
  game.resume = null;
  game.between = false;
  game.passed.clear();
  for (const id of ['upright', 'full']) unchip(id);
  chipsShut.clear();
  if (game.full && document.fullscreenElement && document.exitFullscreen) document.exitFullscreen().catch(() => {});
  if (game.full || game.locked) try { screen.orientation.unlock(); } catch (_) {}
  game.full = game.locked = false;
  showGame();
  if (!$('gamepad').hidden) showGameMenu();
}

/**
 * A new session, or none: the laptop says again in its greeting where things
 * stand, and ends game mode there if the game has gone. Until then the page
 * stays as it was set up to play: full screen, on its side, with the chips
 * that were closed kept closed. Leaving or unpairing ends game mode here.
 */
function gameReset() {
  game.aware = false;
  // Keys and buttons a computer held went with the session: the laptop let them go.
  desk.letGo();
  game.state = null;
  game.front = null;
  game.cursor = false;
  game.wanted = false;
  // The keyboard's setting goes in the greeting (see connect).
  game.typing = null;
  unchip('use');
  if (leaving) return endGame();
  if (playing()) game.resume = game.notice.id;
  // Between two sessions of a game, not before the first one.
  if (game.notice) game.between = true;
  // Asked to fill the screen and not yet answered: asked again.
  if (chipsOn.has('full')) game.fullAsked = false;
  dropGame();
  showGame();
  if (!$('gamepad').hidden) showGameMenu();
}

/**
 * The laptop's answer to a phone that called a part of Windows a game (the
 * desktop, the taskbar, the Start menu): it is none, and the game last
 * played is put back in front, if it still runs (from 0.9.2).
 */
function onNotGame(message) {
  game.wanted = false;
  unchip('use');
  const what = message.name || 'That';
  note(what + ' is part of Windows, not a game.' + (message.back ? ' ' + message.back + ' is back in front.' : ''), 5000);
}

/** The game last played still runs, behind what is in front now: put it back? */
function offerBack() {
  const back = game.front && game.front.back;
  if (!back || chipsOn.has('use') || chipsShut.has('use')) return;
  chip('use', 'Put ' + back + ' back in front?', [['Yes', () => putBack()]], 10000);
}

function putBack() {
  const back = game.front && game.front.back;
  if (!back || !send(JSON.stringify({ t: 'gamefront' }))) return;
  game.wanted = true;
  note('Putting ' + back + ' back in front.', 3000);
}

/** Asks whether the window in front is a game to play with the controller. */
function askToPlay(fromPad) {
  const title = game.title;
  // A controller's every press would ask again: once is enough, and a no or a close holds.
  if (fromPad && (game.declined === title || chipsOn.has('use') || chipsShut.has('use'))) return;
  chip('use', 'Use the controller for ' + (title || 'the window in front') + '?', [
    ['Yes', () => {
      game.wanted = true;
      game.fromPad = fromPad;
      send(JSON.stringify({ t: 'isgame', on: true }));
    }],
    ['No', () => { game.declined = title; }],
  ]);
}

/** What there is to know about a game, once for each, as it starts. */
function tellAboutGame(m) {
  if (game.told.has(m.id)) return;
  game.told.add(m.id);
  const name = m.name || game.title || 'This game';
  const credit = m.facts === 'PCGamingWiki' ? ' Facts from PCGamingWiki.' : '';
  if (m.mode === 'pad') chip('noticed', name + ' plays with the controller.' + credit, [], 6000);
  else chip('noticed', name + ' plays with keys, set up for ' + (KINDS[m.kind] || 'a game') + '. Hold the controller button to change them.' + credit, [], 9000);
  if (m.driver === false && (m.mode === 'pad' || m.pad === 'full' || m.pad === 'partial')) {
    chip('driver', 'Controller mode needs a driver on the laptop. At the laptop, open the tray menu and choose Get the controller driver.', [], 15000);
  }
  // Windows drops keys and clicks sent into a game run as administrator. A plugged-in controller is a device, and still works.
  // Said once of a game, not with every new session or every time the game
  // comes back in front (Windows' own notices take the front from it for a
  // moment), and not to someone who plays it with the controller.
  if (m.barred && m.mode !== 'pad' && !game.adminSaid.has(m.id || name)) {
    game.adminSaid.add(m.id || name);
    const could = m.mode === 'keys' && m.pad !== 'none' && m.driver !== false;
    chip('admin', name + ' runs as administrator, so keys and clicks from the phone do not reach it.' + (could ? ' Controller mode does.' : '') +
      ' "Let phones work windows that run as administrator" in Connecta\'s menu on the laptop lets them through.',
      could ? [['Controller', () => setGameMode('pad')]] : [], 15000);
  }
  if (m.anticheat) {
    let seen = [];
    try { seen = JSON.parse(store.get('cheatTold', '[]')); } catch (_) {}
    if (!seen.includes(m.id)) {
      store.set('cheatTold', JSON.stringify([...seen, m.id].slice(-50)));
      chip('cheat', name + ' has ' + m.anticheat + ', which may not take input from the phone.', [], 10000);
    }
  }
}

/** Some while into a game whose controller support is not sure: the other way may work better. */
function notReacting(id) {
  const m = game.notice;
  if (!playing() || !m || m.id !== id || game.nagged.has(id)) return;
  game.nagged.add(id);
  if (m.mode === 'pad' && m.pad !== 'full') {
    chip('react', 'Not reacting? Switch to keys.', [['Switch', () => setGameMode('keys')]], 12000);
  } else if (m.mode === 'keys' && (m.pad === 'full' || m.pad === 'partial') && m.driver !== false) {
    chip('react', 'Not reacting? Switch to the controller.', [['Switch', () => setGameMode('pad')]], 12000);
  }
}

// Why the laptop's virtual controller is not plugged in, as the laptop says
// it: a word for what was chosen, or the error it met. "keys" is the game's
// mode and needs no words; "off" is the person's Unplug.
const WHY_CHOSEN = new Map([['keys', ''], ['off', 'Unplugged.'], ['pointer', '']]);

/** The words for why the controller is not plugged in, if any are needed. */
function whyWords(why) {
  if (!why) return '';
  if (WHY_CHOSEN.has(why)) return WHY_CHOSEN.get(why);
  // A driver that is missing has a sentence of its own (aboutGame).
  if (why === 'driver' && game.notice && game.notice.driver === false) return '';
  return 'The laptop could not plug in the controller.';
}

/** The laptop's virtual controller: plugged in or not, or the keys taken by another phone. */
function onPadState(message) {
  game.aware = true;
  if (message.keys === 'busy') {
    chip('busy', 'Another phone is pressing the keys for this game. Only one at a time can.', [], 8000);
  } else {
    game.state = message;
    if (message.plugged) unchip('unplugged');
    else if (message.why && !WHY_CHOSEN.has(message.why) && playing() && game.notice.mode === 'pad') {
      chip('unplugged', 'The laptop could not plug in the controller.', [], 10000);
    }
  }
  showGame();
  if (!$('gamepad').hidden) showGameMenu();
}

/** How this device's controls look and behave, as the laptop keeps them for it. */
function onPadPrefs(message) {
  game.aware = true;
  const next = { ...padPrefs };
  for (const name of Object.keys(PAD_PREFS)) {
    if (typeof message[name] === typeof PAD_PREFS[name]) next[name] = message[name];
  }
  padPrefs = next;
  store.set('padprefs', JSON.stringify(padPrefs));
  controller.setPrefs(padPrefs);
  showGame();
  if (!$('gamepad').hidden) showGameMenu();
}

/** Puts everything in step with where the game stands. */
function showGame() {
  const on = playing();
  // Play starting with the phone keyboard up (a game started by typing its
  // name, say): the keyboard goes, or the controller would not show.
  if (on && !game.played && document.activeElement === text) closeKeyboard();
  // The tools fold as play starts or stops: the bar moves.
  if (on !== game.played && $('float').classList.contains('open')) setTools(false);
  game.played = on;
  if (!on) game.pointer = false;
  const pointing = on && game.pointer;
  const overlay = on && !game.hidden && !game.forPad && !pointing;
  if (on) document.body.dataset.game = game.notice.mode;
  else delete document.body.dataset.game;
  if (overlay) document.body.dataset.overlay = '';
  else delete document.body.dataset.overlay;
  for (const tool of [$('game-tool'), $('game-head')]) {
    tool.hidden = !game.aware;
    tool.setAttribute('aria-pressed', String(overlay));
  }
  for (const tool of [$('pointer-tool'), $('pointer-head')]) {
    tool.hidden = !on;
    tool.setAttribute('aria-pressed', String(pointing));
  }
  if (!pointing) unchip('pointer');
  $('game-entry').hidden = !game.aware;
  if (!on) for (const bar of document.querySelectorAll('.chip.open, .pass.open, .barred.open')) bar.classList.remove('open');
  // The bars at the bottom of the picture come up, out of the thumbs' way.
  const lower = document.querySelector('.lower');
  if (on && lower.parentElement !== $('upper')) $('upper').append(lower);
  else if (!on && lower.parentElement === $('upper')) $('viewport').insertBefore(lower, $('selfie'));
  if (game.notice) {
    const { mode, keys, labels, kind } = game.notice;
    controller.label({ mode, keys, labels, kind });
  }
  if (overlay !== controller.shown) {
    controller.setShown(overlay);
    if (!overlay && on) pad.settle();
  }
  // While the pointer is taken the game hears that everything is let go,
  // and then nothing until it is given back.
  pad.setOn(on && !!session && !pointing);
  padPointer.setOn(pointing && !!session, pad.state);
  pointer.redraw();
  if (session && game.typing !== null && game.typing !== (settings.autokey === 'on' && !on && !desk.computer)) sendTyping();
  stayOnSide();
  guardBack(on);
  guardGestures();
  showGameChips(on);
  showBarred();
}

/** The chips that hang on how the phone is held and where the page runs. */
function showGameChips(on) {
  if (on && !sideways.matches && !chipsShut.has('upright')) {
    chip('upright', 'Turn the phone on its side to play.', canTurn() ? [['Play sideways', playSideways]] : []);
  } else {
    unchip('upright');
  }
  // A browser fills the screen, and stays on its side, only when a tap asks.
  if (on && canFill() && !document.fullscreenElement && !game.fullAsked) {
    game.fullAsked = true;
    chip('full', 'Fill the screen while you play.', [['Play', fillScreen]]);
  } else if (!on || document.fullscreenElement) {
    unchip('full');
  }
  // The laptop's own page, over plain http, cannot reach a controller
  // paired to the phone. Said once.
  if (on && !appVersion && !pad.browser && store.get('padHttp', '') !== 'told') {
    store.set('padHttp', 'told');
    note('For a controller paired to this phone, use the Connecta app or the https page.', 6000);
  }
}

/** Whether this page can fill the screen: in a browser that lets it. */
function canFill() {
  return !appVersion && !!document.fullscreenEnabled && !!document.documentElement.requestFullscreen;
}

/** Whether the page can turn the phone on its side itself, from a tap. */
function canTurn() {
  if (shell) return typeof shell.landscape === 'function';
  return canFill() || !!(screen.orientation && typeof screen.orientation.lock === 'function');
}

/**
 * The phone held upright turns on its side from a tap. The app has Android
 * turn it, which it does even with auto-rotate off. A browser turns a page
 * only while it fills the screen, and fills it only from a tap.
 */
function playSideways() {
  if (shell) {
    if (typeof shell.landscape !== 'function') return;
    game.sideways = true;
    try { shell.landscape(true); } catch (_) {}
    return;
  }
  if (!document.fullscreenElement && canFill()) return fillScreen();
  try {
    Promise.resolve(screen.orientation.lock('landscape')).then(() => { game.locked = true; }).catch(() => {});
  } catch (_) {}
}

function fillScreen() {
  const page = document.documentElement;
  try {
    Promise.resolve(page.requestFullscreen({ navigationUI: 'hide' }))
      .then(() => {
        game.full = true;
        return screen.orientation && screen.orientation.lock ? screen.orientation.lock('landscape') : null;
      })
      .catch(() => {});
  } catch (_) {}
}
document.addEventListener('fullscreenchange', () => { if (document.fullscreenElement) unchip('full'); });

/** In the app: once the phone has been turned on its side to play, it stays so until the game is over. */
function stayOnSide() {
  if (!shell || typeof shell.landscape !== 'function') return;
  const on = playing();
  if (on && sideways.matches && !game.sideways) {
    game.sideways = true;
    try { shell.landscape(true); } catch (_) {}
  } else if (!on && game.sideways && !game.between) {
    // Let go once play is over, but not while a session is down: the next
    // one's greeting says whether the game goes on.
    game.sideways = false;
    try { shell.landscape(false); } catch (_) {}
  }
}

/** In the app: Android's edge swipes stay out of where the stick sits down. */
function guardGestures() {
  if (!shell || typeof shell.gestureGuard !== 'function') return;
  const rects = JSON.stringify(controller.guardRects());
  if (rects === game.guarded) return;
  game.guarded = rects;
  try { shell.gestureGuard(rects); } catch (_) {}
}

/** In a browser: an entry in the history stands between Back and leaving the page. */
function guardBack(on) {
  if (appVersion) return;
  if (on && !game.back) {
    game.back = true;
    try { history.pushState({ connectaGame: true }, ''); } catch (_) {}
  } else if (!on && game.back) {
    game.back = false;
    clearTimeout(game.rearm);
    if (history.state && history.state.connectaGame) {
      game.popping = true;
      history.back();
    }
  }
}
addEventListener('popstate', () => {
  if (game.popping) {
    game.popping = false;
    return;
  }
  if (!game.back) return;
  game.back = false;
  if (!playing()) return;
  // This Back used the guard up: the next one leaves. Unless it does not come.
  note('Back again to leave.', BACK_AGAIN_MS);
  clearTimeout(game.rearm);
  game.rearm = setTimeout(() => { if (playing()) guardBack(true); }, BACK_AGAIN_MS);
});

// Whatever was held is let go when the page is put aside or turned: the
// laptop hears of it on the line that is sure to arrive.
function letGo() {
  controller.drop();
  pad.dropPads();
  pad.settle();
}
addEventListener('blur', letGo);
addEventListener('pagehide', letGo);
document.addEventListener('visibilitychange', () => { if (document.hidden) letGo(); });
sideways.addEventListener('change', () => {
  controller.drop();
  pad.settle();
  showGame();
});

// ------------------------------------------------- the controller button

function gameTap() {
  wake();
  const notice = game.notice;
  if (!notice) {
    // The game last played, gone behind something else: back in front.
    if (game.front && game.front.back) return putBack();
    if (game.front && game.front.windows) {
      return chip('use', 'That is part of Windows, not a game. Open the game on the laptop, then tap the controller button.', [], 6000);
    }
    return askToPlay(false);
  }
  if (notice.mode === 'off') return openSheet('gamepad');
  if (!playing()) return startPlaying(false);
  // The pointer taken: back to the game, with the controls showing.
  if (game.pointer) {
    game.hidden = game.forPad = false;
    return setPointerMode(false);
  }
  // Shown: put away. Put away (by hand, or for a controller in hand): shown.
  if (game.hidden || game.forPad) game.hidden = game.forPad = false;
  else game.hidden = true;
  showGame();
}

/** A tap on the button does one thing, a finger held on it another. */
function holdable(button, tap, hold) {
  let timer = 0;
  let held = false;
  button.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    held = false;
    button.classList.add('down');
    clearTimeout(timer);
    timer = setTimeout(() => {
      held = true;
      button.classList.remove('down');
      try { if (navigator.vibrate) navigator.vibrate(12); } catch (_) {}
      hold();
    }, 500);
  });
  button.addEventListener('pointerup', () => {
    clearTimeout(timer);
    if (!held && button.classList.contains('down')) tap();
    button.classList.remove('down');
  });
  for (const end of ['pointercancel', 'pointerleave']) {
    button.addEventListener(end, () => {
      clearTimeout(timer);
      button.classList.remove('down');
    });
  }
  // Keep the tap from taking focus, which would close the phone keyboard.
  button.addEventListener('touchstart', (e) => e.preventDefault(), { passive: false });
  button.addEventListener('mousedown', (e) => e.preventDefault());
  button.addEventListener('contextmenu', (e) => e.preventDefault());
  button.addEventListener('click', (e) => { if (e.detail === 0) tap(); });
}
for (const tool of [$('game-tool'), $('game-head')]) holdable(tool, gameTap, () => openSheet('gamepad'));

// ------------------------------------------------ the pointer, in a game

/**
 * A menu in a game that wants the pointer while the game hides the laptop's
 * own (one the game draws itself, say). The pointer button, or a paired
 * controller's PlayStation or Xbox button, gives the touches and that
 * controller to the laptop's pointer (padpointer.js). The game hears that
 * everything was let go, then nothing until the same again gives them back.
 */
function setPointerMode(on) {
  on = !!on && playing();
  if (on === game.pointer) return;
  // Windows drops the pointer's clicks in a game run as administrator, as it
  // drops keys. Its menus answer the controller.
  if (on && game.notice.barred) {
    chip('nopointer', (game.notice.name || 'This game') + " runs as administrator, so Windows drops the pointer's clicks. Its menus answer the controller.", [], 8000);
    return;
  }
  game.pointer = on;
  // A game played with the controller may heed nothing else while one is
  // plugged in (INSIDE does): the laptop unplugs it while the phone points,
  // and plugs it in again after (from 0.9.2).
  if (game.notice.mode === 'pad') send(JSON.stringify(on ? { t: 'pad', on: false, for: 'pointer' } : { t: 'pad', on: true }));
  if (on) {
    chip('pointer', 'Touches move the laptop\'s pointer now, for the game\'s menus.' +
      (pad.hasPads ? ' So does the left stick. A clicks and B is Esc.' : ''),
    [['Back to the game', () => setPointerMode(false)]], pad.hasPads ? 10000 : 7000);
  }
  showGame();
}
$('game-entry-open').addEventListener('click', () => {
  $('menu').hidden = true;
  openSheet('gamepad');
});

// ---------------------------------------------------------------- chips

// Short word on the game at the top of the picture, each with what can be
// done about it. One of each kind at a time.
const chipsOn = new Map();
// Those the person closed, not to come back by themselves in this game.
const chipsShut = new Set();
const SHUT = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>';

// The mark a chip shows when it is folded to a button, while a game is
// played (style.css): what it asks, what went wrong, or word on the game.
const CHIP_MARKS = {
  ask: '?', player: '?', use: '?', react: '?', full: '?',
  admin: '!', driver: '!', unplugged: '!', busy: '!', cheat: '!', nopointer: '!',
};

function chip(id, words, actions = [], ms = 0) {
  let el = chipsOn.get(id);
  if (!el) {
    el = document.createElement('div');
    el.className = 'chip fresh';
    el.dataset.chip = id;
    el.dataset.mark = CHIP_MARKS[id] || 'i';
    setTimeout(() => el.classList.remove('fresh'), 1600);
    $('chips').append(el);
    chipsOn.set(id, el);
  }
  const p = document.createElement('p');
  p.textContent = words;
  const buttons = actions.map(([label, act]) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.addEventListener('click', () => {
      unchip(id);
      if (act) act();
    });
    return button;
  });
  const shut = document.createElement('button');
  shut.type = 'button';
  shut.className = 'x';
  shut.setAttribute('aria-label', 'Dismiss');
  shut.innerHTML = SHUT;
  shut.addEventListener('click', () => {
    chipsShut.add(id);
    // Not to be played from here, until the controller button says it is.
    if ((id === 'player' || id === 'ask') && game.notice) game.passed.add(game.notice.id);
    unchip(id);
  });
  el.replaceChildren(p, ...buttons, shut);
  clearTimeout(el.timer);
  if (ms) el.timer = setTimeout(() => unchip(id), ms);
}

function unchip(id) {
  const el = chipsOn.get(id);
  if (!el) return;
  clearTimeout(el.timer);
  el.remove();
  chipsOn.delete(id);
}
// A touch on a chip is the chip's, not a touch on the picture under it.
$('chips').addEventListener('pointerdown', (e) => e.stopPropagation());

// While a game is played with the phone on its side, the bars over the
// picture are folded to small round buttons (style.css). A tap opens one,
// the others fold, and it folds again by itself a few seconds on; a touch
// on it while open gives it those seconds again.
const BAR_OPEN_MS = 6000;
function unfold(bar) {
  clearTimeout(bar.foldTimer);
  bar.foldTimer = setTimeout(() => bar.classList.remove('open'), BAR_OPEN_MS);
  if (bar.classList.contains('open')) return false;
  for (const other of document.querySelectorAll('.chip.open, .pass.open, .barred.open')) if (other !== bar) other.classList.remove('open');
  bar.classList.add('open');
  return true;
}
$('upper').addEventListener('pointerdown', (e) => {
  if (!('game' in document.body.dataset) || !sideways.matches) return;
  const bar = e.target.closest('.chip, .pass, .barred');
  if (!bar) return;
  e.stopPropagation();
  // The tap that opens it is only that: not a tap on what it opens to.
  if (unfold(bar)) e.preventDefault();
}, true);

// ------------------------------------------------- the controller's settings

// The keys a control can be given in keys mode: those the laptop knows.
const KEY_NAMES = [
  ['', 'Nothing'], ['space', 'Space'], ['e', 'E'], ['shift', 'Shift'], ['ctrl', 'Ctrl'], ['alt', 'Alt'], ['tab', 'Tab'], ['esc', 'Esc'], ['enter', 'Enter'],
  ['backspace', 'Backspace'], ['up', 'Arrow up'], ['down', 'Arrow down'], ['left', 'Arrow left'], ['right', 'Arrow right'],
  ['mouse1', 'Left click'], ['mouse2', 'Right click'], ['mouse3', 'Middle click'], ['mouse4', 'Mouse button 4'], ['mouse5', 'Mouse button 5'],
  ['wheelup', 'Wheel up'], ['wheeldown', 'Wheel down'],
  ...'abcdfghijklmnopqrstuvwxyz'.split('').map((k) => [k, k.toUpperCase()]),
  ...'1234567890'.split('').map((k) => [k, k]),
  ...Array.from({ length: 12 }, (_, n) => ['f' + (n + 1), 'F' + (n + 1)]),
];
const STICK_NAMES = {
  ls: [['wasd', 'W A S D'], ['arrows', 'Arrow keys'], ['ad', 'A and D, to steer'], ['none', 'Nothing']],
  rs: [['mouse', 'The mouse'], ['none', 'Nothing']],
};
const KEY_CONTROLS = [
  ['a', 'A'], ['b', 'B'], ['x', 'X'], ['y', 'Y'], ['lb', 'LB'], ['rb', 'RB'], ['lt', 'LT'], ['rt', 'RT'], ['l3', 'L3'], ['r3', 'R3'],
  ['back', 'Back'], ['start', 'Start'], ['up', 'Up'], ['down', 'Down'], ['left', 'Left'], ['right', 'Right'], ['ls', 'Stick'], ['rs', 'Look area'],
];
const keyRows = new Map();

function showGameMenu() {
  const notice = game.notice;
  $('game-name').textContent = notice ? notice.name || game.title || 'The game in front' : 'Game controller';
  $('game-about').textContent = aboutGame(notice);
  $('game-play').hidden = !notice;
  $('game-not').hidden = !notice;
  // While a game is played with the controller, choosing Keys or Off is how
  // to unplug it: Unplug there would leave the controls with nothing to drive.
  $('pad-unplug').hidden = !(game.state && game.state.plugged) || (playing() && notice.mode === 'pad');
  // With no driver on the laptop, controller mode would leave the controls dead.
  const noDriver = !!notice && notice.driver === false && notice.mode !== 'pad';
  $('gamepad').querySelector('[data-gamemode] [data-value="pad"]').hidden = noDriver;
  $('game-keys').hidden = !(notice && notice.mode === 'keys');
  $('pad-lookas').hidden = !!(notice && notice.mode === 'keys');
  for (const group of $('gamepad').querySelectorAll('.choice')) {
    const name = group.dataset.padpref;
    const current = name ? String(padPrefs[name]) : notice ? notice.mode : '';
    for (const option of group.children) option.setAttribute('aria-checked', String(option.dataset.value === current));
  }
  if (notice && notice.mode === 'keys') showKeyList(notice);
  showLook();
  const names = pad.padNames;
  $('pad-help').textContent = names.length
    ? names.join(', ') + (names.length === 1 ? ' plays' : ' play') + ' as well. Its buttons put the drawn controls away, and the controller button brings them back. ' +
      'Its PlayStation or Xbox button takes the laptop\'s pointer for a game\'s menus, as the pointer button does, and gives it back.'
    : pad.browser || appVersion
      ? 'A controller paired to this phone works as well.' + (appVersion ? '' : ' Press one of its buttons for this page to see it.')
      : 'For a controller paired to this phone, use the Connecta app or the https page.';
}

function aboutGame(notice) {
  if (!notice) {
    return 'No game is in front on the laptop. When one is, this phone becomes its controller. ' +
      'To use it for the window in front anyway, tap the controller button.';
  }
  const support = {
    full: 'The game takes a controller.', partial: 'The game takes a controller for some of it.',
    none: 'The game is not known to take a controller.', unknown: 'Whether the game takes a controller is not known.',
  }[notice.pad] || '';
  const credit = notice.facts ? ' Facts from ' + notice.facts + '.' : '';
  const how = notice.mode === 'pad' ? ' The laptop sees an Xbox controller.'
    : notice.mode === 'keys' ? ' The controls press keys and move the mouse on the laptop, set up for ' + (KINDS[notice.kind] || 'a game') + '.'
      : ' The controls are off for this game, and touches act on the picture as usual.';
  const state = game.state;
  const why = state && !state.plugged ? whyWords(state.why) : '';
  const plugged = state && state.plugged ? ' Plugged in as player ' + (state.player || 1) + '.' : why ? ' ' + why : '';
  const driver = notice.driver === false
    ? ' Controller mode needs a driver on the laptop. At the laptop, open the tray menu and choose Get the controller driver.' : '';
  return (support + credit + how + plugged + driver).trim();
}

function showKeyList(notice) {
  const keys = notice.keys || {};
  const labels = notice.labels || {};
  for (const [control, name] of KEY_CONTROLS) {
    let row = keyRows.get(control);
    if (!row) {
      row = document.createElement('label');
      row.className = 'keyline';
      row.innerHTML = '<span><b></b> <small></small></span><select></select>';
      row.querySelector('b').textContent = name;
      const select = row.querySelector('select');
      for (const [value, words] of STICK_NAMES[control] || KEY_NAMES) select.add(new Option(words, value));
      select.addEventListener('change', () => setGameKey(control, select.value));
      $('keylist').append(row);
      keyRows.set(control, row);
    }
    const select = row.querySelector('select');
    const current = String(keys[control] ?? (control === 'ls' ? 'wasd' : control === 'rs' ? 'mouse' : ''));
    if (![...select.options].some((option) => option.value === current)) select.add(new Option(keyLabel(current), current));
    // Not while it is being chosen.
    if (document.activeElement !== select) select.value = current;
    row.querySelector('small').textContent = labels[control] || '';
  }
}

function setGameMode(mode) {
  const notice = game.notice;
  if (!notice) return;
  send(JSON.stringify({ t: 'gamemode', id: notice.id, mode }));
  // As the laptop will say it is, so that it shows at once.
  notice.mode = mode;
  if (mode !== 'off') {
    game.active = true;
    game.hidden = false;
    game.passed.delete(notice.id);
    for (const id of ['ask', 'player']) unchip(id);
    vouch();
  }
  showGame();
  if (!$('gamepad').hidden) showGameMenu();
}

/**
 * Sets the key one control presses in keys mode. The whole set goes, so the
 * laptop keeps what this phone shows however it stores them.
 */
function setGameKey(control, key) {
  const notice = game.notice;
  if (!notice) return;
  notice.keys = { ...(notice.keys || {}), [control]: key };
  send(JSON.stringify({ t: 'gamekeys', id: notice.id, keys: notice.keys }));
  showGame();
}

function setPadPref(name, raw) {
  const kind = typeof PAD_PREFS[name];
  const value = kind === 'number' ? Number(raw) : kind === 'boolean' ? raw === 'true' : raw;
  padPrefs = { ...padPrefs, [name]: value };
  store.set('padprefs', JSON.stringify(padPrefs));
  controller.setPrefs(padPrefs);
  send(JSON.stringify({ t: 'padprefs', ...padPrefs }));
  showGameMenu();
}

// How fast looking around goes (from 0.9.1): a number from 0.01 to 10, as a
// game's own sensitivity setting is, in place of three steps. The slider
// runs from 0 to 1000 with 1 in the middle: 0.01 to 1 on its left half, 1
// to 10 on its right.
const LOOK_SLOWEST = 0.01, LOOK_FASTEST = 10;

/** A look speed as kept, in hundredths from 0.01 to 10. Null for what is no number. */
function lookValue(raw) {
  const n = typeof raw === 'number' ? raw : Number(String(raw ?? '').trim().replace(',', '.'));
  if (!Number.isFinite(n) || (typeof raw !== 'number' && String(raw ?? '').trim() === '')) return null;
  return Math.min(LOOK_FASTEST, Math.max(LOOK_SLOWEST, Math.round(n * 100) / 100));
}
const lookOfSlider = (s) => (s <= 500 ? LOOK_SLOWEST * (1 / LOOK_SLOWEST) ** (s / 500) : LOOK_FASTEST ** ((s - 500) / 500));
const sliderOfLook = (v) => (v <= 1 ? (500 * Math.log(v / LOOK_SLOWEST)) / Math.log(1 / LOOK_SLOWEST) : 500 + (500 * Math.log(v)) / Math.log(LOOK_FASTEST));

let lookTold = 0;
/**
 * Sets how fast looking around goes: on this phone at once, and to the
 * laptop once it has stopped changing (`now`: at once; `held`: not yet,
 * as a held button tells it when let go). `from` is the control it came
 * from, which is left as the person has it.
 */
function setLook(raw, { from = '', now = false, held = false } = {}) {
  const value = lookValue(raw);
  if (value == null) return;
  if (value !== padPrefs.look) {
    padPrefs = { ...padPrefs, look: value };
    store.set('padprefs', JSON.stringify(padPrefs));
    controller.setPrefs(padPrefs);
  }
  clearTimeout(lookTold);
  if (!held) lookTold = setTimeout(() => send(JSON.stringify({ t: 'padprefs', ...padPrefs })), now ? 0 : 400);
  showLook(from);
}

function showLook(from = '') {
  const look = lookValue(padPrefs.look) ?? 1;
  const range = $('pad-look-range');
  if (from !== 'range') range.value = String(Math.round(sliderOfLook(look)));
  range.setAttribute('aria-valuetext', look.toFixed(2));
  const box = $('pad-look');
  if (from !== 'text' && document.activeElement !== box) box.value = look.toFixed(2);
}

$('pad-look-range').addEventListener('input', (e) => setLook(lookOfSlider(Number(e.target.value)), { from: 'range' }));
$('pad-look-range').addEventListener('change', (e) => setLook(lookOfSlider(Number(e.target.value)), { from: 'range', now: true }));
$('pad-look').addEventListener('input', (e) => setLook(e.target.value, { from: 'text' }));
$('pad-look').addEventListener('change', (e) => {
  setLook(e.target.value, { now: true });
  // What was typed, written as it is kept (or as it was, for what is no number).
  e.target.value = (lookValue(padPrefs.look) ?? 1).toFixed(2);
});
$('pad-look').addEventListener('keydown', (e) => { if (e.key === 'Enter') e.target.blur(); });
$('pad-look').addEventListener('blur', () => showLook());

/** A step either way, by a hundredth; held, it goes again and faster. */
function lookStepper(button, sign) {
  let timer = 0;
  let count = 0;
  const go = (held) => {
    // A menu that closed under the finger sends no lift: stop there.
    if (held && !button.getClientRects().length) return stop();
    const step = count < 20 ? 0.01 : count < 45 ? 0.05 : 0.2;
    count++;
    setLook((lookValue(padPrefs.look) ?? 1) + sign * step, { from: 'step', held });
  };
  const stop = () => {
    if (!timer) return;
    clearTimeout(timer);
    clearInterval(timer);
    timer = 0;
    button.classList.remove('down');
    setLook(padPrefs.look, { now: true });
  };
  button.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    button.classList.add('down');
    count = 0;
    clearTimeout(timer);
    clearInterval(timer);
    timer = setTimeout(() => { timer = setInterval(() => go(true), 70); }, 400);
    go(true);
  });
  for (const end of ['pointerup', 'pointercancel', 'pointerleave']) button.addEventListener(end, stop);
  button.addEventListener('contextmenu', (e) => e.preventDefault());
  // Enter or Space on the button as well.
  button.addEventListener('click', (e) => { if (e.detail === 0) { count = 0; go(false); } });
}
lookStepper($('pad-look-less'), -1);
lookStepper($('pad-look-more'), 1);

$('gamepad').addEventListener('click', (e) => {
  const option = e.target.closest('.choice button[data-value]');
  if (!option) return;
  const group = option.parentElement;
  if ('padpref' in group.dataset) setPadPref(group.dataset.padpref, option.dataset.value);
  else if ('gamemode' in group.dataset) setGameMode(option.dataset.value);
});
$('game-not').addEventListener('click', () => {
  $('gamepad').hidden = true;
  if (!game.notice) return;
  send(JSON.stringify({ t: 'isgame', on: false }));
  endGame();
});
$('pad-unplug').addEventListener('click', () => {
  send(JSON.stringify({ t: 'pad', on: false }));
  game.state = { plugged: false };
  showGameMenu();
});

// ---------------------------------------------------------------- pairing

// What a QR code or a pasted link says: the pairing code, which laptop it
// is for when the link says (readLink), and the laptop's address when the
// link carries one.
function readPairing(text) {
  const found = readLink(text);
  if (!found) return null;
  let lan = '';
  let relay = '';
  try {
    const link = new URL(String(text).trim());
    if (link.protocol === 'http:') lan = link.host;
    // The link for any network is the page's own address on the internet,
    // not the laptop's: the laptop is found on the relay, the usual one
    // unless the link names another.
    else if (link.protocol === 'https:') relay = link.searchParams.get('relay') || DEFAULT_RELAY;
  } catch (_) {}
  return { code: found.code, print: found.print, lan, relay };
}

function pairWith(pairing) {
  pairFrom(pairing);
  if (pairing.lan) {
    places.lan = pairing.lan;
    store.set('lan', pairing.lan);
  }
  if (pairing.relay) {
    places.relay = pairing.relay;
    store.set('relay', pairing.relay);
  }
  attempt = 0;
  // What was being waited for belonged to the pairing before this one.
  if (away.lookout) away.lookout.stop();
  Object.assign(away, { tries: 0, note: '', word: null, lookout: null });
  connect();
}

$('pair-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const typed = readPairing($('pair-code').value);
  if (!typed) {
    $('pair-error').hidden = false;
    $('pair-error').textContent = 'A pairing code is 16 letters and digits. Check it against the link under the QR code.';
    return;
  }
  pairWith(typed);
});

// Where the page may use the camera (in the app, or on a secure site), it
// reads the QR code itself.
let scanning = null;
if (window.isSecureContext && 'BarcodeDetector' in window && navigator.mediaDevices) {
  $('pair-scan').hidden = false;
  $('pair-step').textContent = 'Scan the QR code in its window.';
}

function stopScan() {
  if (!scanning) return;
  for (const track of scanning.getTracks()) track.stop();
  scanning = null;
  $('scan-camera').srcObject = null;
  $('finder').hidden = true;
  $('scan-start').hidden = false;
}

$('scan-stop').addEventListener('click', stopScan);
$('scan-start').addEventListener('click', async () => {
  $('pair-error').hidden = true;
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
  } catch (_) {
    $('pair-error').hidden = false;
    $('pair-error').textContent = 'Connecta needs the camera to read the QR code. Allow it, or type the code below.';
    return;
  }
  scanning = stream;
  $('scan-camera').srcObject = stream;
  $('finder').hidden = false;
  $('scan-start').hidden = true;
  await $('scan-camera').play().catch(() => {});
  const detector = new BarcodeDetector({ formats: ['qr_code'] });
  while (scanning === stream) {
    const seen = await detector.detect($('scan-camera')).catch(() => []);
    const pairing = seen.map((one) => readPairing(one.rawValue)).find(Boolean);
    if (pairing) {
      stopScan();
      try { navigator.vibrate && navigator.vibrate(20); } catch (_) {}
      pairWith(pairing);
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 160));
  }
});

// In a phone's browser, offer the app: a file to install, and a link that
// opens it with this pairing already in it.
function offerApp() {
  // The laptop hands the app over itself, so only while it is in direct reach.
  const within = !!(link && link.apk && !link.slow);
  const offer = within && /Android/.test(navigator.userAgent) && !appVersion;
  $('app-offer').hidden = !offer;
  if (offer) {
    // With which laptop this is, so the app listens to no other (device.js).
    const print = printOf(link.laptop);
    $('app-open').href = 'intent://pair?h=' + encodeURIComponent(places.lan || location.host) + '&c=' + code + (print ? '&k=' + print : '') +
      '#Intent;scheme=connecta;package=app.connecta;end';
  }
  // Inside the app: the laptop may carry a newer one than this. It comes
  // through the connection, at home or away (from 0.9.2).
  const newer = !!link && !!appVersion && !!link.app && older(appVersion, link.app);
  $('app-update').hidden = !newer;
  if (newer) {
    $('app-update-help').textContent = 'This app is version ' + appVersion + '. ' + (hostName || 'The laptop') +
      ' has version ' + link.app + '. It comes through this connection, and Android then asks whether to install it over this one.';
    if (!toldUpdate) {
      toldUpdate = true;
      note('A newer version of this app is ready. Open the settings to update.', 6000);
    }
  }
}

// The new version of the app, asked of the laptop: it comes as a file, and
// Android's installer opens on it when it is here.
let wantApp = '';
$('app-update-get').addEventListener('click', (event) => {
  event.preventDefault();
  const version = (link && link.app) || '';
  if (share.say({ t: 'app' })) {
    wantApp = version || 'new';
    note('Getting version ' + version + ' from ' + (hostName || 'the laptop') + '. Android asks to install it once it is here.', 6000);
  } else if (link && link.apk && !link.slow) {
    // Not in a session: at home the laptop hands it to the browser.
    location.href = 'http://' + (places.lan || location.host) + '/connecta.apk';
  } else {
    note('Connect to ' + (hostName || 'the laptop') + ' first. The new version comes through the connection.', 5000);
  }
});

// ------------------------------------------------- passing things across

// Files and text go between the two inside the session (share.js). Sending
// is one tap: a file picker, or whatever this phone has copied. Taking is
// one tap too: what was copied on the laptop, a file in Explorer or a line
// of text, is on offer here the moment it is copied. In the app the two
// clipboards can simply be one, so that copying on either is enough.

const UP = '<path d="M12 19V6m0 0-5 5m5-5 5 5"/>';
const DOWN = '<path d="M12 5v13m0 0-5-5m5 5 5-5"/>';
const DONE = '<path d="M5 12.5l4.5 4.5L19 7.5"/>';
const FAILED = '<path d="M6 6l12 12M18 6 6 18"/>';

/** Whether copied text crosses by itself. Only the app can put text on the phone's clipboard unasked. */
function clipsShared() {
  return settings.clip === 'on' && !!(shell && shell.copy);
}

const share = new Share({ shell, late: () => (gauge.lately.at ? gauge.lately.late : 0) });
share.setSync(clipsShared());

// What the bar over the picture says when nothing is moving: a file that
// arrived, text that crossed, something that failed. { text, action, until }
let passSays = null;
// The offer the bar has already shown, so it is not put up twice, and the
// offer as it last stood, to tell when a new one comes.
let offerShown = '';
let offerLast = '';
// Text this phone was asked for by a tap, as against text that crossed by itself.
let askedForText = false;
// The last text that came from the laptop, and how recent the phone's own
// clipboard was when last sent: neither is sent back as if it were new.
let fromLaptop = '';
let clipSeen = Number(store.get('clipSeen', '0'));
let clipWaiting = '';

function passSay(text, action = null, ms = 7000) {
  passSays = { text, action, until: performance.now() + ms };
  showShare();
  setTimeout(showShare, ms + 50);
}

function shortName(name) {
  const last = String(name).split('/').pop();
  return last.length > 28 ? last.slice(0, 16) + '…' + last.slice(-9) : last;
}

function offerWords(offer) {
  if (offer.files) {
    const { count, bytes, names } = offer.files;
    return (count === 1 ? shortName(names[0] || 'A file') : count + ' files') + ', ' + human(bytes);
  }
  return '“' + offer.text.start.replace(/\s+/g, ' ').trim() + (offer.text.chars > offer.text.start.length ? '…' : '') + '”';
}

function takeOffer() {
  if (!share.offer) return;
  askedForText = !!share.offer.text;
  offerShown = JSON.stringify(share.offer);
  if (!share.fetch()) note('Not connected to ' + (hostName || 'the laptop') + ' right now.', 3000);
  showShare();
}

function showShare() {
  const now = performance.now();
  const laptop = hostName || 'the laptop';
  const progress = share.progress;
  const offer = share.offer;
  for (const dot of document.querySelectorAll('.share-dot')) dot.hidden = !(progress || offer);
  // Something newly copied on the laptop is newer news than whatever the bar was saying.
  const offerNow = offer ? JSON.stringify(offer) : '';
  if (offerNow && offerNow !== offerLast) passSays = null;
  offerLast = offerNow;

  // The bar over the picture: what is moving, else what just happened, else what is on offer.
  let text = '', action = null, fill = 0;
  if (progress) {
    const one = share.items.find((item) => item.state === 'moving' || item.state === 'sent' || item.state === 'waiting');
    const what = progress.count === 1 && one ? shortName(one.name) : progress.count + ' files';
    const way = progress.up && progress.down ? 'Moving ' : progress.up ? 'Sending ' : 'Receiving ';
    text = share.ready || !progress.up ? way + what + ' · ' + Math.floor(progress.share * 100) + ' %' : what + ' will go as soon as ' + laptop + ' is reached';
    fill = progress.share;
    action = ['Details', () => openSheet('share')];
  } else if (passSays && now < passSays.until) {
    ({ text, action } = passSays);
  } else if (offer && JSON.stringify(offer) !== offerShown && !(offer.text && clipsShared())) {
    text = 'Copied on ' + laptop + ': ' + offerWords(offer);
    action = [offer.files ? 'Save here' : 'Copy here', takeOffer];
  }
  $('pass').hidden = !text;
  $('pass-text').textContent = text;
  $('pass-fill').style.transform = 'scaleX(' + fill + ')';
  $('pass-action').hidden = !action;
  if (action) {
    $('pass-action').textContent = action[0];
    $('pass-action').onclick = action[1];
  }

  if ($('share').hidden) return;
  $('share-to').textContent = 'Send to ' + laptop;
  $('share-from').textContent = 'Copied on ' + laptop;
  $('share-help').textContent = 'Files land in Downloads on ' + laptop + ', in a folder called Connecta. Text goes onto its clipboard, ready to paste there.';
  $('share-clip').hidden = !(shell && shell.clip);
  $('share-files').parentElement.classList.toggle('two', !$('share-clip').hidden);
  const words = $('offer-text');
  words.classList.toggle('empty', !offer);
  if (!offer) {
    words.textContent = share.ready
      ? 'Copy a file in Explorer or some text on ' + laptop + ', and it is offered here.'
      : 'Not connected to ' + laptop + ' right now.';
  } else {
    words.textContent = offerWords(offer) + (offer.text && clipsShared() ? ' — ready to paste on this phone too' : '');
  }
  $('offer-take').hidden = !offer || !!(offer.text && clipsShared());
  $('offer-take').textContent = offer && offer.files ? 'Save here' : 'Copy here';
  $('clip-setting').hidden = !(shell && shell.copy);
  $('clip-help').textContent = settings.clip === 'on'
    ? 'Copy on one, paste on the other. Text only, and nothing a password manager marks as private on ' + laptop + '.'
    : 'Text crosses only when you send it or take it here.';
  showMoves();
}

const moveRows = new Map();
function showMoves() {
  const list = $('moves');
  const items = share.items.slice(0, 40);
  $('moves-title').hidden = !items.length;
  const live = new Set(items.map((item) => item.key));
  for (const [key, row] of moveRows) if (!live.has(key)) { row.remove(); moveRows.delete(key); }
  items.forEach((item, n) => {
    let row = moveRows.get(item.key);
    if (!row) {
      row = document.createElement('li');
      row.className = 'move';
      row.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"></svg><b dir="auto"></b><span></span><button type="button"></button><i class="sofar"></i>';
      row.querySelector('button').addEventListener('click', () => {
        if (item.state === 'done') share.show(item);
        else share.cancel(item);
      });
      moveRows.set(item.key, row);
    }
    if (list.children[n] !== row) list.insertBefore(row, list.children[n] || null);
    const moving = item.state === 'moving';
    const state = item.state === 'done' ? 'done' : item.state === 'failed' ? 'failed' : 'going';
    if (row.dataset.state !== state || row.dataset.up !== String(item.up)) {
      row.dataset.state = state;
      row.dataset.up = String(item.up);
      row.querySelector('svg').innerHTML = state === 'done' ? DONE : state === 'failed' ? FAILED : item.up ? UP : DOWN;
    }
    row.querySelector('b').textContent = item.name;
    const seconds = moving ? Math.max(0.3, (performance.now() - item.began) / 1000) : 0;
    row.querySelector('span').textContent =
      item.state === 'waiting' ? (item.up ? 'Waiting to go' : 'Coming') + (item.size ? ' · ' + human(item.size) : '')
        : moving ? human(item.done) + ' of ' + human(item.size) + ' · ' + human(item.done / seconds) + ' a second'
          : item.state === 'sent' ? 'All sent. The laptop is saving it.'
            : item.note || human(item.size);
    row.querySelector('.sofar').style.transform = 'scaleX(' + (moving || item.state === 'sent' ? (item.size ? Math.min(1, item.done / item.size) : 0) : 0) + ')';
    const button = row.querySelector('button');
    const label = item.state === 'done' ? (item.up ? 'Show there' : item.url ? 'Save' : shell && shell.openSaved ? 'Open' : '')
      : item.state === 'waiting' || moving ? 'Stop' : '';
    button.hidden = !label;
    button.textContent = label;
  });
}

share.addEventListener('change', showShare);
share.addEventListener('said', (e) => note(e.detail, 5000));
// Several files that go together get one line between them when the last is through.
const landed = { here: [], there: [] };
function sayLanded(where, item) {
  landed[where].push(item);
  if (share.progress) return;
  const items = landed[where].splice(0);
  landed[where === 'here' ? 'there' : 'here'].length = 0;
  const what = items.length === 1 ? shortName(item.name) + ' is' : items.length + ' files are';
  if (where === 'here') {
    const open = items.length > 1 ? ['Show', () => openSheet('share')]
      : item.url ? ['Save', () => share.show(item)] : shell && shell.openSaved ? ['Open', () => share.show(item)] : null;
    passSay(what + ' on this phone, in Downloads.', open);
  } else {
    passSay(what + ' on ' + (hostName || 'the laptop') + ', in Downloads.', items.length > 1 ? ['Show', () => openSheet('share')] : ['Show there', () => share.show(item)]);
  }
}
share.addEventListener('arrived', (e) => {
  const item = e.detail;
  // The app that was asked for: straight to Android's installer.
  if (wantApp && /^Connecta-[\d.]+\.apk$/i.test(item.name) && shell && shell.openSaved) {
    wantApp = '';
    passSay('Version ' + item.name.slice(9, -4) + ' is here. Android asks whether to install it.', ['Install', () => share.show(item)], 15000);
    share.show(item);
    return;
  }
  sayLanded('here', item);
});
share.addEventListener('delivered', (e) => sayLanded('there', e.detail));
share.addEventListener('failed', (e) => {
  passSay(shortName(e.detail.name) + ' did not make it. ' + e.detail.note, ['Details', () => openSheet('share')], 9000);
});
share.addEventListener('pasted', (e) => {
  const asked = askedForText;
  askedForText = false;
  if (!e.detail.ok) return note((hostName || 'The laptop') + ' could not take that text.', 4000);
  // Text that crossed by itself says nothing. Text sent by a tap says where it is.
  if (asked) passSay('On ' + (hostName || 'the laptop') + '\'s clipboard.', ['Paste there', () => { keys.press('ctrl+v', true); passSays = null; showShare(); }]);
});

// Text from the laptop: onto this phone's clipboard.
share.addEventListener('text', (e) => {
  const textFrom = e.detail;
  if (!textFrom) return;
  const asked = askedForText;
  askedForText = false;
  if (document.hidden) {
    // The phone only takes it while the app is in front.
    clipWaiting = textFrom;
    return;
  }
  keepText(textFrom, asked);
});

function keepText(textFrom, asked) {
  fromLaptop = textFrom;
  if (shell && shell.copy) {
    // Text that crossed by itself waits in the app until the person leaves
    // it, and goes onto the clipboard then. Text asked for goes there now.
    if (!asked && shell.hold) {
      try { shell.hold(textFrom); } catch (_) {}
      return;
    }
    let kept = false;
    try { kept = shell.copy(textFrom); } catch (_) {}
    if (asked) note(kept ? 'Copied. Paste it anywhere on this phone.' : 'This phone would not take the text.', 3200);
    return;
  }
  // A browser lets a page copy only on a tap. So the text is put where it can be copied by hand.
  const box = $('share-box');
  box.value = textFrom;
  growBox();
  openSheet('share');
  box.focus();
  box.select();
  note('The text from ' + (hostName || 'the laptop') + ' is in the box. Copy it from there.', 5000);
}

/** Sends what this phone has copied. `asked`: by a tap, as against by itself on coming back to the app. */
function sendCopied(asked) {
  if (!shell || !shell.clip) return;
  let got = null;
  try { got = JSON.parse(shell.clip(asked ? 0 : clipSeen) || 'null'); } catch (_) {}
  if (!got || !got.text) {
    if (asked) note('There is no text on this phone\'s clipboard.', 3000);
    return;
  }
  clipSeen = got.at || clipSeen;
  store.set('clipSeen', String(clipSeen));
  // What came from the laptop a moment ago is not news to it.
  if (!asked && got.text === fromLaptop) return;
  askedForText = asked;
  if (!share.sendText(got.text) && asked) note('Not connected to ' + (hostName || 'the laptop') + ' right now.', 3000);
}

// The app says when it comes to the front: the moment to pass on what was
// copied elsewhere on the phone meanwhile, and to take what was waiting.
window.connectaFocus = () => {
  if (clipWaiting) {
    keepText(clipWaiting, false);
    clipWaiting = '';
  }
  if (clipsShared()) sendCopied(false);
};

// Things handed to the app by another app's "Share", or picked in the app's
// own file picker: a text, or files this page can read by a number.
function takeShared() {
  if (!shell || !shell.takeShared) return;
  let got = null;
  try { got = JSON.parse(shell.takeShared() || 'null'); } catch (_) {}
  if (!got) return;
  if (got.text) {
    askedForText = true;
    share.sendText(got.text);
  }
  if (got.files && got.files.length) {
    share.send(got.files.map((file) => ({
      name: file.name, size: file.size, type: file.type,
      open: async () => {
        const answer = await fetch('/shared/' + file.n);
        if (!answer.ok || !answer.body) throw new Error('unreadable');
        return answer.body;
      },
    })));
  }
}
window.connectaShared = takeShared;
takeShared();

$('share-files').addEventListener('click', () => {
  if (shell && shell.pick) try { return shell.pick(); } catch (_) {}
  $('share-pick').click();
});
$('share-pick').addEventListener('change', (e) => {
  share.send([...e.target.files].map((file) => ({ name: file.name, size: file.size, type: file.type, open: async () => file.stream() })));
  e.target.value = '';
});
$('share-clip').addEventListener('click', () => sendCopied(true));
function growBox() {
  const box = $('share-box');
  box.style.height = 'auto';
  box.style.height = Math.min(132, Math.max(44, box.scrollHeight + 2)) + 'px';
}
$('share-box').addEventListener('input', growBox);
$('share-send').addEventListener('click', () => {
  const box = $('share-box');
  if (!box.value) return box.focus();
  askedForText = true;
  if (!share.sendText(box.value)) return note('Not connected to ' + (hostName || 'the laptop') + ' right now.', 3000);
  box.value = '';
  growBox();
  box.blur();
});
$('offer-take').addEventListener('click', takeOffer);
$('pass-text').addEventListener('click', () => openSheet('share'));
$('pass-close').addEventListener('click', () => {
  passSays = null;
  if (share.offer) offerShown = JSON.stringify(share.offer);
  // Something still moving keeps its bar: it is put away by opening the list instead.
  if (share.progress) return openSheet('share');
  showShare();
});

// The app's back button closes whatever is open here. True if something was.
// While a game is played, Back is easily pressed by a thumb on its way
// somewhere: it takes a second one, soon after, to leave.
window.connectaBack = () => {
  for (const sheet of document.querySelectorAll('.sheet')) {
    if (!sheet.hidden) { sheet.hidden = true; return true; }
  }
  if (document.activeElement === text) { text.blur(); return true; }
  if (playing()) {
    const now = performance.now();
    if (now - game.backAt < BACK_AGAIN_MS) return false;
    game.backAt = now;
    note('Back again to leave.', BACK_AGAIN_MS);
    return true;
  }
  return false;
};

// --------------------------------------------------------- coming and going

// A phone can lose the laptop without noticing (sleep, a Wi-Fi switch).
// Coming back to the page reconnects. Leaving it for a while lets go, so
// the laptop stops capturing for nobody.
document.addEventListener('visibilitychange', () => {
  clearTimeout(parkTimer);
  // While the page is off the screen it says nothing about how the picture
  // arrives, and the laptop is not to take that silence for a line in trouble.
  if (session && session.state === 'connected') send(JSON.stringify({ t: 'hidden', on: document.hidden }));
  if (document.hidden) {
    parkTimer = setTimeout(() => { if (document.hidden && !leaving) { closeAll(); leaving = false; } }, 20000);
  } else if (code && !leaving && (!session || session.state === 'closed')) {
    tryAgain();
  } else if (session && session.state === 'connected') {
    keepAwake();
  }
});
window.addEventListener('online', () => { if (code && !session && !leaving) tryAgain(); });

// The Android app says when the phone has moved to another network: from
// Wi-Fi to mobile data on the way out of the house, or back. What was open
// belongs to the network it was opened on, and can only go quiet and time
// out, which took most of half a minute to notice. So it is let go and
// begun again on the new network, at once.
//
// Unless the old network is still there. Android also moves to mobile data
// when the Wi-Fi stays connected but has lost its way to the internet, and
// a connection to a laptop on that same Wi-Fi goes on working. So the
// laptop is asked for an answer first, and a connection that gives one in
// a second is left alone.
let movedTimer = 0;
let moved = false;
function startOver() {
  far.failures = 0;
  far.note = '';
  away.tries = 0;
  away.note = '';
  if (link) { link.close(); link = null; }
  if (session) session.close();
  clearTimeout(retryTimer);
  attempt = 0;
  if (!hasPicture) veil('Reconnecting');
  connect();
}
window.connectaNetwork = (kind) => {
  clearTimeout(movedTimer);
  // Losing the Wi-Fi is told as "none" and, a moment later, "cellular".
  if (kind === 'none' || !code) return;
  const asked = performance.now();
  if (session && session.state === 'connected') send('p' + asked);
  movedTimer = setTimeout(() => {
    if (leaving || document.hidden) return;
    // Something came from the laptop since: the way still works.
    if (session && session.state === 'connected' && watch.line > asked) return;
    // A try already under way starts over when it is done (see connect).
    if (busy) { moved = true; return; }
    startOver();
  }, 1000);
};

// iOS draws its keyboard over the page instead of resizing it. Track the
// visible area so the keys always sit above the keyboard.
const visible = window.visualViewport;
if (visible) {
  let width = visible.width;
  let tallest = visible.height;     // the page with no keyboard over it
  let settle = 0;
  const fit = () => {
    document.documentElement.style.setProperty('--vh', visible.height + 'px');
    if (visible.offsetTop) window.scrollTo(0, 0);
    if (Math.abs(visible.width - width) > 1) {
      // Turned on its side: what was tall is not any more.
      width = visible.width;
      tallest = visible.height;
    }
    tallest = Math.max(tallest, visible.height);
    if (shell) return;
    // A browser does not say when the keyboard comes and goes, but the page
    // is shorter while it is up. Judge only once the size has settled: on
    // the way there it passes through sizes that mean nothing, and acting on
    // one of those would put the keyboard away as it opens.
    clearTimeout(settle);
    settle = setTimeout(() => keyboardIs(visible.height < tallest - 120), 200);
  };
  visible.addEventListener('resize', fit);
  visible.addEventListener('scroll', fit);
  fit();
}

// For looking at the page's state from the developer console and from tests.
window.connecta = {
  view, pointer, keys, settings, share, gauge, away, awayWaits: AWAY_WAITS, pad, controller, padPointer, player, desk,
  get session() { return session; }, get link() { return link; },
  get game() { return game; }, get padPrefs() { return padPrefs; },
};

// tools/test_controller.mjs plays the laptop's part with a session of its
// own, which only a page opened with ?test takes.
if (asked.has('test')) {
  window.connecta.test = {
    line: onLine,
    start(fake) {
      session = fake;
      pad.start();
      gameReset();
      show('stage');
      setStatus('connected');
      hasPicture = true;
      unveil();
      sendTyping();
    },
  };
}

/**
 * A link came for another laptop than the one this device listens to (see
 * the top). Its own person, with a new laptop or with Connecta set up
 * afresh, says yes. A link from somebody else gets a no, and changes
 * nothing.
 */
function askFirst() {
  const link = pending;
  const settle = (yes) => {
    pending = null;
    if (yes) {
      pairFrom(link);
      // What the link says of where the laptop is.
      const said = new URLSearchParams(location.search);
      if (hosted) {
        places.relay = said.get('relay') || DEFAULT_RELAY;
        store.set('relay', places.relay);
      } else {
        places.lan = said.get('lan') ?? (location.protocol === 'http:' ? location.host : places.lan);
        places.relay = said.get('relay') ?? places.relay;
      }
      hostName = '';
      store.drop('host');
    } else {
      history.replaceState(null, '', location.pathname);
    }
    if (code) connect();
    else show('pair');
  };
  const name = store.get('host', '');
  show('stage');
  setStatus('off');
  veil('This link is for another laptop' + (name ? ', not ' + name + ', which' : ' than the one') + ' this device is paired with. ' +
    'Pair with it only if it comes from your own Connecta window. A link from somebody else would show you their screen.',
  { spin: false, action: ['Keep ' + (name || 'my laptop'), () => settle(false)], other: ['Pair with this link', () => settle(true)] });
}

if (pending) askFirst();
else if (code) connect();
else show('pair');
