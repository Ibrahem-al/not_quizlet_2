import type { Card } from '@/types';
import { normalizeAnswer, levenshteinDistance, stripHtml } from '@/lib/utils';

type Side = 'term' | 'definition';

// Normalizing parses HTML, and building a session compares every card with
// every other one, so remember the result per card object. The source text is
// kept too in case a card object is ever edited in place.
const normCache = new WeakMap<Card, Partial<Record<Side, { src: string; norm: string }>>>();

function norm(card: Card, side: Side): string {
  let entry = normCache.get(card);
  if (!entry) {
    entry = {};
    normCache.set(card, entry);
  }
  const src = card[side] ?? '';
  const hit = entry[side];
  if (hit && hit.src === src) return hit.norm;
  const value = normalizeAnswer(src);
  entry[side] = { src, norm: value };
  return value;
}

/**
 * Groups cards by normalized TERM content.
 * Cards with identical normalized terms are in the same equivalence group.
 */
export function buildEquivalenceGroups(cards: Card[]): Map<string, Card[]> {
  const groups = new Map<string, Card[]>();

  for (const card of cards) {
    const key = norm(card, 'term');
    if (!key) continue;

    const existing = groups.get(key);
    if (existing) {
      existing.push(card);
    } else {
      groups.set(key, [card]);
    }
  }

  return groups;
}

/**
 * Returns every accepted answer (HTML) for this card, without duplicates and
 * with the card's OWN answer first, since feedback shows the first one.
 * If direction is 'definition' (the definition is the answer), returns every
 * definition among cards that share this card's TERM.
 * If direction is 'term' (the term is the answer), returns every term among
 * cards that share this card's DEFINITION.
 */
export function getEquivalentAnswers(
  card: Card,
  direction: Side,
  groups: Map<string, Card[]>,
): string[] {
  let matches: Card[] = [];
  if (direction === 'definition') {
    matches = groups.get(norm(card, 'term')) ?? [];
  } else {
    // The term-keyed map can't answer this directly, so scan its cards.
    const defKey = norm(card, 'definition');
    if (defKey) {
      for (const group of groups.values()) {
        for (const c of group) if (norm(c, 'definition') === defKey) matches.push(c);
      }
    }
  }

  const seen = new Set([norm(card, direction)]);
  const answers = [card[direction]];
  for (const c of matches) {
    const key = norm(c, direction);
    if (seen.has(key)) continue;
    seen.add(key);
    answers.push(c[direction]);
  }
  return answers;
}

/**
 * Returns options (HTML) suitable as WRONG answers for `card`, drawn from the
 * requested answer side. Leaves out everything that would be accepted as a
 * right answer to the same prompt, and de-dupes by normalized value.
 */
export function getWrongOptionPool(
  card: Card,
  allCards: Card[],
  groups: Map<string, Card[]>,
  answerSide: Side = 'definition',
): string[] {
  const seen = new Set(getEquivalentAnswers(card, answerSide, groups).map(normalizeAnswer));
  const pool: string[] = [];
  for (const c of allCards) {
    const key = norm(c, answerSide);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    pool.push(c[answerSide]);
  }
  return pool;
}

const ARABIC_VOWEL_MARKS = /[\u064b-\u0652\u0670]/g;

/**
 * Folds differences that should not fail a typed answer: accents, Arabic
 * letter variants, Arabic/Persian digits, sentence punctuation.
 */
export function foldTypedAnswer(text: string): string {
  const base = text
    .normalize('NFKD')
    .replace(/[\u0300-\u036f\u0653-\u065f\u06d6-\u06ed\u0640]/g, '')
    .replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, '')
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[\u06f0-\u06f9]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/\u0671/g, '\u0627')
    .replace(/[\u0649\u06cc]/g, '\u064a')
    .replace(/\u0629/g, '\u0647')
    .replace(/\u06a9/g, '\u0643')
    .replace(/\u066b/g, '.')
    .replace(/\u066c/g, ',')
    .normalize('NFC')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
  const folded = base
    .replace(/(\d),(?=\d{3}(?!\d))/g, '$1') // 10,000 = 10000
    .replace(/['’‘`]/g, '')
    .replace(/\.(?!\d)/g, '')
    .replace(/[,;:!?"“”«»()[\]{}…،؛؟]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  // An answer made only of punctuation ("?") must keep it.
  return folded || base;
}

function sameNumbers(a: string, b: string): boolean {
  const numbers = (s: string) => (s.match(/\d+(?:\.\d+)?/g) ?? []).join(' ');
  return numbers(a) === numbers(b);
}

/**
 * Grades a typed answer against all accepted answers (HTML). Small typos pass,
 * but numbers must match exactly: 1945 is not a typo of 1946.
 */
export function gradeWrittenAnswer(
  userAnswer: string,
  correctAnswers: string[],
): boolean {
  // The typed text is plain text, not HTML: "<div>" or "a < b" are real answers.
  const typed = foldTypedAnswer(userAnswer);
  if (!typed) return false;
  // Most people type Arabic without vowel marks, so that is accepted. Marks
  // that were typed still have to be right.
  const typedMarks = typed.replace(ARABIC_VOWEL_MARKS, '') !== typed;
  return correctAnswers.some((html) => {
    const full = foldTypedAnswer(stripHtml(html ?? ''));
    const correct = typedMarks ? full : full.replace(ARABIC_VOWEL_MARKS, '');
    if (!correct) return false;
    if (typed === correct) return true;
    if (!/\p{L}/u.test(correct) || !sameNumbers(typed, correct)) return false;
    const maxLen = Math.max(typed.length, correct.length);
    const threshold = maxLen <= 4 ? 0 : maxLen <= 8 ? 1 : Math.floor(maxLen * 0.15);
    // Skip the quadratic distance when the lengths alone rule it out.
    if (Math.abs(typed.length - correct.length) > threshold) return false;
    return levenshteinDistance(typed, correct) <= threshold;
  });
}
