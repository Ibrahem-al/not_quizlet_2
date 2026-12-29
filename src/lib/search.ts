import type { Folder, StudySet } from '@/types';
import { foldersBelow, placeOfSet, type Place } from '@/lib/folderTree';

// ============================================================
// Library search: titles, tags, descriptions and both sides of every card,
// plus folder names. Every word of the search has to be found. Accents, Arabic
// vowel marks and letter variants are ignored, and small typing mistakes are
// forgiven when nothing matches exactly.
// ============================================================

const ENTITIES: Record<string, string> = {
  '&nbsp;': ' ', '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'",
};

/** Card HTML as plain text. Much cheaper than parsing thousands of cards. */
export function plainText(html: string): string {
  return html
    .replace(/<[^>]*>/g, ' ')
    .replace(/&(?:nbsp|amp|lt|gt|quot|#39);/g, (e) => ENTITIES[e])
    .replace(/\s+/g, ' ')
    .trim();
}

/** The form in which texts are compared. */
export function searchForm(text: string): string {
  const folded = text
    .normalize('NFKD')
    // Latin accents, Arabic vowel marks and hamza signs, and the stretch mark
    .replace(/[\u0300-\u036f\u0610-\u061a\u064b-\u065f\u0670\u06d6-\u06ed]/g, '')
    .replace(/\u0640/g, '')
    .replace(/\u0671/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .toLowerCase();
  const words = folded.replace(/['’]/g, '').replace(/[^\p{L}\p{N}\p{M}]+/gu, ' ').trim();
  return words || folded.trim();
}

interface IndexedSet {
  title: string;
  /** Title, tags and description. */
  head: string;
  cards: string[];
}

// Stored sets are replaced, never changed in place, so each is read only once.
const indexed = new WeakMap<StudySet, IndexedSet>();

function indexSet(set: StudySet): IndexedSet {
  let entry = indexed.get(set);
  if (!entry) {
    entry = {
      title: searchForm(set.title),
      head: searchForm([set.title, ...set.tags, set.description].join(' ')),
      cards: set.cards.map((c) => searchForm(plainText(`${c.term} ${c.definition}`))),
    };
    indexed.set(set, entry);
  }
  return entry;
}

/** One typing mistake for words of 4+ letters, two from 8. */
function closeTo(word: string, target: string): boolean {
  const allowed = word.length >= 8 ? 2 : word.length >= 4 ? 1 : 0;
  if (allowed === 0 || Math.abs(word.length - target.length) > allowed) return word === target;
  let before: number[] = [];
  let row = Array.from({ length: target.length + 1 }, (_, i) => i);
  for (let i = 1; i <= word.length; i += 1) {
    const next = [i];
    for (let j = 1; j <= target.length; j += 1) {
      const same = word[i - 1] === target[j - 1];
      next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (same ? 0 : 1));
      // Two letters swapped count as one mistake.
      if (i > 1 && j > 1 && word[i - 1] === target[j - 2] && word[i - 2] === target[j - 1]) {
        next[j] = Math.min(next[j], before[j - 2] + 1);
      }
    }
    before = row;
    row = next;
  }
  return row[target.length] <= allowed;
}

type Finds = (text: string, word: string) => boolean;
const exact: Finds = (text, word) => text.includes(word);
const forgiving: Finds = (text, word) =>
  text.includes(word) || text.split(' ').some((t) => closeTo(word, t));

/** How well a name matches: higher is better, 0 is not at all. */
function rateName(name: string, query: string, words: string[], finds: Finds): number {
  if (name === query) return 100;
  if (name.startsWith(query)) return 90;
  if (` ${name}`.includes(` ${query}`)) return 80;
  return words.every((w) => finds(name, w)) ? 70 : 0;
}

export interface SetResult {
  set: StudySet;
  /** The card that matched, when the title and tags did not. */
  card?: { term: string; definition: string };
}

export interface SearchResults {
  folders: Folder[];
  sets: SetResult[];
}

/** Search the whole library, or one folder and everything below it. */
export function searchLibrary(
  text: string,
  sets: StudySet[],
  folders: Folder[],
  within?: Place,
): SearchResults {
  const query = searchForm(text);
  if (!query) return { folders: [], sets: [] };
  const words = query.split(' ');

  const below = within ? new Set(foldersBelow(within, folders)) : null;
  const setsHere = below
    ? sets.filter((s) => {
        const place = placeOfSet(s, folders);
        return place !== undefined && (place === within || below.has(place));
      })
    : sets;
  const foldersHere = below ? folders.filter((f) => below.has(f.id)) : folders;

  const run = (finds: Finds): SearchResults => {
    const ratedSets: (SetResult & { score: number })[] = [];
    for (const set of setsHere) {
      const entry = indexSet(set);
      let score = rateName(entry.title, query, words, finds);
      if (!score && words.every((w) => finds(entry.head, w))) score = 60;
      if (score) {
        ratedSets.push({ set, score });
        continue;
      }
      // All words on one card, or else spread over the title and the cards.
      let at = entry.cards.findIndex((c) => words.every((w) => finds(c, w)));
      score = at >= 0 ? 50 : 0;
      if (at < 0 && words.every((w) => finds(entry.head, w) || entry.cards.some((c) => finds(c, w)))) {
        at = entry.cards.findIndex((c) => words.some((w) => finds(c, w)));
        score = 30;
      }
      if (!score) continue;
      const card = set.cards[at];
      ratedSets.push({
        set,
        score,
        card: { term: plainText(card.term), definition: plainText(card.definition) },
      });
    }
    return {
      sets: ratedSets
        .sort((a, b) => b.score - a.score || b.set.updatedAt - a.set.updatedAt)
        .map(({ set, card }) => ({ set, card })),
      folders: foldersHere
        .map((folder) => ({ folder, score: rateName(searchForm(folder.name), query, words, finds) }))
        .filter((f) => f.score > 0)
        .sort((a, b) => b.score - a.score || a.folder.name.localeCompare(b.folder.name))
        .map((f) => f.folder),
    };
  };

  const found = run(exact);
  return found.sets.length + found.folders.length > 0 ? found : run(forgiving);
}
