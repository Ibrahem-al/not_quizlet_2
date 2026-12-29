import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { lineFromWords, parseOCRText } from '@/lib/ocrParser';
import { clearFailures, pauseLeft, recordFailure } from '@/lib/signInPause';

/** Words placed from left to right, 20 high, with the given gap before each. */
const line = (...parts: [text: string, gap?: number][]) => {
  let x = 0;
  return lineFromWords(
    parts.map(([text, gap = 6]) => {
      const x0 = x + gap;
      x = x0 + text.length * 10;
      return { text, bbox: { x0, x1: x, y0: 0, y1: 20 } };
    }),
  );
};

describe('reading a photo', () => {
  it('keeps columns apart and puts Arabic in reading order', () => {
    expect(line(['big'], ['house'], ['كبير', 90], ['بيت'])).toBe('big house\tبيت كبير');
    expect(line(['يقرأ'], ['شيء'], ['-'], ['كتاب'])).toBe('كتاب - شيء يقرأ');
    expect(line(['1.'], ['book'], ['-'], ['جديد'], ['كتاب'])).toBe('1. book - كتاب جديد');
    expect(line()).toBe('');
  });
  it('splits each line into the two sides of a card', () => {
    const cards = parseOCRText(
      ['1. e-mail - a message', '2) ratio 3:4: a proportion', '• cat – an animal', 'big house\tبيت كبير', 'book كتاب', '٣. قلم = pen', 'sun     star of the day', '', '~ |', 'Chapter one'].join('\n'),
    );
    expect(cards.map((c) => [c.term, c.definition])).toEqual([
      ['e-mail', 'a message'], ['ratio 3:4', 'a proportion'], ['cat', 'an animal'], ['big house', 'بيت كبير'],
      ['book', 'كتاب'], ['قلم', 'pen'], ['sun', 'star of the day'], ['Chapter one', ''],
    ]);
  });
});

describe('pause after wrong passwords', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.useFakeTimers({ now: 1_000_000_000 });
  });
  afterEach(() => vi.useRealTimers());
  const fail = (n: number) => { for (let i = 0; i < n; i += 1) recordFailure('A@x.test'); };

  it('starts at the fifth, only for that email, and ends by itself', () => {
    fail(4);
    expect(pauseLeft('a@x.test')).toBe(0);
    fail(1);
    expect(pauseLeft(' a@X.test')).toBe(5);
    expect(pauseLeft('b@x.test')).toBe(0);
    expect(localStorage.getItem('sf_signin_failures')).not.toContain('x.test');
    vi.advanceTimersByTime(5 * 60_000);
    expect(pauseLeft('a@x.test')).toBe(0);
    fail(1);
    expect(pauseLeft('a@x.test')).toBe(0);
  });
  it('forgets after signing in, and forgets old mistakes', () => {
    fail(4);
    clearFailures('a@x.test');
    fail(4);
    vi.advanceTimersByTime(16 * 60_000);
    fail(4);
    expect(pauseLeft('a@x.test')).toBe(0);
  });
});
