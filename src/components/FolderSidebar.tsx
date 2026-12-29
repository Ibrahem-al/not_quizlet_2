import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ChevronDown, ChevronRight, Folder, Layers, Plus } from 'lucide-react';
import type { Folder as FolderType } from '@/types';
import { useFolderStore } from '@/stores/useFolderStore';
import { flattenFolders, folderPlaces } from '@/lib/folderTree';
import { createFolder } from '@/lib/libraryActions';
import { NewFolderForm } from '@/components/NewFolderForm';
import { FOLDER_COLORS } from '@/lib/utils';

const rowClass =
  'flex-1 min-w-0 flex items-center gap-2 px-2 py-1.5 text-sm rounded-md cursor-pointer transition-colors';
const rowStyle = { border: 'none', fontFamily: 'var(--font-sans)' };

/** Folder tree beside the library on wide screens. */
function FolderSidebar() {
  const navigate = useNavigate();
  const folders = useFolderStore((s) => s.folders);
  const [openIds, setOpenIds] = useState<Set<string>>(new Set());
  const [isCreating, setIsCreating] = useState(false);

  const { rows, parents } = useMemo(() => {
    const places = folderPlaces(folders);
    const visible = (folder: FolderType): boolean => {
      const place = places.get(folder.id);
      return !place || (openIds.has(place) && visible(folders.find((f) => f.id === place)!));
    };
    return {
      rows: flattenFolders(folders).filter(({ folder }) => visible(folder)),
      parents: new Set(places.values()),
    };
  }, [folders, openIds]);

  const toggle = (id: string) =>
    setOpenIds((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  return (
    <aside
      className="flex flex-col h-full"
      style={{
        width: 'min(15rem, 35vw)',
        minWidth: 'min(15rem, 35vw)',
        borderRight: '1px solid var(--color-border)',
        background: 'var(--color-bg)',
        padding: '0.75rem 0.5rem',
      }}
    >
      <p
        className="text-xs font-semibold uppercase tracking-wider px-2 mb-2"
        style={{ color: 'var(--color-text-tertiary)' }}
      >
        Folders
      </p>
      <div
        className={`${rowClass} flex-none mb-2 cursor-default`}
        style={{ background: 'var(--color-primary-light)', color: 'var(--color-primary)' }}
        aria-current="page"
      >
        <Layers size={16} className="flex-shrink-0" />
        <span>All Sets</span>
      </div>

      <div className="flex-1 overflow-y-auto">
        {rows.map(({ folder, depth }) => {
          const open = openIds.has(folder.id);
          return (
            <div key={folder.id} className="flex items-center" style={{ paddingInlineStart: `${Math.min(depth, 6) * 0.75}rem` }}>
              {parents.has(folder.id) ? (
                <button
                  type="button"
                  onClick={() => toggle(folder.id)}
                  aria-expanded={open}
                  aria-label={`${open ? 'Hide' : 'Show'} folders in ${folder.name}`}
                  className="flex-shrink-0 w-6 h-8 flex items-center justify-center rounded-md cursor-pointer hover:bg-[var(--color-muted)]"
                  style={{ ...rowStyle, color: 'var(--color-text-secondary)' }}
                >
                  {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                </button>
              ) : (
                <span className="flex-shrink-0 w-6" />
              )}
              <button
                type="button"
                onClick={() => navigate(`/folders/${folder.id}`)}
                className={`${rowClass} hover:bg-[var(--color-muted)]`}
                style={{ ...rowStyle, color: 'var(--color-text-secondary)' }}
                title={folder.name}
              >
                <Folder size={16} style={{ color: FOLDER_COLORS[folder.color] }} className="flex-shrink-0" />
                <span className="truncate"><bdi>{folder.name}</bdi></span>
              </button>
            </div>
          );
        })}
      </div>

      <div className="mt-2 pt-2" style={{ borderTop: '1px solid var(--color-border)' }}>
        {isCreating ? (
          <NewFolderForm
            onCreate={async (name, color) => {
              await createFolder(name, color, undefined);
              setIsCreating(false);
            }}
            onCancel={() => setIsCreating(false)}
          />
        ) : (
          <button
            type="button"
            onClick={() => setIsCreating(true)}
            className="w-full flex items-center justify-center gap-1.5 py-1.5 text-sm font-medium rounded-md cursor-pointer transition-colors hover:bg-[var(--color-muted)]"
            style={{
              color: 'var(--color-text-tertiary)',
              border: '1px dashed var(--color-border)',
              borderRadius: 'var(--radius-md)',
              fontFamily: 'var(--font-sans)',
            }}
          >
            <Plus size={14} />
            New Folder
          </button>
        )}
      </div>
    </aside>
  );
}

export default FolderSidebar;
