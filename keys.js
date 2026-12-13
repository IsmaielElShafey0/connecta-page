// Typing: the phone's own keyboard for text, and buttons for the keys it
// lacks.
//
// The text box mirrors what the laptop has typed since its cursor last moved.
// Edit anywhere in the box, let autocorrect rewrite a word, dictate a
// paragraph: each change is sent as the difference (see diff.js).
//
// Ctrl, Alt, Shift and Win stick. Tap one and it applies to the next key or
// click. Tap Ctrl, Alt or Shift twice and it stays on until tapped again.
// Win twice is the Windows key pressed by itself, as on a keyboard, where
// pressing and letting go of it opens Start.

import { diff, boundary } from './diff.js';

// A character typed on the phone keyboard while a modifier is on, as the
// name of the laptop key that carries it.
const KEY_FOR = {
  ' ': 'space', '+': 'plus', '=': 'plus', '-': 'minus', ',': 'comma', '.': 'period', '/': 'slash',
  ';': 'semicolon', "'": 'quote', '[': 'lbracket', ']': 'rbracket', '\\': 'backslash', '`': 'grave',
};

export class Keys {
  /**
   * @param {object} with_
   * @param {HTMLTextAreaElement} with_.box
   * @param {(line: string) => boolean} with_.send
   * @param {(text: string, ms?: number) => void} with_.note
   * @param {() => string} with_.host   the laptop's name, for messages
   */
  constructor({ box, send, note, host }) {
    this.box = box;
    this.send = send;
    this.note = note;
    this.host = host;
    this.sent = '';           // what the laptop has typed so far
    this.soft = true;         // a new line in the text stays a new line (Shift+Enter)
    this.mods = new Map();    // name -> 'once' | 'lock'
    this.onmods = null;
    this.toldFresh = false;
    this.toldWin = false;
    this.toldEnter = false;
    this.passedAt = 0;

    box.addEventListener('input', () => this.flush());
    // Backspace in an empty box changes nothing here, so no input event
    // fires. Pass it on as a key so the user can keep deleting on the laptop.
    box.addEventListener('keydown', (e) => {
      if (e.key === 'Backspace' && box.value === '') this.passBackspace();
    });
    box.addEventListener('beforeinput', (e) => {
      if (e.inputType === 'deleteContentBackward' && box.value === '') this.passBackspace();
    });
  }

  passBackspace() {
    const now = performance.now();
    if (now - this.passedAt < 30) return;   // keydown and beforeinput both report one press
    this.passedAt = now;
    this.press('back');
  }

  // ------------------------------------------------------------- modifiers

  /**
   * Tap: on for the next key. Tap again: stays on. Third tap: off. The
   * Windows key at its second tap is pressed by itself instead.
   */
  toggle(name) {
    const state = this.mods.get(name);
    if (!state) {
      this.mods.set(name, 'once');
      if (name === 'win' && !this.toldWin) {
        this.toldWin = true;
        this.note('Win is on for the next key. Tap it again for Start.', 3200);
      }
    } else if (name === 'win') {
      this.mods.delete(name);
      this.press('win', true);
    } else if (state === 'once') this.mods.set(name, 'lock');
    else this.mods.delete(name);
    if (this.onmods) this.onmods();
  }

  /** The modifiers that are on, in the order Windows expects. */
  active() {
    return ['ctrl', 'alt', 'shift', 'win'].filter((name) => this.mods.has(name));
  }

  /** Turns off the modifiers that were on for one key only. */
  spend() {
    let changed = false;
    for (const [name, state] of this.mods) {
      if (state === 'once') { this.mods.delete(name); changed = true; }
    }
    if (changed && this.onmods) this.onmods();
  }

  /** Runs `fn` (a click) with the modifiers held down on the laptop. */
  held(fn) {
    const names = this.active();
    for (const name of names) this.send('Kd' + name);
    fn();
    for (const name of names.reverse()) this.send('Ku' + name);
    this.spend();
  }

  // ------------------------------------------------------------------ keys

  /** Presses a named key or shortcut, with any modifiers that are on. */
  press(name, moves) {
    const combo = [...this.active().filter((m) => !name.split('+').includes(m)), name].join('+');
    if (!this.send('k' + combo)) return false;
    this.spend();
    if (moves) this.forget();
    return true;
  }

  // ------------------------------------------------------------------ text

  /**
   * Sends whatever changed in the box since the last send. While offline
   * nothing is lost: the next call after reconnecting sends the whole
   * difference.
   */
  flush() {
    const now = this.box.value;
    if (now === this.sent) return;
    const change = diff(this.sent, now);

    // With Ctrl or Alt on, a typed letter is a shortcut, not text.
    if (this.active().some((m) => m !== 'shift') && change.del === 0 && [...change.text].length === 1) {
      const ch = change.text.toLowerCase();
      const key = /^[a-z0-9]$/.test(ch) ? ch : KEY_FOR[ch];
      if (key) {
        this.box.value = this.sent;
        this.press(key, true);
        return;
      }
    }
    if (!this.send((this.soft ? 'E' : 'e') + change.del + ':' + change.text)) return;
    this.sent = now;
    this.spend();
  }

  /**
   * The box mirrors the text behind the laptop's cursor. Once that cursor
   * moves (an arrow key, a click, undo) the two no longer line up, so the
   * box starts over. What was typed stays on the laptop.
   */
  forget() {
    if (this.box.value === '' && this.sent === '') return;
    this.box.value = '';
    this.sent = '';
    if (!this.toldFresh) {
      this.toldFresh = true;
      this.note('The cursor moved on ' + this.host() + ', so this box starts fresh. The text there stays.', 3600);
    }
  }

  insert(text) {
    const box = this.box;
    box.setRangeText(text, box.selectionStart, box.selectionEnd, 'end');
    if (box.selectionEnd === box.value.length) box.scrollTop = box.scrollHeight;
    this.flush();
  }

  enter() {
    if (this.active().length) return this.press('enter', true);
    if (!this.soft) return this.insert('\n');
    // The real Enter key. In a chat it sends the message, in a document it
    // ends the paragraph. Either way the box starts over for what comes next.
    this.flush();
    if (!this.send('kenter')) return;
    this.box.value = '';
    this.sent = '';
    if (!this.toldEnter && document.activeElement === this.box) {
      this.toldEnter = true;
      this.note('Enter pressed on ' + this.host() + '. This box starts fresh for the next message.', 3000);
    }
  }

  backspace() {
    const { selectionStart: from, selectionEnd: to, value } = this.box;
    if (value === '' || this.active().length) return this.press('back');
    if (from !== to) this.box.setRangeText('', from, to, 'end');
    else if (from > 0) this.box.setRangeText('', boundary(value, from - 1), from, 'end');
    else return this.press('back');
    this.flush();
  }

  tab() {
    if (this.active().length || this.box.value === '') return this.press('tab', true);
    this.insert('\t');
  }
}

/**
 * Wires up every key button in `root`. A button says what it does in its
 * attributes: data-key="ctrl+z" presses that, data-mod="ctrl" is a sticky
 * modifier, data-do names an action. data-repeat repeats while held, and
 * data-moves marks keys that move the laptop's cursor.
 */
export function bindKeys(root, keys, actions = {}) {
  const buzz = () => { try { if (navigator.vibrate) navigator.vibrate(8); } catch (_) {} };

  for (const button of root.querySelectorAll('[data-key], [data-mod], [data-do]')) {
    if (button.dataset.bound) continue;
    button.dataset.bound = '1';
    const { key, mod, do: name } = button.dataset;
    const act = mod
      ? () => keys.toggle(mod)
      : key
        ? () => keys.press(key, 'moves' in button.dataset)
        : actions[name] || (() => {});
    let hold = 0;
    const release = () => {
      clearTimeout(hold);
      clearInterval(hold);
      button.classList.remove('down');
    };

    button.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      button.classList.add('down');
      buzz();
      // Things that open or close something wait for the finger to lift,
      // so a touch that turns into a scroll does not trigger them.
      if ('late' in button.dataset) return;
      act();
      // Holding a key repeats it, like a real keyboard.
      if ('repeat' in button.dataset) hold = setTimeout(() => { hold = setInterval(act, 60); }, 400);
    });
    button.addEventListener('pointerup', () => {
      if ('late' in button.dataset && button.classList.contains('down')) act();
      release();
    });
    for (const end of ['pointercancel', 'pointerleave']) button.addEventListener(end, release);
    // Stop the tap from taking focus, which would close the phone keyboard.
    button.addEventListener('touchstart', (e) => e.preventDefault(), { passive: false });
    button.addEventListener('mousedown', (e) => e.preventDefault());
    // Keyboard activation (Enter or Space on a focused button).
    button.addEventListener('click', (e) => { if (e.detail === 0) act(); });
  }
}
