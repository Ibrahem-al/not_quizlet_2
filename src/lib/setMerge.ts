import type { Card, StudySet } from '@/types';

// ============================================================
// Pure merge rules for study sets. No I/O, so every rule that decides
// whether someone's cards are kept or replaced can be unit-tested.
// ============================================================

/** What the user edits, as opposed to study progress or ownership. */
export type SetContent = Pick<StudySet, 'title' | 'description' | 'tags' | 'cards' | 'folderId'>;

export function contentOf(set: SetContent): SetContent {
  return {
    title: set.title,
    description: set.description,
    tags: set.tags,
    cards: set.cards,
    folderId: set.folderId,
  };
}

const SHARED_COPY_SUFFIX = /(?:\s*\(shared copy\))+\s*$/i;

export function hasSharedCopySuffix(title: string): boolean {
  return SHARED_COPY_SUFFIX.test(title);
}

export function stripSharedCopySuffix(title: string): string {
  return title.replace(SHARED_COPY_SUFFIX, '').trim();
}

function cardContentKey(card: Card): string {
  return JSON.stringify([card.term, card.definition, card.imageData ?? '', card.audioData ?? '']);
}

function sameCards(a: Card[], b: Card[]): boolean {
  return (
    a.length === b.length &&
    a.every((card, i) => card.id === b[i].id && cardContentKey(card) === cardContentKey(b[i]))
  );
}

export function sameContent(a: SetContent, b: SetContent): boolean {
  return (
    a.title === b.title &&
    a.description === b.description &&
    a.folderId === b.folderId &&
    JSON.stringify(a.tags) === JSON.stringify(b.tags) &&
    sameCards(a.cards, b.cards)
  );
}

function lastReviewAt(card: Card): number {
  const history = card.history ?? [];
  return history.length > 0 ? history[history.length - 1].date : 0;
}

function withProgressOf(card: Card, source: Card): Card {
  return {
    ...card,
    difficulty: source.difficulty,
    repetition: source.repetition,
    interval: source.interval,
    efFactor: source.efFactor,
    nextReviewDate: source.nextReviewDate,
    history: source.history,
    fsrs: source.fsrs,
  };
}

/** `target` with each card's progress replaced by `other`'s when `other`
 *  reviewed that card more recently. Card content is never touched. */
export function mergeProgress(target: StudySet, other: StudySet): StudySet {
  const otherCards = new Map(other.cards.map((c) => [c.id, c]));
  let changed = false;
  const cards = target.cards.map((card) => {
    const match = otherCards.get(card.id);
    if (!match || lastReviewAt(match) <= lastReviewAt(card)) return card;
    changed = true;
    return withProgressOf(card, match);
  });
  const lastStudied = Math.max(target.lastStudied ?? 0, other.lastStudied ?? 0);
  const studyStats =
    (other.studyStats?.totalSessions ?? 0) > (target.studyStats?.totalSessions ?? 0)
      ? other.studyStats
      : target.studyStats;
  if (!changed && lastStudied === target.lastStudied && studyStats === target.studyStats) {
    return target;
  }
  return { ...target, cards: changed ? cards : target.cards, lastStudied, studyStats };
}

export interface ContentMerge {
  content: SetContent;
  /** Both sides changed the same thing; `mine` was kept. */
  clashed: boolean;
}

/** Three-way merge of edits. `base` is the version both sides started from. */
export function mergeContent(base: SetContent, mine: SetContent, theirs: SetContent): ContentMerge {
  if (sameContent(base, theirs)) return { content: mine, clashed: false };
  if (sameContent(base, mine)) return { content: theirs, clashed: false };

  let clashed = false;
  const pick = <T>(b: T, m: T, t: T): T => {
    const key = (v: T) => JSON.stringify(v);
    if (key(m) === key(t) || key(t) === key(b)) return m;
    if (key(m) === key(b)) return t;
    clashed = true;
    return m;
  };

  const baseCards = new Map(base.cards.map((c) => [c.id, c]));
  const mineCards = new Map(mine.cards.map((c) => [c.id, c]));
  const theirCards = new Map(theirs.cards.map((c) => [c.id, c]));

  const mergeCard = (m: Card): Card | null => {
    const b = baseCards.get(m.id);
    const t = theirCards.get(m.id);
    if (!t) {
      // New here, or deleted there: an edit made here outlives the delete.
      if (!b) return m;
      if (cardContentKey(b) === cardContentKey(m)) return null;
      clashed = true;
      return m;
    }
    if (!b) return m;
    return {
      ...m,
      term: pick(b.term, m.term, t.term),
      definition: pick(b.definition, m.definition, t.definition),
      imageData: pick(b.imageData, m.imageData, t.imageData),
      audioData: pick(b.audioData, m.audioData, t.audioData),
    };
  };

  const ids = (cards: Card[]) => cards.map((c) => c.id).join('|');
  const useTheirOrder = ids(mine.cards) === ids(base.cards);
  const cards: Card[] = [];
  const placed = new Set<string>();
  const placeMine = (m: Card) => {
    placed.add(m.id);
    const merged = mergeCard(m);
    if (merged) cards.push(merged);
  };
  const placeTheirs = (t: Card) => {
    const b = baseCards.get(t.id);
    // In base but not in mine: deleted here. Keep it only if edited there.
    if (b && cardContentKey(b) === cardContentKey(t)) return;
    if (b) clashed = true;
    placed.add(t.id);
    cards.push(t);
  };

  if (useTheirOrder) {
    for (const t of theirs.cards) {
      const m = mineCards.get(t.id);
      if (m) placeMine(m);
      else placeTheirs(t);
    }
    for (const m of mine.cards) if (!placed.has(m.id)) placeMine(m);
  } else {
    for (const m of mine.cards) placeMine(m);
    for (const t of theirs.cards) if (!mineCards.has(t.id)) placeTheirs(t);
  }

  return {
    content: {
      title: pick(base.title, mine.title, theirs.title),
      description: pick(base.description, mine.description, theirs.description),
      tags: pick(base.tags, mine.tags, theirs.tags),
      folderId: pick(base.folderId, mine.folderId, theirs.folderId),
      cards,
    },
    clashed,
  };
}

/** Put edited content onto the current copy of a set, keeping the current
 *  study progress, owner and share link. */
export function applyContent(current: StudySet, content: SetContent): StudySet {
  const currentCards = new Map(current.cards.map((c) => [c.id, c]));
  return {
    ...current,
    title: content.title,
    description: content.description,
    tags: content.tags,
    folderId: content.folderId,
    cards: content.cards.map((card) => {
      const existing = currentCards.get(card.id);
      return existing ? withProgressOf(card, existing) : card;
    }),
  };
}

// ============================================================
// Local copy vs cloud copy
// ============================================================

export interface LocalSyncInfo {
  /** Cloud `updated_at` this device last saw; null when never confirmed. */
  base: number | null;
  /** The user edited content since `base` (not just study progress). */
  contentDirty: boolean;
  /** Content as it was at `base`, for a three-way merge. */
  snapshot?: SetContent;
}

export interface Reconciled {
  set: StudySet;
  /** `set` still has to be uploaded. */
  dirty: boolean;
  contentDirty: boolean;
  /** Version being replaced that held edits not present in `set`. */
  replaced?: StudySet;
}

/** Decide what a set should look like given the local copy and a cloud copy.
 *  The cloud always decides the owner and the share link. */
export function reconcileSet(
  local: StudySet | undefined,
  info: LocalSyncInfo,
  cloud: StudySet,
): Reconciled {
  if (!local) return { set: cloud, dirty: false, contentDirty: false };

  const owned: StudySet = { ...local, userId: cloud.userId, shareToken: cloud.shareToken };
  const afterBoth = Math.max(local.updatedAt, cloud.updatedAt) + 1;
  const adoptCloud = (): Reconciled => {
    const merged = mergeProgress(cloud, local);
    return merged === cloud
      ? { set: cloud, dirty: false, contentDirty: false }
      : { set: { ...merged, updatedAt: afterBoth }, dirty: true, contentDirty: false };
  };

  // Same version, unless two devices happened to save in the same millisecond.
  if (local.updatedAt === cloud.updatedAt && sameContent(local, cloud)) return adoptCloud();
  if (info.base !== null && cloud.updatedAt === info.base) {
    return { set: owned, dirty: true, contentDirty: info.contentDirty };
  }

  // Copy from before versions were tracked: the newest edit wins.
  if (info.base === null && !info.contentDirty) {
    if (sameContent(local, cloud)) return adoptCloud();
    if (cloud.updatedAt > local.updatedAt) return { ...adoptCloud(), replaced: local };
    return {
      set: { ...mergeProgress(owned, cloud), updatedAt: afterBoth },
      dirty: true,
      contentDirty: true,
      replaced: cloud,
    };
  }

  if (!info.contentDirty || sameContent(local, cloud)) return adoptCloud();

  if (info.snapshot) {
    const { content, clashed } = mergeContent(info.snapshot, local, cloud);
    return {
      set: { ...mergeProgress({ ...owned, ...content }, cloud), updatedAt: afterBoth },
      dirty: true,
      contentDirty: true,
      replaced: clashed ? cloud : undefined,
    };
  }

  if (cloud.updatedAt > local.updatedAt) return { ...adoptCloud(), replaced: local };
  return {
    set: { ...mergeProgress(owned, cloud), updatedAt: afterBoth },
    dirty: true,
    contentDirty: true,
    replaced: cloud,
  };
}

// ============================================================
// "(Shared copy)" and duplicate clean-up
// ============================================================

function normalizedText(html: string): string {
  // Copies of one image live under different folders (or are still inline),
  // so compare the content-hash file name instead of the whole address.
  const images = [...html.matchAll(/<img[^>]*\ssrc=["']([^"']+)["']/gi)].map((m) =>
    m[1].startsWith('data:') ? m[1] : (m[1].split('/').pop() ?? m[1]),
  );
  const text = html
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return [text, ...images].join('\u0001');
}

function cardSignature(card: Card): string {
  const image = card.imageData?.startsWith('data:')
    ? card.imageData
    : (card.imageData?.split('/').pop() ?? '');
  return [normalizedText(card.term), normalizedText(card.definition), image].join('\u0002');
}

/** Signatures of the cards that hold something; blank cards don't count. */
function contentSignatures(set: StudySet): string[] {
  const blank = ['', '', ''].join('\u0002');
  return set.cards.map(cardSignature).filter((s) => s !== blank);
}

function contains(outer: string[], inner: string[]): boolean {
  const counts = new Map<string, number>();
  for (const s of outer) counts.set(s, (counts.get(s) ?? 0) + 1);
  for (const s of inner) {
    const left = counts.get(s) ?? 0;
    if (left === 0) return false;
    counts.set(s, left - 1);
  }
  return true;
}

export function titleKey(title: string): string {
  return stripSharedCopySuffix(title).replace(/\s+/g, ' ').toLowerCase();
}

export interface CleanupPlan {
  /** Sets to save with a new title or merged cards. */
  updates: StudySet[];
  /** Sets whose every card is already in `keptId`. */
  removals: { id: string; keptId: string }[];
}

/** Undo what the old "repaired copy" sharing did: drop the "(Shared copy)"
 *  suffix and fold duplicates together. A set is only removed when all of its
 *  cards are in the set that stays, and never when it has its own live link
 *  besides the kept one. Every device reaches the same plan. */
export function planCleanup(sets: StudySet[]): CleanupPlan {
  const updates: StudySet[] = [];
  const removals: CleanupPlan['removals'] = [];

  const groups = new Map<string, StudySet[]>();
  for (const set of sets) {
    const key = titleKey(set.title);
    groups.set(key, [...(groups.get(key) ?? []), set]);
  }

  for (const group of groups.values()) {
    if (group.length === 1 && !hasSharedCopySuffix(group[0].title)) continue;
    const signatures = new Map(group.map((s) => [s.id, contentSignatures(s)]));
    const ordered = [...group].sort(
      (a, b) =>
        Number(Boolean(b.shareToken)) - Number(Boolean(a.shareToken)) ||
        signatures.get(b.id)!.length - signatures.get(a.id)!.length ||
        a.createdAt - b.createdAt ||
        (a.id < b.id ? -1 : 1),
    );

    const kept: { set: StudySet; original: StudySet }[] = [];
    for (const candidate of ordered) {
      const mine = signatures.get(candidate.id)!;
      const target = kept.find(({ set, original }) => {
        if (candidate.shareToken) return false;
        const theirs = signatures.get(original.id)!;
        const fromSharing =
          hasSharedCopySuffix(candidate.title) || hasSharedCopySuffix(original.title);
        if (fromSharing) return contains(theirs, mine) || contains(mine, theirs);
        return (
          mine.length > 0 &&
          mine.length === theirs.length &&
          contains(theirs, mine) &&
          set.folderId === candidate.folderId
        );
      });

      if (!target) {
        kept.push({ set: candidate, original: candidate });
        continue;
      }

      const theirs = signatures.get(target.original.id)!;
      let merged = target.set;
      if (!contains(theirs, mine)) {
        merged = applyContent(merged, { ...merged, cards: candidate.cards });
        signatures.set(target.original.id, mine);
      }
      merged = mergeProgress(merged, candidate);
      if (!merged.folderId && candidate.folderId) {
        merged = { ...merged, folderId: candidate.folderId };
      }
      target.set = merged;
      removals.push({ id: candidate.id, keptId: target.original.id });
    }

    for (const { set, original } of kept) {
      const title = hasSharedCopySuffix(set.title)
        ? stripSharedCopySuffix(set.title) || 'Untitled Set'
        : set.title;
      if (set !== original || title !== original.title) updates.push({ ...set, title });
    }
  }

  return { updates, removals };
}

/** Sets that share a name but not their cards. Only the user can say which
 *  one to keep, so these are shown for review instead of being merged. */
export function findSameNameSets(sets: StudySet[]): StudySet[][] {
  const groups = new Map<string, StudySet[]>();
  for (const set of sets) {
    if (!set.cards.some((c) => c.term || c.definition || c.imageData)) continue;
    const key = titleKey(set.title);
    groups.set(key, [...(groups.get(key) ?? []), set]);
  }
  return [...groups.values()].filter((g) => g.length > 1);
}
