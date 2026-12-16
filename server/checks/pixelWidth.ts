/**
 * Screaming Frog-compatible pixel width estimation using an Arial/Roboto character-width
 * lookup table (16px for SERP titles, 13px for SERP meta descriptions).
 */

const CHAR_WIDTH_16PX: Record<string, number> = {
  " ": 4.4, "!": 4.4, '"': 5.7, "#": 8.9, "$": 8.9, "%": 14.2, "&": 10.7, "'": 3.1,
  "(": 5.3, ")": 5.3, "*": 6.2, "+": 9.3, ",": 4.4, "-": 5.3, ".": 4.4, "/": 4.4,
  "0": 8.9, "1": 8.9, "2": 8.9, "3": 8.9, "4": 8.9, "5": 8.9, "6": 8.9, "7": 8.9,
  "8": 8.9, "9": 8.9, ":": 4.4, ";": 4.4, "<": 9.3, "=": 9.3, ">": 9.3, "?": 8.9,
  "@": 16.2,
  "A": 10.7, "B": 10.7, "C": 11.6, "D": 11.6, "E": 10.7, "F": 9.8, "G": 12.4, "H": 11.6,
  "I": 4.4, "J": 8.0, "K": 10.7, "L": 8.9, "M": 13.3, "N": 11.6, "O": 12.4, "P": 10.7,
  "Q": 12.4, "R": 11.6, "S": 10.7, "T": 9.8, "U": 11.6, "V": 10.7, "W": 15.1, "X": 10.7,
  "Y": 10.7, "Z": 9.8,
  "[": 4.4, "\\": 4.4, "]": 4.4, "^": 7.5, "_": 8.9, "`": 5.3,
  "a": 8.9, "b": 8.9, "c": 8.0, "d": 8.9, "e": 8.9, "f": 4.4, "g": 8.9, "h": 8.9,
  "i": 3.6, "j": 3.6, "k": 8.0, "l": 3.6, "m": 13.3, "n": 8.9, "o": 8.9, "p": 8.9,
  "q": 8.9, "r": 5.3, "s": 8.0, "t": 4.4, "u": 8.9, "v": 8.0, "w": 11.6, "x": 8.0,
  "y": 8.0, "z": 8.0,
  "{": 5.3, "|": 4.2, "}": 5.3, "~": 9.3,
  "—": 16.0, "–": 8.9, "•": 5.6, "…": 16.0,
};

const DEFAULT_CHAR_WIDTH_16PX = 8.9;

export function measureTitlePixelWidth(text: string | null | undefined): number {
  if (!text) return 0;
  let total = 0;
  for (const ch of text) {
    total += CHAR_WIDTH_16PX[ch] ?? (ch.charCodeAt(0) > 127 ? 12.0 : DEFAULT_CHAR_WIDTH_16PX);
  }
  return Math.round(total);
}

export function measureDescriptionPixelWidth(text: string | null | undefined): number {
  if (!text) return 0;
  const scale = 13 / 16;
  let total = 0;
  for (const ch of text) {
    const w16 = CHAR_WIDTH_16PX[ch] ?? (ch.charCodeAt(0) > 127 ? 12.0 : DEFAULT_CHAR_WIDTH_16PX);
    total += w16 * scale;
  }
  return Math.round(total);
}

export const TITLE_MAX_PX = 561;
export const TITLE_MIN_PX = 200;
export const DESCRIPTION_MAX_PX = 985;
export const DESCRIPTION_MIN_PX = 400;
