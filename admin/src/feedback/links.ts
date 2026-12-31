/** A piece of a message: plain text, a web address or a phone number. */
export type Piece = {text: string} | {text: string; href: string};

// Web addresses (with a scheme or www.) and phone numbers of 7 digits or more (+963 9xx xxx xxx, 011 222 3333).
const LINK = /(https?:\/\/[^\s<>"]+|www\.[^\s<>"]+)|(\+?\d[\d\s-]{5,}\d)/giu;
// Punctuation that ends a sentence rather than the address.
const TRAILING = /[.,;:!?…)\]}'"،؛؟]+$/u;

/** Splits a message into text and links, the same way as the app. */
export function splitLinks(message: string): Piece[] {
  const pieces: Piece[] = [];
  let last = 0;
  for (const m of message.matchAll(LINK)) {
    let text = m[0];
    const start = m.index ?? 0;
    let href: string;
    if (m[1]) {
      text = text.replace(TRAILING, '');
      href = /^https?:/i.test(text) ? text : `https://${text}`;
    } else {
      const digits = text.replace(/[\s-]/g, '');
      if (digits.replace('+', '').length < 7) continue;
      href = `tel:${digits}`;
    }
    if (start > last) pieces.push({text: message.slice(last, start)});
    pieces.push({text, href});
    last = start + text.length;
  }
  if (last < message.length) pieces.push({text: message.slice(last)});
  return pieces;
}
