// The laptop has no idea what the phone's text box holds. It only presses
// keys. So every change is sent as "press Backspace N times, then type
// this", worked out from the text before and after the change.

const graphemes = typeof Intl !== 'undefined' && Intl.Segmenter
  ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
  : null;
const EMOJI = /\p{Extended_Pictographic}|\p{Regional_Indicator}|⃣/u;

// How many Backspace presses remove `text` on the laptop. Desktop apps
// delete an emoji in one press, even one built from several code points,
// and everything else one code point at a time.
export function presses(text) {
  if (!text) return 0;
  if (!graphemes) return Array.from(text).length;
  let count = 0;
  for (const { segment } of graphemes.segment(text)) {
    count += EMOJI.test(segment) ? 1 : Array.from(segment).length;
  }
  return count;
}

// The nearest point at or before `index` that does not cut a character
// in half (a surrogate pair, a letter and its accent, a joined emoji).
export function boundary(text, index) {
  if (index <= 0) return 0;
  if (index >= text.length) return text.length;
  if (graphemes) return graphemes.segment(text).containing(index).index;
  const unit = text.charCodeAt(index);
  return unit >= 0xDC00 && unit <= 0xDFFF ? index - 1 : index;
}

// Keep the part both versions start with, erase the rest of the old text,
// type the rest of the new text.
export function diff(before, after) {
  const max = Math.min(before.length, after.length);
  let keep = 0;
  while (keep < max && before.charCodeAt(keep) === after.charCodeAt(keep)) keep++;
  keep = Math.min(boundary(before, keep), boundary(after, keep));
  return { del: presses(before.slice(keep)), text: after.slice(keep) };
}
