import { describe, expect, it } from 'vitest';
import { findSameNames, flattenFolders, folderPath, foldersBelow, foldersIn, freeName } from '@/lib/folderTree';
import { searchLibrary } from '@/lib/search';
import { card, makeFolder as F, makeSet as S } from './helpers';

const ids = (items: { id: string }[]) => items.map((i) => i.id).join();

describe('names', () => {
  it('adds the next free number only when the name is taken', () => {
    expect(freeName(' Biology ', ['Math'])).toBe('Biology');
    expect(freeName('biology', ['Biology'])).toBe('biology (2)');
    expect(freeName('Biology', ['Biology', 'BIOLOGY  (2)', 'Biology (4)'])).toBe('Biology (3)');
    expect(freeName('Biology (2)', ['Biology', 'Biology (2)'])).toBe('Biology (3)');
    expect(freeName('Exam (2024)', ['Exam (2024)'])).toBe('Exam (2024) (2)');
    expect(freeName('علم الأحياء', ['علم الأحياء'])).toBe('علم الأحياء (2)');
    expect(freeName('(2)', ['(2)'])).toBe('(2) (2)');
  });
  it('finds same names only within one place, oldest first', () => {
    const sets = [S('b', { title: 'X', createdAt: 5 }), S('a', { title: 'x ', createdAt: 2 }), S('c', { title: 'X', folderId: 'f' }), S('d', { title: 'X', folderId: 'gone', createdAt: 9 })];
    expect(findSameNames(sets, [F('f'), F('g', { name: 'F' }), F('h', { name: 'f', parentFolderId: 'f' })])).toEqual([
      { kind: 'set', ids: ['a', 'b', 'd'] },
      { kind: 'folder', ids: ['f', 'g'] },
    ]);
  });
});

describe('folder tree', () => {
  const tree = [F('a'), F('b', { parentFolderId: 'a' }), F('c', { parentFolderId: 'b' }), F('lost', { parentFolderId: 'gone' })];
  it('knows paths, contents and depth', () => {
    expect(ids(folderPath('c', tree))).toBe('a,b,c');
    expect(foldersBelow('a', tree)).toEqual(['b', 'c']);
    expect(ids(foldersIn(undefined, tree))).toBe('a,lost');
    expect(flattenFolders(tree).map((r) => r.depth)).toEqual([0, 1, 2, 0]);
  });
  it('keeps folders reachable when two were moved into each other', () => {
    const loop = [F('x', { parentFolderId: 'y' }), F('y', { parentFolderId: 'x' }), F('z', { parentFolderId: 'y' })];
    expect(flattenFolders(loop).map((r) => r.folder.id)).toEqual(['x', 'y', 'z']);
    expect(foldersBelow('x', loop)).toEqual(['y', 'z']);
    expect(ids(folderPath('z', loop))).toBe('x,y,z');
  });
});

describe('search', () => {
  const folders = [F('sci', { name: 'Science' }), F('bio', { name: 'Biology', parentFolderId: 'sci' })];
  const sets = [
    S('cells', { title: 'Cell parts', folderId: 'bio', cards: [card('1', '<p>Mito<b>chondria</b></p>', '<p>Makes&nbsp;energy for the cell</p>')] }),
    S('verbs', { title: 'Café verbs', tags: ['french'], cards: [card('1', '<p>aller</p>', '<p>to go</p>')] }),
    S('arabic', { title: 'مُفْرَدَات', cards: [card('1', '<p>المَدرسة</p>', '<p>school</p>'), card('2', '<p>أحمد</p>', '<p>a name</p>')] }),
    S('chem', { title: 'Biology and chemistry', folderId: 'sci', cards: [] }),
  ];
  const find = (q: string, within?: string) => {
    const r = searchLibrary(q, sets, folders, within);
    return [...r.folders.map((f) => `/${f.id}`), ...r.sets.map((s) => s.set.id)].join();
  };
  it('looks in titles, tags, both sides of cards and folder names', () => {
    expect(find('CELL')).toBe('cells');
    expect(find('french')).toBe('verbs');
    expect(find('makes energy')).toBe('cells');
    expect(find('to go')).toBe('verbs');
    expect(find('biology')).toBe('/bio,chem');
    expect(searchLibrary('energy', sets, folders).sets[0].card?.definition).toBe('Makes energy for the cell');
  });
  it('needs every word, in any order, and never matches card markup', () => {
    expect(find('parts energy')).toBe('cells');
    expect(find('chemistry biology')).toBe('chem');
    expect(find('cell french')).toBe('');
    expect(find('nbsp')).toBe('');
    expect(find('   ')).toBe('');
  });
  it('ignores accents, vowel marks and letter variants', () => {
    expect(find('cafe')).toBe('verbs');
    expect(find('مفردات')).toBe('arabic');
    expect(find('مدرسه')).toBe('arabic');
    expect(find('احمد')).toBe('arabic');
  });
  it('forgives small typing mistakes only when nothing matches exactly', () => {
    expect(find('chemsitry')).toBe('chem');
    expect(find('bioligy')).toBe('/bio,chem');
    expect(find('zzzz')).toBe('');
  });
  it('searches a folder together with its subfolders', () => {
    expect(find('cell', 'sci')).toBe('cells');
    expect(find('biology', 'sci')).toBe('/bio,chem');
    expect(find('cafe', 'sci')).toBe('');
    expect(find('chemistry', 'bio')).toBe('');
  });
});
