import type { Card, ReviewLog } from '@/types';
import { useSetStore } from '@/stores/useSetStore';

// A question left open while the user is away is not study time.
const MAX_TIME_PER_REVIEW_MS = 2 * 60_000;

/** Older, imported or synced cards can lack progress fields. */
function num(value: number, fallback: number): number {
  return Number.isFinite(value) ? value : fallback;
}

function isSameDay(a: number, b: number): boolean {
  return new Date(a).toDateString() === new Date(b).toDateString();
}

/**
 * SM-2 spaced repetition algorithm.
 * Records a review and returns an updated card (does not mutate the original).
 */
export function recordReview(
  card: Card,
  quality: number,
  mode: ReviewLog['mode'],
  timeSpent = 0,
): Card {
  const now = Date.now();
  // Clamp quality to 0-5
  const q = Math.max(0, Math.min(5, Math.round(quality)));
  const history = card.history ?? [];
  const repetition = num(card.repetition, 0);
  const efFactor = num(card.efFactor, 2.5);

  const logEntry: ReviewLog = {
    date: now,
    quality: q,
    timeSpent: Math.max(0, Math.min(MAX_TIME_PER_REVIEW_MS, num(timeSpent, 0))),
    mode,
  };

  // Sessions can repeat a card. Once it has been passed today, another pass on
  // the same day is logged but must not push the next review out by weeks.
  const last = history[history.length - 1];
  if (q >= 3 && repetition > 0 && last && isSameDay(last.date, now)) {
    return { ...card, history: [...history, logEntry] };
  }

  // Calculate new ease factor
  const newEfFactor = Math.max(
    1.3,
    efFactor + 0.1 - (5 - q) * (0.08 + (5 - q) * 0.02),
  );

  let newRepetition: number;
  let newInterval: number;

  if (q >= 3) {
    // Successful review
    if (repetition === 0) {
      newInterval = 1;
      newRepetition = 1;
    } else if (repetition === 1) {
      newInterval = 6;
      newRepetition = 2;
    } else {
      newInterval = Math.round(num(card.interval, 6) * newEfFactor);
      newRepetition = repetition + 1;
    }
  } else {
    // Failed review - reset
    newRepetition = 0;
    newInterval = 1;
  }

  const nextReviewDate = now + newInterval * 86400000;

  return {
    ...card,
    efFactor: newEfFactor,
    interval: newInterval,
    repetition: newRepetition,
    nextReviewDate,
    history: [...history, logEntry],
  };
}

// Writes run one after another so each starts from the set the previous one
// saved; two quick answers must not overwrite each other.
let writeChain: Promise<void> = Promise.resolve();

/**
 * Save one review in the background. Starts from the latest set in the store
 * and touches progress only. Does nothing for sets that are not on this device
 * (shared links).
 */
export function saveReview(
  setId: string,
  cardId: string,
  quality: number,
  mode: ReviewLog['mode'],
  timeSpent = 0,
): void {
  writeChain = writeChain
    .then(async () => {
      const store = useSetStore.getState();
      const latest = store.sets.find((s) => s.id === setId);
      if (!latest?.cards.some((c) => c.id === cardId)) return;
      const now = Date.now();
      await store.updateSet(
        {
          ...latest,
          cards: latest.cards.map((c) =>
            c.id === cardId ? recordReview(c, quality, mode, timeSpent) : c,
          ),
          lastStudied: now,
          updatedAt: now,
        },
        { background: true },
      );
    })
    .catch((err) => console.error('Failed to save review:', err));
}

/** Mark a set as studied, for modes that don't grade single cards. */
export function markStudied(setId: string): void {
  writeChain = writeChain
    .then(async () => {
      const store = useSetStore.getState();
      const latest = store.sets.find((s) => s.id === setId);
      if (!latest) return;
      const now = Date.now();
      await store.updateSet({ ...latest, lastStudied: now, updatedAt: now }, { background: true });
    })
    .catch((err) => console.error('Failed to save study date:', err));
}

/**
 * Returns true if the card is due for review.
 */
export function isDueForReview(card: Card): boolean {
  return num(card.nextReviewDate, 0) <= Date.now();
}

/**
 * Determines the learning state of a card.
 */
export function getCardState(card: Card): 'new' | 'learning' | 'review' | 'relearning' {
  const history = card.history ?? [];
  if (history.length === 0) {
    return 'new';
  }

  const lastReview = history[history.length - 1];

  if (card.repetition === 0) {
    // Was reviewed but reset due to failure
    if (lastReview.quality < 3) {
      return 'relearning';
    }
    return 'learning';
  }

  if (card.repetition <= 1) {
    return 'learning';
  }

  return 'review';
}
