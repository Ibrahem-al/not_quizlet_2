export interface CardText {
  term: string;
  definition: string;
}

/** A recognised word and where it is on the photo. */
export interface PhotoWord {
  text: string;
  bbox: { x0: number; x1: number; y0: number; y1: number };
}

const ARABIC = /\p{Script=Arabic}/u;
const LETTER = /\p{L}/u;

function scriptOf(text: string): 'arabic' | 'other' | 'none' {
  if (ARABIC.test(text)) return 'arabic';
  return LETTER.test(text) ? 'other' : 'none';
}

/** One line of a photo as text. Wide gaps become tabs, so a two-column word
 *  list keeps its columns, and Arabic words are put in reading order. */
export function lineFromWords(words: PhotoWord[]): string {
  const sorted = words
    .filter((w) => w.text.trim())
    .sort((a, b) => a.bbox.x0 - b.bbox.x0);
  if (sorted.length === 0) return '';
  const heights = sorted.map((w) => w.bbox.y1 - w.bbox.y0).sort((a, b) => a - b);
  const wideGap = heights[Math.floor(heights.length / 2)] * 1.5;

  const columns: PhotoWord[][] = [[sorted[0]]];
  sorted.slice(1).forEach((word, i) => {
    if (word.bbox.x0 - sorted[i].bbox.x1 > wideGap) columns.push([word]);
    else columns.at(-1)!.push(word);
  });
  return columns.map((column) => readingOrder(column.map((w) => w.text.trim()))).join('\t');
}

/** Words listed from left to right, in the order they are read. */
function readingOrder(words: string[]): string {
  const scripts = words.map(scriptOf);
  if (!scripts.includes('arabic')) return words.join(' ');
  if (!scripts.includes('other')) return words.reverse().join(' ');
  // Mixed: only the Arabic stretches run the other way.
  const out: string[] = [];
  for (let i = 0; i < words.length; ) {
    let end = i + 1;
    if (scripts[i] === 'arabic') {
      for (let j = end; j < words.length && scripts[j] !== 'other'; j += 1) {
        if (scripts[j] === 'arabic') end = j + 1;
      }
    }
    out.push(...words.slice(i, end).reverse());
    i = end;
  }
  return out.join(' ');
}

const NUMBERING = /^(?:\(?[\d٠-٩]{1,3}\s*[.):-]|[•●▪*])\s*/;
// Spaces around dashes, so e-mail and x-ray stay whole; a colon only needs one
// after it, so 3:4 stays whole too.
const SEPARATORS = [/\t+/, /\s+[-–—=|]+\s+/, /\s*:\s+/, / {3,}/];

function splitLine(line: string): CardText | null {
  for (const separator of SEPARATORS) {
    const match = separator.exec(line);
    if (!match || match.index === 0) continue;
    const term = line.slice(0, match.index).trim();
    const definition = line.slice(match.index + match[0].length).replace(/\s+/g, ' ').trim();
    if (term && definition) return { term, definition };
  }
  // "book كتاب": the one place where the writing changes between scripts.
  const words = line.split(/\s+/);
  const scripts = words.map(scriptOf);
  const known = scripts.filter((s) => s !== 'none');
  const changes = known.filter((s, i) => i > 0 && s !== known[i - 1]).length;
  if (changes !== 1) return null;
  const at = scripts.findIndex((s) => s !== 'none' && s !== known[0]);
  return { term: words.slice(0, at).join(' '), definition: words.slice(at).join(' ') };
}

/** Turn text read from a photo into cards, one per line. A line without two
 *  recognisable sides becomes a card with an empty definition to fill in. */
export function parseOCRText(text: string): CardText[] {
  return text
    .replace(/[\u200e\u200f\u061c\u202a-\u202e\u2066-\u2069]/g, '')
    .split('\n')
    .map((line) => line.trim().replace(NUMBERING, '').trim())
    .filter((line) => (line.match(/[\p{L}\p{N}]/gu)?.length ?? 0) >= 2)
    .map((line) => splitLine(line) ?? { term: line.replace(/\s+/g, ' '), definition: '' });
}
