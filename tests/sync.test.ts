import { beforeEach, describe, expect, it, vi } from 'vitest';
import { contentOf } from '@/lib/setMerge';
import { FakeCloud } from './fakeCloud';
import { card, makeFolder, makeSet, openDevice, reviewed, setRow, type Device } from './helpers';

const U = 'user-1';
let cloud: FakeCloud;
let a: Device;
const signedIn = async () => {
  const d = await openDevice(cloud);
  await d.signIn(U);
  return d;
};
const edit = (d: Device, id: string, change: (s: ReturnType<typeof makeSet>) => ReturnType<typeof makeSet>) => {
  const s = d.set(id)!;
  return d.store.saveEdits(id, contentOf(s), contentOf(change(s)));
};
const retitle = (title: string) => (s: ReturnType<typeof makeSet>) => ({ ...s, title });

beforeEach(async () => {
  cloud = new FakeCloud();
  localStorage.clear();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  a = await signedIn();
});

describe('saving', () => {
  it('uploads new sets and edits, and shows them on another device', async () => {
    await a.store.addSet(makeSet('s1'));
    await a.sync();
    expect(cloud.row('s1')).toMatchObject({ user_id: U, title: 'Set s1' });
    const b = await signedIn();
    await b.sync();
    await edit(b, 's1', retitle('From B'));
    await b.sync();
    await a.sync();
    expect(a.set('s1')!.title).toBe('From B');
    expect(a.status()).toMatchObject({ state: 'idle', pending: 0, lastError: null });
  });
  it('merges edits made on two devices at the same time', async () => {
    await a.store.addSet(makeSet('s1'));
    await a.sync();
    const b = await signedIn();
    await b.sync();
    await edit(a, 's1', (s) => ({ ...s, cards: [...s.cards, card('from-a')] }));
    await edit(b, 's1', (s) => ({ ...s, cards: [...s.cards, card('from-b')], title: 'B title' }));
    await a.sync();
    await b.sync();
    await a.sync();
    for (const d of [a, b]) {
      expect(d.set('s1')!.title).toBe('B title');
      expect(d.set('s1')!.cards.map((c) => c.id).sort()).toEqual(['a', 'b', 'from-a', 'from-b']);
    }
  });
  it('keeps an edit made elsewhere when this device only studied', async () => {
    await a.store.addSet(makeSet('s1'));
    await a.sync();
    const b = await signedIn();
    await b.sync();
    await edit(b, 's1', retitle('Edited'));
    await b.sync();
    const s = a.set('s1')!;
    await a.store.updateSet({ ...s, cards: s.cards.map((c) => reviewed(c, 50)), updatedAt: Date.now() + 60_000 }, { background: true });
    await a.sync();
    expect(cloud.row('s1')).toMatchObject({ title: 'Edited' });
    expect((cloud.row('s1')!.cards as { repetition: number }[])[0].repetition).toBe(1);
  });
  it('an edit made while a save is uploading is saved too', async () => {
    await a.store.addSet(makeSet('s1'));
    let once = true;
    cloud.hook = async (op) => {
      if (op !== 'insert' || !once) return;
      once = false;
      await edit(a, 's1', retitle('Later'));
    };
    await a.sync();
    expect(cloud.row('s1')!.title).toBe('Later');
  });
  it('survives being offline, losing an answer and restarting', async () => {
    cloud.offline = true;
    await a.store.addSet(makeSet('s1'));
    await expect(a.engine.syncNow('set', 's1')).rejects.toThrow();
    cloud.offline = false;
    cloud.loseNextAnswer = true;
    await expect(a.engine.syncNow('set', 's1')).rejects.toThrow();
    a.engine.resetSyncQueue();
    const restarted = await openDevice(cloud, a);
    await restarted.signIn(U);
    await restarted.sync();
    expect(cloud.rows()).toHaveLength(1);
    expect(restarted.status().state).toBe('idle');
  });
  it('works with a clock that is behind', async () => {
    cloud.tables.study_sets.set('s1', setRow(makeSet('s1', { updatedAt: Date.now() + 9e8 }), U));
    await a.sync();
    await edit(a, 's1', retitle('Slow clock'));
    await a.sync();
    expect(cloud.row('s1')!.title).toBe('Slow clock');
  });
  it('loads libraries larger than one response', async () => {
    for (let i = 0; i < 1203; i += 1) cloud.tables.study_sets.set(`s${i}`, setRow(makeSet(`s${i}`), U));
    await a.pull();
    await a.pull();
    expect(a.store.sets).toHaveLength(1203);
  });
});

describe('deleting', () => {
  it('stays deleted on every device', async () => {
    await a.store.addSet(makeSet('s1'));
    await a.sync();
    const b = await signedIn();
    await b.sync();
    await a.store.removeSet('s1');
    await a.sync();
    await b.sync();
    await a.sync();
    expect(cloud.rows()).toHaveLength(0);
    expect(a.set('s1') ?? b.set('s1')).toBeUndefined();
    expect((await b.dbm.getRecovery())[0].reason).toBe('deleted-elsewhere');
  });
  it('is not undone by an upload already on its way, or by being offline', async () => {
    await a.store.addSet(makeSet('s1'));
    cloud.hook = async (op) => {
      if (op === 'insert') { cloud.hook = null; await a.store.removeSet('s1'); }
    };
    await a.sync();
    expect(cloud.rows()).toHaveLength(0);
    await a.store.addSet(makeSet('s2'));
    await a.sync();
    cloud.offline = true;
    await a.store.removeSet('s2');
    await a.pull();
    cloud.offline = false;
    const restarted = await openDevice(cloud, a);
    await restarted.signIn(U);
    await restarted.sync();
    expect(cloud.rows()).toHaveLength(0);
    expect(restarted.store.sets).toHaveLength(0);
  });
  it('an expired session never looks like an empty library', async () => {
    await a.store.addSet(makeSet('s1'));
    await a.sync();
    cloud.sessionUser = null;
    await a.pull();
    expect(a.set('s1')).toBeDefined();
    await a.store.removeSet('s1');
    await a.engine.drainSyncQueue();
    expect(cloud.rows()).toHaveLength(1);
    cloud.sessionUser = U;
    await a.sync();
    expect(cloud.rows()).toHaveLength(0);
  });
  it('double-checks with the server before removing sets that vanished', async () => {
    await a.store.addSet(makeSet('s1'));
    await a.sync();
    cloud.tables.study_sets.clear();
    cloud.serverRejectsSession = true;
    await a.pull();
    expect(a.set('s1')).toBeDefined();
  });
});

describe('sharing', () => {
  it('never copies or renames, and gives the same link every time', async () => {
    await a.store.addSet(makeSet('s1', { title: 'Unit 1' }));
    const first = await a.sharing.shareSet('s1');
    expect(first.id).toBe('s1');
    expect(a.set('s1')).toMatchObject({ title: 'Unit 1', shareToken: first.token });
    const b = await signedIn();
    await b.sync();
    expect((await b.sharing.shareSet('s1')).token).toBe(first.token);
    await edit(a, 's1', retitle('Unit 1b'));
    await a.sync();
    expect(cloud.row('s1')).toMatchObject({ title: 'Unit 1b', share_token: first.token });
    expect(cloud.rows()).toHaveLength(1);
    await a.sharing.unshareSet('s1');
    await b.sync();
    await a.sync();
    expect(b.set('s1')!.shareToken).toBeUndefined();
    expect(cloud.row('s1')!.share_token).toBeNull();
  });
  it('a set left behind by another account is moved in, not duplicated', async () => {
    cloud.tables.study_sets.set('old', setRow(makeSet('old', { title: 'Mine' }), 'someone-else'));
    await a.db.sets.put(makeSet('old', { title: 'Mine' }));
    await a.store.reloadLocal();
    await a.sync();
    expect(a.status().state).toBe('idle');
    expect(cloud.rows()).toHaveLength(1);
    const { id, token } = await a.sharing.shareSet('old');
    expect(a.store.sets.map((s) => [s.id, s.title, s.shareToken])).toEqual([[id, 'Mine', token]]);
    expect(await a.engine.resolveSetId('old')).toBe(id);
    expect(cloud.row('old')!.user_id).toBe('someone-else');
  });
  it('shares a folder with nested folders and sets', async () => {
    await a.folders.addFolder(makeFolder('p'));
    await a.folders.addFolder(makeFolder('c', { parentFolderId: 'p' }));
    await a.store.addSet(makeSet('s1', { folderId: 'c' }));
    const r = await a.sharing.shareFolder('p', ['c'], a.store.sets);
    expect(r.failed).toEqual([]);
    expect(cloud.row('p', 'folders')!.share_token).toBe(r.token);
    expect(cloud.row('c', 'folders')!.parent_folder_id).toBe('p');
    expect(cloud.row('s1')!.folder_id).toBe('c');
  });
  it('tells a broken connection apart from a dead link', async () => {
    const token = crypto.randomUUID();
    expect(await a.cloudSync.fetchSharedSet(token)).toBeNull();
    cloud.offline = true;
    await expect(a.cloudSync.fetchSharedSet(token)).rejects.toThrow();
  });
});

describe('accounts on one device', () => {
  it('never shows or uploads one person\'s sets to another', async () => {
    await a.store.addSet(makeSet('s1'));
    await a.sync();
    await a.signIn('user-2');
    expect(a.store.sets).toHaveLength(0);
    await a.sync();
    expect(cloud.rows().every((r) => r.user_id === U)).toBe(true);
    expect(a.status().state).toBe('idle');
    await a.signIn(U);
    expect(a.store.sets).toHaveLength(1);
  });
});

describe('cleaning up what the old version left', () => {
  const put = (s: ReturnType<typeof makeSet>) => cloud.tables.study_sets.set(s.id, setRow(s, U));
  it('removes the suffix and the duplicate everywhere, and the link keeps working', async () => {
    const token = crypto.randomUUID();
    put(makeSet('o', { title: 'Unit 1' }));
    put(makeSet('c', { title: 'Unit 1 (Shared copy)', shareToken: token }));
    const b = await signedIn();
    await b.pull();
    await a.sync();
    await b.sync();
    await a.sync();
    expect(cloud.rows().map((r) => [r.id, r.title, r.share_token])).toEqual([['c', 'Unit 1', token]]);
    for (const d of [a, b]) expect(d.store.sets.map((s) => s.title)).toEqual(['Unit 1']);
    expect((await a.cloudSync.fetchSharedSet(token))!.title).toBe('Unit 1');
    // The device that tidied up keeps a copy to restore from. The other one
    // may never have downloaded the duplicate at all.
    const removed = [...(await a.dbm.getRecovery()), ...(await b.dbm.getRecovery())];
    expect(removed.some((r) => r.setId === 'o' && r.reason === 'duplicate')).toBe(true);
  });
  it('drops hidden leftovers and never touches sets whose cards differ', async () => {
    await a.db.sets.put(makeSet('h', { title: 'Unit 1', hiddenReason: 'legacy-share-replaced', replacedBySetId: 'c' }));
    put(makeSet('c', { title: 'Unit 1 (Shared copy)', shareToken: crypto.randomUUID() }));
    put(makeSet('d', { title: 'Unit 1', cards: [card('different')] }));
    await a.sync();
    expect(a.store.sets.map((s) => s.id).sort()).toEqual(['c', 'd']);
    expect(a.store.sets.every((s) => s.title === 'Unit 1')).toBe(true);
    expect(await a.db.sets.get('h')).toBeUndefined();
  });
  it('does not delete the duplicate if the kept set could not be saved', async () => {
    put(makeSet('o', { title: 'Unit 1' }));
    put(makeSet('c', { title: 'Unit 1 (Shared copy)', shareToken: crypto.randomUUID() }));
    cloud.hook = (op) => { if (op === 'update') cloud.offline = true; };
    await a.pull();
    expect(cloud.rows()).toHaveLength(2);
    cloud.hook = null;
    cloud.offline = false;
    await a.sync();
    expect(cloud.rows()).toHaveLength(1);
  });
  it('opens an existing library from the old version without losing or re-uploading anything', async () => {
    const s = makeSet('s1', { userId: U });
    put(s);
    await a.db.sets.bulkPut([s, makeSet('local-only', { title: 'Never uploaded' })]);
    localStorage.setItem('sf_pending_set_deletes', JSON.stringify(['gone']));
    put(makeSet('gone'));
    cloud.log = [];
    await a.sync();
    expect(cloud.rows().map((r) => r.id).sort()).toEqual(['local-only', 's1']);
    expect(cloud.log.filter((l) => l.startsWith('update')).length).toBe(0);
  });
});

describe('folders', () => {
  it('deleting a parent keeps its children, on both devices', async () => {
    await a.folders.addFolder(makeFolder('p'));
    await a.folders.addFolder(makeFolder('c', { parentFolderId: 'p' }));
    await a.sync();
    const b = await signedIn();
    await b.sync();
    await a.library.deleteFolder('p', false);
    await a.sync();
    await b.sync();
    expect(b.folders.folders.map((f) => [f.id, f.parentFolderId])).toEqual([['c', undefined]]);
    expect(cloud.rows('folders')).toHaveLength(1);
  });
});

describe('the library as a file system', () => {
  it('numbers a name that is taken, says so, and only within one place', async () => {
    const bio = await a.library.createFolder('Biology', 'blue', undefined);
    const first = await a.library.createSet('Cells', undefined);
    expect(a.told()).toEqual([]);
    const second = await a.library.createSet('cells ', undefined);
    expect(a.told()).toEqual(['cells (2)']);
    const inside = await a.library.createSet('Cells', bio);
    await a.library.createFolder('Cells', 'blue', bio);
    expect(a.told()).toEqual([]);
    await a.library.moveItem('set', inside, undefined);
    expect(a.told()).toEqual(['Cells (3)']);
    await a.library.renameItem('set', second, 'CELLS');
    expect(a.told()).toEqual(['CELLS (2)']);
    // Its own name is not in the way, and letter case can be changed.
    await a.library.renameItem('set', first, 'CELLS');
    expect(a.told()).toEqual([]);
    await a.sync();
    expect(cloud.rows().map((r) => r.title).sort()).toEqual(['CELLS', 'CELLS (2)', 'Cells (3)']);
  });
  it('moves sets and folders in, out and between folders on every device', async () => {
    const [x, y] = [await a.library.createFolder('X', 'blue', undefined), await a.library.createFolder('Y', 'red', undefined)];
    const inner = await a.library.createFolder('Inner', 'blue', x);
    const set = await a.library.createSet('S', inner);
    await a.library.moveItem('folder', inner, y);
    await a.library.moveItem('folder', y, inner); // into its own subfolder: refused
    await a.library.moveItem('folder', y, y);
    await a.sync();
    const b = await signedIn();
    await b.sync();
    expect([b.folder(inner)!.parentFolderId, b.folder(y)!.parentFolderId, b.set(set)!.folderId]).toEqual([y, undefined, inner]);
    await b.library.moveItem('set', set, x);
    await b.library.moveItem('folder', inner, undefined);
    await b.sync();
    await a.sync();
    expect([a.set(set)!.folderId, a.folder(inner)!.parentFolderId]).toEqual([x, undefined]);
    await a.library.moveItem('set', set, undefined);
    await a.sync();
    expect(cloud.row(set)!.folder_id).toBeNull();
  });
  it('deletes a folder with or without what is inside', async () => {
    const top = await a.library.createFolder('Top', 'blue', undefined);
    const sub = await a.library.createFolder('Top', 'blue', top);
    const deep = await a.library.createFolder('Deep', 'blue', sub);
    await a.library.createSet('One', undefined);
    const one = await a.library.createSet('One', top);
    const two = await a.library.createSet('Two', deep);
    await a.library.deleteFolder(top, false);
    // The folder's own name is free again; the set's name was taken outside.
    expect(a.told()).toEqual(['One (2)']);
    expect([a.set(one)!.folderId, a.folder(sub)!.name, a.folder(sub)!.parentFolderId]).toEqual([undefined, 'Top', undefined]);
    expect(a.set(two)!.folderId).toBe(deep);
    await a.library.deleteFolder(sub, true);
    await a.sync();
    expect(cloud.rows('folders')).toHaveLength(0);
    expect(cloud.rows().map((r) => r.title).sort()).toEqual(['One', 'One (2)']);
  });
  it('never sends folders that contain each other', async () => {
    const [x, y] = [await a.library.createFolder('X', 'blue', undefined), await a.library.createFolder('Y', 'red', undefined)];
    await a.sync();
    const b = await signedIn();
    await b.sync();
    await a.library.moveItem('folder', x, y);
    await b.library.moveItem('folder', y, x);
    await a.sync();
    await b.sync();
    await a.sync();
    const parents = [cloud.row(x, 'folders')!.parent_folder_id, cloud.row(y, 'folders')!.parent_folder_id];
    expect(parents.filter(Boolean)).toHaveLength(1);
    expect(a.folders.folders.map((f) => f.parentFolderId ?? null).sort()).toEqual([...parents].sort());
  });
  it('sends unsent work after a restart even if the first contact fails', async () => {
    await a.store.addSet(makeSet('s1', { userId: U }));
    a.engine.resetSyncQueue(); // the app was closed before it could send
    await a.engine.queueUnsent(U);
    expect(a.status().pending).toBe(1);
    await a.engine.drainSyncQueue();
    expect(cloud.row('s1')!.title).toBe('Set s1');
    await a.engine.queueUnsent(U);
    expect(a.status().pending).toBe(0);
  });
});

describe('same-millisecond saves', () => {
  it('are still recognised as two different edits', async () => {
    await a.store.addSet(makeSet('s1'));
    await a.sync();
    const b = await signedIn();
    await b.sync();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 5000);
    await edit(a, 's1', (s) => ({ ...s, description: 'from A' }));
    await edit(b, 's1', retitle('from B'));
    clock.mockRestore();
    await a.sync();
    await b.sync();
    await a.sync();
    for (const d of [a, b]) expect(d.set('s1')).toMatchObject({ title: 'from B', description: 'from A' });
  });
});

describe('closing the page right after typing', () => {
  it('folds the draft in at the next start, once', async () => {
    await a.store.addSet(makeSet('s1'));
    await a.sync();
    const base = contentOf(a.set('s1')!);
    localStorage.setItem('sf_draft:s1', JSON.stringify({ id: 's1', base, edited: { ...base, cards: [...base.cards, card('late')] } }));
    Object.defineProperty(localStorage, 'sf_draft:s1', { value: 1, enumerable: true, configurable: true });
    const restarted = await openDevice(cloud, a);
    await restarted.signIn(U);
    await restarted.sync();
    expect((cloud.row('s1')!.cards as { id: string }[]).map((c) => c.id)).toEqual(['a', 'b', 'late']);
    expect(localStorage.getItem('sf_draft:s1')).toBeNull();
  });
});
