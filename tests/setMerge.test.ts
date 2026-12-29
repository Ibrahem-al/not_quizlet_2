import { describe, expect, it } from 'vitest';
import { applyContent, contentOf, findSameNameSets, mergeContent, mergeProgress, planCleanup, reconcileSet, stripSharedCopySuffix } from '@/lib/setMerge';
import { card, makeSet, reviewed } from './helpers';

const base = makeSet('s', { cards: [card('a'), card('b'), card('c')] });
const withCards = (cards: ReturnType<typeof card>[], extra = {}) => ({ ...base, ...extra, cards });

describe('mergeContent', () => {
  it('keeps edits from both sides', () => {
    const mine = withCards([card('a', 'A2'), card('b'), card('c'), card('new1')]);
    const theirs = withCards([card('a'), card('b', 'b', 'B def 2'), card('c'), card('new2')], { title: 'Renamed' });
    const { content, clashed } = mergeContent(base, mine, theirs);
    expect(clashed).toBe(false);
    expect(content.title).toBe('Renamed');
    expect(content.cards.map((c) => c.id).sort()).toEqual(['a', 'b', 'c', 'new1', 'new2']);
    expect(content.cards.find((c) => c.id === 'a')!.term).toBe('A2');
    expect(content.cards.find((c) => c.id === 'b')!.definition).toBe('B def 2');
  });
  it('applies deletes from either side but not over an edit', () => {
    const mine = withCards([card('b'), card('c')]);
    const theirs = withCards([card('a'), card('b')]);
    expect(mergeContent(base, mine, theirs).content.cards.map((c) => c.id)).toEqual(['b']);
    const edited = withCards([card('a', 'edited'), card('b'), card('c')]);
    const r = mergeContent(base, edited, withCards([card('b'), card('c')]));
    expect(r.content.cards.map((c) => c.id)).toContain('a');
    expect(r.clashed).toBe(true);
  });
  it('keeps mine and reports when both change the same text', () => {
    const r = mergeContent(base, withCards([card('a', 'X'), card('b'), card('c')]), withCards([card('a', 'Y'), card('b'), card('c')]));
    expect(r.content.cards[0].term).toBe('X');
    expect(r.clashed).toBe(true);
  });
  it('keeps my order when I reordered, theirs when they did', () => {
    const order = (ids: string) => withCards([...ids].map((i) => card(i)));
    expect(mergeContent(base, order('cba'), { ...order('abc'), title: 't' }).content.cards.map((c) => c.id).join('')).toBe('cba');
    expect(mergeContent(base, { ...order('abc'), title: 't' }, order('bca')).content.cards.map((c) => c.id).join('')).toBe('bca');
  });
  it('merges a folder move with a card edit', () => {
    const r = mergeContent(base, withCards([card('a', 'A2'), card('b'), card('c')]), { ...base, folderId: 'f' });
    expect(r.content.folderId).toBe('f');
    expect(r.content.cards[0].term).toBe('A2');
  });
});

describe('progress', () => {
  it('takes the most recent review per card and never the text', () => {
    const a = withCards([reviewed(card('a'), 5), card('b')]);
    const b = withCards([card('a', 'other text'), reviewed(card('b'), 9)]);
    const m = mergeProgress(a, b);
    expect(m.cards[0].term).toBe('a');
    expect(m.cards.map((c) => c.history.length)).toEqual([1, 1]);
    expect(mergeProgress(m, b)).toBe(m);
  });
  it('applyContent keeps stored progress', () => {
    const current = withCards([reviewed(card('a'), 5)]);
    expect(applyContent(current, contentOf(withCards([card('a', 'new')]))).cards[0]).toMatchObject({ term: 'new', repetition: 1 });
  });
});

describe('reconcileSet', () => {
  it('studying here never overwrites an edit made elsewhere', () => {
    const local = { ...withCards([reviewed(card('a'), 5)]), updatedAt: 9999 };
    const cloud = { ...withCards([card('a', 'edited')]), updatedAt: 2000, userId: 'u' };
    const r = reconcileSet(local, { base: 1000, contentDirty: false }, cloud);
    expect(r.set.cards[0]).toMatchObject({ term: 'edited', repetition: 1 });
    expect(r.dirty).toBe(true);
  });
  it('without version info the newest edit wins and the other is kept aside', () => {
    const local = { ...withCards([card('a', 'old')]), updatedAt: 1500 };
    const cloud = { ...withCards([card('a', 'new')]), updatedAt: 2000 };
    const r = reconcileSet(local, { base: null, contentDirty: false }, cloud);
    expect(r.set.cards[0].term).toBe('new');
    expect(r.replaced).toBe(local);
  });
  it('the cloud decides the share link', () => {
    const local = { ...base, shareToken: 'old', updatedAt: 3000 };
    expect(reconcileSet(local, { base: 1000, contentDirty: true }, { ...base, shareToken: undefined }).set.shareToken).toBeUndefined();
  });
});

describe('planCleanup', () => {
  const title = 'Unit 1';
  const copy = (id: string, extra = {}) => makeSet(id, { title: `${title} (Shared copy)`, shareToken: `t-${id}`, ...extra });
  it('strips every form of the suffix', () => {
    expect(stripSharedCopySuffix('A (Shared copy) (shared copy) ')).toBe('A');
    expect(stripSharedCopySuffix('(Shared copy) of A')).toBe('(Shared copy) of A');
  });
  it('folds an original into the shared copy, keeping the link, folder and progress', () => {
    const original = makeSet('o', { title, folderId: 'f', cards: [reviewed(card('a'), 5), card('b')] });
    const plan = planCleanup([original, copy('c')]);
    expect(plan.removals).toEqual([{ id: 'o', keptId: 'c' }]);
    expect(plan.updates).toHaveLength(1);
    expect(plan.updates[0]).toMatchObject({ id: 'c', title, folderId: 'f', shareToken: 't-c' });
    expect(plan.updates[0].cards[0].repetition).toBe(1);
  });
  it('keeps the fuller card list', () => {
    const plan = planCleanup([makeSet('o', { title, cards: [card('a'), card('b'), card('z')] }), copy('c')]);
    expect(plan.updates[0].cards).toHaveLength(3);
    expect(plan.removals).toEqual([{ id: 'o', keptId: 'c' }]);
  });
  it('never removes a set with different cards or its own link', () => {
    const different = planCleanup([makeSet('o', { title, cards: [card('q')] }), copy('c')]);
    expect(different.removals).toEqual([]);
    expect(different.updates.map((s) => s.title)).toEqual([title]);
    expect(planCleanup([copy('c'), copy('d')]).removals).toEqual([]);
  });
  it('leaves ordinary sets alone unless they are exact twins in one folder', () => {
    expect(planCleanup([makeSet('1', { title }), makeSet('2', { title: 'Other' })])).toEqual({ updates: [], removals: [] });
    expect(planCleanup([makeSet('1', { title }), makeSet('2', { title, folderId: 'f' })]).removals).toEqual([]);
    expect(planCleanup([makeSet('1', { title, cards: [] }), makeSet('2', { title, cards: [] })]).removals).toEqual([]);
    expect(planCleanup([makeSet('1', { title }), makeSet('2', { title })]).removals).toHaveLength(1);
  });
  it('is the same on every device, and empty the second time', () => {
    const sets = [makeSet('o', { title }), copy('c'), makeSet('p', { title })];
    const plan = planCleanup(sets);
    expect(planCleanup([...sets].reverse())).toEqual(plan);
    expect(planCleanup(plan.updates)).toEqual({ updates: [], removals: [] });
  });
  it('offers same-name sets with different cards for review', () => {
    expect(findSameNameSets([makeSet('1', { title }), makeSet('2', { title, cards: [card('q')] }), makeSet('3')])).toHaveLength(1);
  });
});
