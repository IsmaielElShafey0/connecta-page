// Files and copied text passed between this phone and the laptop.
//
// They travel inside the session the phone already has, on a channel of
// their own beside the control channel: a line that names a file, its bytes
// in pieces, a line that ends it. Lines are JSON; a piece is four bytes of
// the file's number and then its bytes.
//
// This module knows the channel and keeps the list of what moved. It draws
// nothing: the page listens for 'change' and shows `items` and `offer`.

const PIECE = 48 * 1024;
/// How much may wait in the channel before the next piece. What waits there
/// is ahead of a "stop" for the same file, so it is kept small.
const FULL = 256 * 1024;
const ROOM = 64 * 1024;

let nextKey = 1;

/** "3.4 MB" */
export function human(bytes) {
  if (bytes < 1000) return bytes + ' bytes';
  const units = ['KB', 'MB', 'GB', 'TB'];
  let size = bytes / 1000, unit = 0;
  while (size >= 1000 && unit < units.length - 1) { size /= 1000; unit++; }
  return (size < 10 ? size.toFixed(1) : Math.round(size)) + ' ' + units[unit];
}

function base64(bytes) {
  let text = '';
  for (let at = 0; at < bytes.length; at += 0x8000) text += String.fromCharCode.apply(null, bytes.subarray(at, at + 0x8000));
  return btoa(text);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Events: 'change' (the list or the offer changed), 'text' (detail: text
 * that came from the laptop, to be put on this phone's clipboard), 'pasted'
 * (detail: { ok, chars }: text this phone sent is on the laptop's
 * clipboard), 'arrived' (detail: an item that has been saved here),
 * 'delivered' (detail: an item the laptop has saved), 'failed' (detail: an
 * item that did not make it), 'said' (detail: words for the person).
 */
export class Share extends EventTarget {
  /**
   * @param {{ shell: object|null, late: () => number }} options  the Android app's
   *   doorway if the page runs inside it, and how late the picture is running, in ms.
   */
  constructor({ shell = null, late = () => 0 } = {}) {
    super();
    this.shell = shell;
    this.late = late;
    this.session = null;
    /** The laptop has spoken on the channel, so it knows how to use it. */
    this.ready = false;
    /** What moved, newest first: { key, up, id, name, size, done, state, note, ... } */
    this.items = [];
    /** What the laptop has copied: { text: { chars, start } } or { files: { count, bytes, names } } or null. */
    this.offer = null;
    this.nextId = 1;
    this.waiting = [];      // things to send as soon as there is a laptop to send to
    this.pumping = false;
    this.sync = false;
  }

  emit(name, detail) {
    this.dispatchEvent(new CustomEvent(name, { detail }));
  }

  /** The channel of the session in hand, once that session has made it. */
  get channel() {
    return (this.session && this.session.files) || null;
  }

  changed() {
    this.emit('change');
  }

  /** A new session, or none. Whatever was on its way with the old one is lost. */
  attach(session) {
    for (const item of this.items) {
      if (item.up) {
        // What was on its way to the laptop starts over when the laptop is
        // back. So does one that was all sent and not yet confirmed: twice
        // on the laptop is better than not at all.
        if (item.state === 'moving' || item.state === 'sent') {
          item.state = 'waiting';
          item.done = 0;
          // The try under way with the old session is over: it may still
          // be waiting for room, and must not go on counting into this one.
          item.round = (item.round || 0) + 1;
        }
      } else if (item.state === 'moving' || item.state === 'waiting') {
        // What had arrived of a file from the laptop is thrown away.
        this.drop(item);
        this.fail(item, 'The connection dropped.');
      }
    }
    this.session = session;
    this.ready = false;
    this.offer = null;
    // The session passes on what arrives on its files channel, from the
    // first message: the channel itself is only made when the session starts.
    if (session) session.addEventListener('shared', (event) => { if (this.session === session) this.heard(event.detail); });
    this.changed();
  }

  say(line) {
    if (!this.channel || this.channel.readyState !== 'open') return false;
    this.channel.send(JSON.stringify(line));
    return true;
  }

  /** Whether copied text should cross by itself. Told to the laptop each time it connects. */
  setSync(on) {
    this.sync = on;
    if (this.ready) this.say({ t: 'sync', on });
  }

  // ------------------------------------------------------------ sending

  /**
   * Sends files to the laptop. Each source is { name, size, type, open }
   * where open() resolves to a ReadableStream of its bytes.
   */
  send(sources) {
    for (const source of sources) {
      this.items.unshift({
        key: nextKey++, up: true, id: this.nextId++, name: source.name || 'file', size: source.size > 0 ? source.size : 0,
        done: 0, state: 'waiting', note: '', source,
      });
    }
    this.changed();
    this.pump();
  }

  /** Puts text on the laptop's clipboard. */
  sendText(text) {
    if (!text) return false;
    if (!this.ready) {
      this.waiting.push(text);
      return true;
    }
    return this.say({ t: 'text', text });
  }

  async pump() {
    if (this.pumping) return;
    this.pumping = true;
    try {
      for (;;) {
        if (!this.ready) return;
        const item = [...this.items].reverse().find((i) => i.up && i.state === 'waiting');
        if (!item) return;
        await this.sendOne(item);
      }
    } finally {
      this.pumping = false;
    }
  }

  async sendOne(item) {
    const channel = this.channel;
    // This try's own number: a lost connection starts the file over with
    // another (attach), and this one then stops without a word.
    const round = (item.round = (item.round || 0) + 1);
    item.state = 'moving';
    item.began = performance.now();
    this.changed();
    let reader = null;
    try {
      const stream = await item.source.open();
      reader = stream.getReader();
      if (item.round !== round) throw new Error('over');
      this.say({ t: 'file', id: item.id, name: item.name, size: item.size });
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        for (let at = 0; at < value.length; at += PIECE) {
          if (item.round !== round) throw new Error('over');
          if (item.state !== 'moving') throw new Error('stopped');
          if (this.channel !== channel || channel.readyState !== 'open') throw new Error('gone');
          await this.room(channel);
          // The wait may have outlived the session, or this try.
          if (item.round !== round) throw new Error('over');
          if (this.channel !== channel || channel.readyState !== 'open') throw new Error('gone');
          const bytes = value.subarray(at, at + PIECE);
          const piece = new Uint8Array(4 + bytes.length);
          new DataView(piece.buffer).setUint32(0, item.id, true);
          piece.set(bytes, 4);
          channel.send(piece);
          item.done += bytes.length;
          if (item.done > item.size) item.size = item.done;
          this.tick();
        }
      }
      if (item.round !== round) throw new Error('over');
      item.size = item.done;
      // How much it was goes along: the laptop keeps the file only if all of it arrived.
      this.say({ t: 'end', id: item.id, size: item.done });
      item.state = 'sent';
      this.changed();
    } catch (error) {
      try { if (reader) reader.cancel(); } catch (_) {}
      // Another try has the file now: nothing of this one is said or shown.
      if (item.round !== round) return;
      if (item.state === 'stopped') {
        this.say({ t: 'stop', id: item.id });
      } else if (item.state === 'moving') {
        this.say({ t: 'stop', id: item.id });
        this.fail(item, error && error.message === 'gone' ? 'The connection dropped.' : 'This phone could not read the file.');
      }
      this.changed();
    }
  }

  /** Waits until the channel has room, and for the picture if it is running late. */
  async room(channel) {
    // The picture comes first: while its frames arrive late, each piece of
    // the file waits a moment, which holds it to about a megabyte a second.
    if (this.late() >= 40) await sleep(30);
    while (channel.readyState === 'open' && channel.bufferedAmount > FULL) {
      await new Promise((resolve) => {
        channel.bufferedAmountLowThreshold = ROOM;
        channel.onbufferedamountlow = resolve;
        setTimeout(resolve, 250);
      });
    }
  }

  /** Not on every piece: a few times a second is plenty for a bar on the screen. */
  tick() {
    const now = performance.now();
    if (now - (this.ticked || 0) < 120) return;
    this.ticked = now;
    this.changed();
  }

  // ---------------------------------------------------------- receiving

  /** Takes what the laptop has copied: its files come here, or its text. */
  fetch() {
    return this.say({ t: 'fetch' });
  }

  heard(data) {
    if (typeof data !== 'string') return this.piece(new Uint8Array(data));
    let line;
    try { line = JSON.parse(data); } catch (_) { return; }
    if (!this.ready) {
      this.ready = true;
      this.say({ t: 'sync', on: this.sync });
      for (const text of this.waiting.splice(0)) this.say({ t: 'text', text });
      this.pump();
    }
    const mine = (up) => this.items.find((item) => item.up === up && item.id === line.id && item.state !== 'done' && item.state !== 'failed');
    switch (line.t) {
      case 'copied':
        this.offer = line.chars ? { text: { chars: line.chars, start: line.start || '' } }
          : line.files ? { files: { count: line.files, bytes: line.bytes || 0, names: line.names || [] } }
            : null;
        // With the clipboards shared the text itself comes along.
        if (typeof line.text === 'string') this.emit('text', line.text);
        break;
      case 'text':
        this.emit('text', line.text || '');
        break;
      case 'pasted':
        this.emit('pasted', { ok: !!line.ok, chars: line.chars || 0 });
        break;
      case 'coming':
        // Everything the laptop is about to send, so the list shows it all at once.
        for (const file of line.files || []) {
          this.items.unshift({ key: nextKey++, up: false, id: file.id, name: file.name, size: file.size || 0, done: 0, state: 'waiting', note: '' });
        }
        break;
      case 'file': {
        let item = mine(false);
        if (!item) {
          item = { key: nextKey++, up: false, id: line.id, name: line.name, size: line.size || 0, done: 0, state: 'waiting', note: '' };
          this.items.unshift(item);
        }
        item.size = line.size || 0;
        this.open(item);
        break;
      }
      case 'end': {
        const item = mine(false);
        if (item) this.close(item);
        break;
      }
      case 'got': {
        const item = mine(true);
        if (item) {
          item.state = 'done';
          item.saved = line.name || item.name;
          item.note = "In the laptop's Downloads";
          delete item.source;
          this.emit('delivered', item);
        }
        break;
      }
      case 'failed': {
        const item = mine(true) || mine(false);
        // One the person stopped stays "stopped": the laptop only confirms it.
        if (item && item.state !== 'stopped') {
          if (!item.up) this.drop(item);
          this.fail(item, 'The laptop: ' + (line.why || 'it did not work') + '.');
        }
        break;
      }
      case 'refused':
        this.emit('said', line.why || '');
        break;
    }
    this.changed();
  }

  /** Gets ready to take a file's bytes. */
  open(item) {
    item.state = 'moving';
    item.began = performance.now();
    const shell = this.shell;
    if (shell && shell.saveOpen) {
      let handle = '';
      try { handle = shell.saveOpen(item.name, '', item.size) || ''; } catch (_) {}
      if (!handle) {
        this.say({ t: 'skip', id: item.id });
        return this.fail(item, 'This phone could not make the file.');
      }
      item.handle = handle;
    } else {
      item.pieces = [];
    }
  }

  piece(data) {
    if (data.length < 4) return;
    const id = new DataView(data.buffer, data.byteOffset, 4).getUint32(0, true);
    const item = this.items.find((i) => !i.up && i.id === id && i.state === 'moving');
    if (!item) return;
    const bytes = data.subarray(4);
    if (item.handle) {
      let kept = false;
      try { kept = this.shell.saveWrite(item.handle, base64(bytes)); } catch (_) {}
      if (!kept) {
        this.say({ t: 'skip', id: item.id });
        this.drop(item);
        this.fail(item, 'This phone has no room for it.');
        return this.changed();
      }
    } else {
      item.pieces.push(bytes);
    }
    item.done += bytes.length;
    this.tick();
  }

  /** The last byte of a file from the laptop is here. */
  close(item) {
    if (item.state !== 'moving') return;
    if (item.done !== item.size) {
      this.drop(item);
      return this.fail(item, 'Only part of it arrived.');
    }
    if (item.handle) {
      let saved = '';
      try { saved = this.shell.saveClose(item.handle, true) || ''; } catch (_) {}
      delete item.handle;
      if (!saved) return this.fail(item, 'This phone could not keep the file.');
      item.saved = saved;
      item.note = "In this phone's Downloads";
    } else {
      // In a browser the file becomes a download, the way any other does.
      const blob = new Blob(item.pieces);
      delete item.pieces;
      item.blob = blob;
      item.url = URL.createObjectURL(blob);
      item.note = 'Downloaded by the browser';
      this.download(item);
    }
    item.state = 'done';
    this.emit('arrived', item);
  }

  download(item) {
    const link = document.createElement('a');
    link.href = item.url;
    link.download = item.name.split('/').join(' - ');
    document.body.append(link);
    link.click();
    link.remove();
  }

  /** Throws away what has arrived of a file. */
  drop(item) {
    if (item.handle) {
      try { this.shell.saveClose(item.handle, false); } catch (_) {}
      delete item.handle;
    }
    delete item.pieces;
  }

  fail(item, why) {
    item.state = 'failed';
    item.note = why;
    delete item.source;
    this.emit('failed', item);
  }

  /** The person gave up on one. */
  cancel(item) {
    if (item.state === 'waiting' || item.state === 'moving') {
      if (!item.up) {
        this.say({ t: 'skip', id: item.id });
        this.drop(item);
      }
      // One being sent says so itself, where it notices (sendOne).
      item.state = 'stopped';
      item.note = 'Stopped';
      delete item.source;
      this.changed();
    }
  }

  /** Opens a file that was saved here, or shows one that was sent in its folder on the laptop. */
  show(item) {
    if (item.state !== 'done') return;
    if (item.up) this.say({ t: 'reveal', name: item.saved || item.name });
    else if (item.url) this.download(item);
    else if (this.shell && this.shell.openSaved) try { this.shell.openSaved(item.saved); } catch (_) {}
  }

  /** How things stand, for a line on the screen: null when nothing is moving. */
  get progress() {
    const moving = this.items.filter((item) => item.state === 'moving' || item.state === 'waiting' || item.state === 'sent');
    if (!moving.length) return null;
    const size = moving.reduce((sum, item) => sum + item.size, 0);
    const done = moving.reduce((sum, item) => sum + Math.min(item.done, item.size), 0);
    return { count: moving.length, up: moving.some((item) => item.up), down: moving.some((item) => !item.up), size, done, share: size ? done / size : 0 };
  }
}
