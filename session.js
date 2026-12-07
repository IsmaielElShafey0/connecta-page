// One session with the laptop: its screen coming in as video, and a control
// channel for keys, pointer and settings, inside one WebRTC connection.

import { digest } from './device.js';

const STUN = ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'];
/// How long a session may take to get through before it is given up.
const CONNECT_WITHIN = 25000;

/// The first laptop version that puts numbered lines back in order (see send).
const QUICK_FROM = [0, 6, 1];
/// The first that takes the last few lines together (see send).
const BUNDLES_FROM = [0, 7, 1];
/// The first that sends every whole picture with its settings in front
/// (see keyframesWhole). An older one is not asked to.
const WHOLE_FROM = [0, 7, 3];

function atLeast(version, least) {
  const parts = String(version).split('.').map(Number);
  for (let i = 0; i < least.length; i++) {
    if ((parts[i] || 0) !== least[i]) return (parts[i] || 0) > least[i];
  }
  return true;
}

function randomId() {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

// Ask for H.264: every phone decodes it in hardware, and it is what the
// laptop's graphics card encodes. And for the repair packets a laptop from
// 0.7.1 sends with it (flexfec-03, see src/rtc/fec.rs): with them this phone
// rebuilds a lost packet itself instead of waiting a round trip for it.
//
// With `hevc`, H.265 is asked for as well, and first: a sharper picture
// from the same bits, from a laptop (0.8.0 on) whose graphics card encodes
// it. H.264 stays in the offer: the laptop sends it whenever it
// cannot send the other, or sees that this phone does not show it.
function preferCodecs(transceiver, hevc) {
  if (!transceiver.setCodecPreferences || !RTCRtpReceiver.getCapabilities) return;
  const all = RTCRtpReceiver.getCapabilities('video').codecs;
  const is = (kind) => (c) => new RegExp('video/(' + kind + ')$', 'i').test(c.mimeType);
  const wanted = [...(hevc ? all.filter(is('H265')) : []), ...all.filter(is('H264')), ...all.filter(is('rtx|flexfec-03'))];
  if (wanted.some(is('H264'))) {
    try { transceiver.setCodecPreferences(wanted); } catch (_) {}
  }
}

/** Whether this phone's browser takes H.265 over WebRTC at all. */
export function takesHevc() {
  try {
    return RTCRtpReceiver.getCapabilities('video').codecs.some((c) => /video\/H265$/i.test(c.mimeType));
  } catch (_) {
    return false;
  }
}

// Says that this phone plays stereo. Without it the sound arrives as mono.
function stereo(sdp) {
  return sdp.replace(/a=fmtp:\d+ [^\r\n]*useinbandfec=1[^\r\n]*/g, (line) =>
    (line.includes('stereo=1') ? line : line + ';stereo=1'));
}

// Says that a whole picture is only whole with the picture's size and
// settings in front of it (sps-pps-idr-in-keyframe). The laptop sends those
// in a packet of their own just ahead of a whole picture. Without this, a
// browser that has the picture but not yet that packet (lost, and on its way
// again) starts on the picture all the same, with the settings of the size
// before: after a change of size it draws the new picture garbled, for as
// long as no other whole picture comes, and asks for nothing. 0.7.1 did that
// on one phone for over a minute. Asked only of a laptop from 0.7.3, which
// makes sure every whole picture has them in front: of an older one whose
// encoder left them out, the browser would never take a whole picture.
function keyframesWhole(sdp) {
  const h264 = new Set([...sdp.matchAll(/a=rtpmap:(\d+) H264\/90000/gi)].map((m) => m[1]));
  return sdp.replace(/a=fmtp:(\d+) ([^\r\n]*)/g, (line, pt) =>
    (h264.has(pt) && !line.includes('sps-pps-idr-in-keyframe') ? line + ';sps-pps-idr-in-keyframe=1' : line));
}

// A player keeps picture and sound in step when they claim to be one stream,
// and it does that by holding the picture back until the sound is ready.
// Here the picture must not wait, so each track is given a stream of its own.
function separate(sdp) {
  let n = 0;
  return sdp.replace(/^a=msid:\S+ /gm, () => `a=msid:connecta${n++} `);
}

// Resolves when the connection has found the network addresses the laptop
// needs, or after `ms`. Finding them all can take seconds, most of it spent
// waiting on a server that will not answer. What matters is the address the
// internet sees this phone under, and whether two servers see it under two
// different ports (a mobile network's way, which tells the laptop to have
// its router open a port at once). So: as soon as two such addresses are
// in, or a short while after the first.
function gathered(pc, ms) {
  return new Promise((resolve) => {
    if (pc.iceGatheringState === 'complete') return resolve();
    let seen = 0;
    const finish = () => {
      pc.removeEventListener('icegatheringstatechange', done);
      pc.removeEventListener('icecandidate', one);
      resolve();
    };
    const done = () => { if (pc.iceGatheringState === 'complete') finish(); };
    const one = (event) => {
      const words = event.candidate && event.candidate.candidate ? event.candidate.candidate.split(' ') : [];
      if (words[7] !== 'srflx' || words[4].includes(':')) return;
      if (++seen >= 2) finish();
      else setTimeout(finish, 400);
    };
    pc.addEventListener('icegatheringstatechange', done);
    pc.addEventListener('icecandidate', one);
    setTimeout(finish, ms);
  });
}

/**
 * Events: 'state' (detail: 'connecting' | 'connected' | 'lost' | 'closed'),
 * 'video' (detail: MediaStream), 'line' (detail: a control line from the
 * laptop), 'shape' (detail: pointer picture), 'shared' (detail: a line or a
 * piece of a file on the files channel), 'error' (detail: reason).
 */
export class Session extends EventTarget {
  /** `hevc` asks the laptop for H.265 where it can send it (see preferCodecs). */
  constructor(link, { hevc = false, tap = null } = {}) {
    super();
    this.link = link;
    this.hevc = hevc;
    // Called with the picture's receiver as soon as there is one: whoever
    // takes the frames before the browser's player does it there (player.js).
    this.tap = tap;
    this.id = randomId();
    this.pc = null;
    this.channel = null;
    this.state = 'new';
    this.stop = null;
    this.receivers = [];
    this.cameraSender = null;
    this.micSender = null;
    // Whether this session ever got through to the laptop, and whether the
    // laptop said its router stands in the way.
    this.reached = false;
    this.blocked = false;
    // The laptop would not take the request: nobody there has let this
    // device in (or it has been forgotten since).
    this.barred = false;
    // The request as it was sent, the answer that was taken, and how many
    // were left aside for not being the laptop's (see start).
    this.offered = '';
    this.answer = '';
    this.strangers = 0;
    // A second way to the laptop for every line, once the laptop has said
    // it is new enough to make use of it (see send).
    this.quick = null;
    this.fast = false;
    this.bundles = false;
    this.number = 0;
    this.recent = [];
  }

  emit(name, detail) {
    this.dispatchEvent(new CustomEvent(name, { detail }));
  }

  setState(state) {
    if (this.state === state) return;
    this.state = state;
    if (state !== 'connecting') clearTimeout(this.patience);
    this.emit('state', state);
  }

  async start() {
    const pc = (this.pc = new RTCPeerConnection({ iceServers: [{ urls: STUN }], bundlePolicy: 'max-bundle' }));
    this.setState('connecting');
    // A browser gives up on a connection that will not open, in its own
    // time, but not on one whose answer never came. Neither should hang.
    this.patience = setTimeout(() => { if (this.state === 'connecting') this.close('timeout'); }, CONNECT_WITHIN);

    const video = pc.addTransceiver('video', { direction: 'recvonly' });
    preferCodecs(video, this.hevc);
    // The laptop's sound. It only flows once the phone asks for it.
    const audio = pc.addTransceiver('audio', { direction: 'recvonly' });
    this.receivers = [video.receiver, audio.receiver];
    if (this.tap) try { this.tap(video.receiver); } catch (_) {}
    // Show each frame the moment it arrives instead of smoothing over a buffer.
    this.hold(0);

    const channel = (this.channel = pc.createDataChannel('ctl', { ordered: true }));
    channel.binaryType = 'arraybuffer';
    channel.onmessage = (event) => {
      if (typeof event.data !== 'string') return this.emit('shape', new Uint8Array(event.data));
      // The answer to a change this side asked for (see renegotiate).
      if (event.data.startsWith('{"sdp"') || event.data.includes('"t":"answer"')) {
        let message = null;
        try { message = JSON.parse(event.data); } catch (_) {}
        if (message && message.t === 'answer') {
          pc.setRemoteDescription({ type: 'answer', sdp: separate(message.sdp) }).catch(() => {});
          return;
        }
      }
      // The laptop says its version first.
      if (event.data[0] === 'v') {
        this.fast = atLeast(event.data.slice(1), QUICK_FROM);
        this.bundles = atLeast(event.data.slice(1), BUNDLES_FROM);
      }
      this.emit('line', event.data);
    };
    channel.onopen = () => this.emit('open');
    // Lines go a second time on this one, which never sends anything again:
    // a copy that is lost stays lost, and holds nothing up.
    this.quick = pc.createDataChannel('quick', { ordered: false, maxRetransmits: 0 });
    // Files and copied text travel beside it, on a channel of their own (share.js).
    this.files = pc.createDataChannel('files', { ordered: true });
    this.files.binaryType = 'arraybuffer';
    this.files.onmessage = (event) => this.emit('shared', event.data);

    // Picture and sound go to one player, as one stream.
    const media = new MediaStream();
    pc.ontrack = (event) => {
      media.addTrack(event.track);
      this.emit('video', media);
    };
    pc.onicecandidate = (event) => {
      if (event.candidate && event.candidate.candidate && !this.link.slow) {
        this.link.send({ t: 'cand', id: this.id, c: event.candidate.candidate });
      }
    };
    pc.onconnectionstatechange = () => {
      const state = pc.connectionState;
      if (state === 'connected') this.setState('connected');
      else if (state === 'disconnected') this.setState('lost');
      else if (state === 'failed' || state === 'closed') this.close(state === 'failed' ? 'failed' : undefined);
    };

    this.stop = this.link.listen((message) => {
      if (message.id !== this.id) return;
      if (message.t === 'answer') {
        // One request, one answer, and it has to be the laptop's own. The
        // answer says whom this device connects to, and whoever has the
        // pairing code can send one: so a laptop from 0.8.3 signs its
        // answer, under this request and what it answers, and one that is
        // not signed so is left aside. The laptop's is still to come.
        if (this.answer || !this.offered || typeof message.sdp !== 'string') return;
        if (this.link.vouched && !this.link.vouched(message, 'answer', this.id, digest(this.offered), digest(message.sdp))) {
          this.strangers++;
          return;
        }
        this.answer = message.sdp;
        pc.setRemoteDescription({ type: 'answer', sdp: separate(message.sdp) }).catch((e) => this.close(String(e)));
      } else if (message.t === 'cand') {
        pc.addIceCandidate({ candidate: message.c, sdpMLineIndex: 0 }).catch(() => {});
      } else if (message.t === 'way') {
        // The laptop knows its router keeps phones on some networks out.
        this.blocked = !!message.blocked;
      } else if (message.t === 'error') {
        this.barred = message.code === 'device';
        this.close(message.why || 'refused');
      }
    });

    const offer = await pc.createOffer();
    this.whole = atLeast(this.link.version || '', WHOLE_FROM);
    offer.sdp = this.whole ? keyframesWhole(stereo(offer.sdp)) : stereo(offer.sdp);
    // Over a relay every message costs a request, so wait for the phone's
    // addresses and send them inside the offer instead of one by one.
    const addresses = this.link.slow ? gathered(pc, 2500) : null;
    await pc.setLocalDescription(offer);
    await addresses;
    // Signed by this device, with what it asks for: the laptop does nothing
    // for a request that is not (from 0.8.2, see device.js).
    const sdp = pc.localDescription.sdp;
    const dev = this.link.signed ? this.link.signed('offer', this.id, digest(sdp)) : null;
    // What was asked, word for word: the laptop's answer is signed under it.
    this.offered = sdp;
    if (!this.link.send(dev ? { t: 'offer', id: this.id, sdp, dev } : { t: 'offer', id: this.id, sdp })) {
      this.close('unreachable');
    }
  }

  /**
   * Sends this phone's camera to the laptop, or stops. `stream` is what
   * getUserMedia gave, or null. Resolves false if the phone has no way to
   * send video the laptop understands.
   */
  async setCamera(stream) {
    const track = stream ? stream.getVideoTracks()[0] : null;
    if (this.cameraSender) {
      await this.cameraSender.replaceTrack(track);
      return true;
    }
    if (!track) return true;
    const sends = RTCRtpSender.getCapabilities('video').codecs.filter((c) => /video\/(H264|rtx)/i.test(c.mimeType));
    if (!sends.some((c) => /H264/i.test(c.mimeType))) return false;
    const transceiver = this.pc.addTransceiver(track, { direction: 'sendonly' });
    try { transceiver.setCodecPreferences(sends); } catch (_) {}
    this.cameraSender = transceiver.sender;
    // A webcam picture needs far less than the screen does.
    try {
      const parameters = this.cameraSender.getParameters();
      if (parameters.encodings && parameters.encodings[0]) {
        parameters.encodings[0].maxBitrate = 2_500_000;
        await this.cameraSender.setParameters(parameters);
      }
    } catch (_) {}
    await this.renegotiate();
    return true;
  }

  /**
   * Sends this phone's microphone to the laptop, or stops. `stream` is what
   * getUserMedia gave, or null.
   */
  async setMic(stream) {
    const track = stream ? stream.getAudioTracks()[0] : null;
    if (this.micSender) {
      await this.micSender.replaceTrack(track);
      return;
    }
    if (!track) return;
    this.micSender = this.pc.addTransceiver(track, { direction: 'sendonly' }).sender;
    await this.renegotiate();
  }

  /**
   * How long to keep picture and sound in hand before playing them, in
   * milliseconds. Zero while someone is at work on the laptop: every frame
   * shows the moment it arrives. More while a video plays, which evens out a
   * jittery network and gives a lost packet time to be sent again. Both get
   * the same, so that lips and voices agree.
   */
  hold(ms) {
    for (const receiver of this.receivers || []) {
      try { receiver.jitterBufferTarget = ms; } catch (_) {}
      try { receiver.playoutDelayHint = ms / 1000; } catch (_) {}
    }
  }

  /**
   * Tells the laptop what this side now sends and receives. Once a session
   * is up this goes over its own control channel, so it works whichever way
   * the session was set up.
   */
  async renegotiate() {
    const offer = await this.pc.createOffer();
    offer.sdp = this.whole ? keyframesWhole(stereo(offer.sdp)) : stereo(offer.sdp);
    await this.pc.setLocalDescription(offer);
    this.send(JSON.stringify({ t: 'offer', sdp: this.pc.localDescription.sdp }));
  }

  /**
   * Sends one control line. False if the channel is not open.
   *
   * A line lost on the way is sent again by the channel, but only after a
   * wait, and every line behind it waits too. On a Wi-Fi that loses packets
   * that is a tap or a key held up for a third of a second, again and
   * again. So each line is numbered and goes twice: on the control channel,
   * and a moment later, in a packet of its own, on a channel that sends
   * nothing again. The laptop acts on whichever copy comes first and keeps
   * the order by the numbers.
   *
   * Both copies are lost now and then all the same (on a line losing two
   * packets in a hundred, a move in 2500), and every line behind waits for
   * the first channel to send it again. So, to a laptop from 0.7.1, the
   * second copy carries the last few lines with it: a packet lost there
   * comes with the next. A line with none after it (a tap on its own) goes
   * there once more a little later.
   *
   * `loose` is for what need not arrive at all, such as the word on how the
   * picture is doing: once, on the second channel, and gone if lost.
   */
  send(line, loose = false) {
    if (!this.channel || this.channel.readyState !== 'open') return false;
    const quick = this.fast && this.quick && this.quick.readyState === 'open' ? this.quick : null;
    if (!quick) {
      this.channel.send(line);
    } else if (loose) {
      quick.send(line);
    } else {
      const numbered = '#' + (this.number++) + ' ' + line;
      this.channel.send(numbered);
      if (numbered.length >= 1000) return true;
      if (!this.bundles) {
        setTimeout(() => { if (quick.readyState === 'open') quick.send(numbered); }, 8);
        return true;
      }
      this.recent.push(numbered);
      while (this.recent.length > 4 || this.recent.reduce((sum, l) => sum + l.length, 0) > 1000) this.recent.shift();
      const bundle = JSON.stringify(this.recent);
      const after = this.number;
      setTimeout(() => { if (quick.readyState === 'open') quick.send(bundle); }, 8);
      setTimeout(() => { if (this.number === after && quick.readyState === 'open') quick.send(bundle); }, 40);
    }
    return true;
  }

  close(reason) {
    if (this.state === 'closed') return;
    if (this.stop) this.stop();
    const dev = this.link.signed ? this.link.signed('bye', this.id) : null;
    this.link.send(dev ? { t: 'bye', id: this.id, dev } : { t: 'bye', id: this.id });
    if (this.pc) {
      this.pc.onconnectionstatechange = null;
      try { this.pc.close(); } catch (_) {}
    }
    if (reason) this.emit('error', reason);
    this.setState('closed');
  }
}
