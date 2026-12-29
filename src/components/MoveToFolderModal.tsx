import { useCallback, useMemo, useState } from 'react';
import { Check, Folder, FolderPlus, Home } from 'lucide-react';
import type { FolderColor } from '@/types';
import { useFolderStore } from '@/stores/useFolderStore';
import { useSetStore } from '@/stores/useSetStore';
import { useToastStore } from '@/stores/useToastStore';
import {
  flattenFolders,
  folderPath,
  folderPlaces,
  foldersBelow,
  placeOfSet,
  type ItemKind,
  type Place,
} from '@/lib/folderTree';
import { createFolder, moveItem } from '@/lib/libraryActions';
import { NewFolderForm } from '@/components/NewFolderForm';
import { Modal } from '@/components/ui/Modal';
import { FOLDER_COLORS } from '@/lib/utils';

interface MoveToFolderModalProps {
  isOpen: boolean;
  onClose: () => void;
  kind: ItemKind;
  id: string;
}

interface PlaceRowProps {
  icon: React.ReactNode;
  label: string;
  depth: number;
  current: boolean;
  disabled?: boolean;
  onSelect: () => void;
}

function PlaceRow({ icon, label, depth, current, disabled = false, onSelect }: PlaceRowProps) {
  return (
    <button
      type="button"
      onClick={onSelect}
      disabled={disabled}
      aria-current={current || undefined}
      className="w-full min-h-10 flex items-center gap-2 px-3 py-2 text-sm rounded-md transition-colors cursor-pointer enabled:hover:bg-[var(--color-muted)] disabled:cursor-not-allowed disabled:opacity-40"
      style={{
        // Deep folders stay readable on a phone.
        paddingInlineStart: `${0.75 + Math.min(depth, 6)}rem`,
        color: current ? 'var(--color-primary)' : 'var(--color-text)',
        background: current ? 'var(--color-primary-light)' : undefined,
        border: 'none',
        fontFamily: 'var(--font-sans)',
      }}
    >
      {icon}
      <span className="flex-1 min-w-0 truncate text-start">
        <bdi>{label}</bdi>
      </span>
      {current && <Check size={16} className="flex-shrink-0" />}
    </button>
  );
}

/** Choose where a set or folder goes: the top level or any folder. */
function MoveToFolderModal({ isOpen, onClose, kind, id }: MoveToFolderModalProps) {
  const folders = useFolderStore((s) => s.folders);
  const sets = useSetStore((s) => s.sets);
  const addToast = useToastStore((s) => s.addToast);
  const [isCreating, setIsCreating] = useState(false);
  const [busy, setBusy] = useState(false);

  const rows = useMemo(() => (isOpen ? flattenFolders(folders) : []), [isOpen, folders]);
  const { place, blocked } = useMemo(() => {
    if (kind === 'folder') {
      return {
        place: folderPlaces(folders).get(id),
        blocked: new Set([id, ...foldersBelow(id, folders)]),
      };
    }
    const set = sets.find((s) => s.id === id);
    return { place: set && placeOfSet(set, folders), blocked: new Set<string>() };
  }, [kind, id, folders, sets]);

  const close = useCallback(() => {
    setIsCreating(false);
    onClose();
  }, [onClose]);

  const moveTo = async (target: Place) => {
    if (busy) return;
    if (target === place) return close();
    setBusy(true);
    try {
      await moveItem(kind, id, target);
      const path = folderPath(target, useFolderStore.getState().folders);
      addToast('success', path.length ? `Moved to "${path.at(-1)!.name}".` : 'Moved to Home, outside any folder.');
      const shared = path.find((f) => f.shareToken);
      if (shared) {
        addToast('info', `"${shared.name}" is shared, so people with its link can now see this too.`, 7000);
      }
      close();
    } catch (error) {
      console.error('Could not move', error);
      addToast('error', 'That could not be moved. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  const createAndMove = async (name: string, color: FolderColor) => {
    await moveTo(await createFolder(name, color, place));
  };

  const current = folderPath(place, folders).at(-1);

  return (
    <Modal isOpen={isOpen} onClose={close} title={kind === 'folder' ? 'Move folder' : 'Move to Folder'} size="sm">
      <div className="max-h-[min(20rem,45dvh)] overflow-y-auto -mx-1.5" style={{ scrollbarWidth: 'thin' }}>
        <PlaceRow
          icon={<Home size={16} className="flex-shrink-0" />}
          label="Home (not in a folder)"
          depth={0}
          current={place === undefined}
          onSelect={() => void moveTo(undefined)}
        />
        {rows.map(({ folder, depth }) => (
          <PlaceRow
            key={folder.id}
            icon={<Folder size={16} className="flex-shrink-0" style={{ color: FOLDER_COLORS[folder.color] }} />}
            label={folder.name}
            depth={depth}
            current={place === folder.id}
            disabled={blocked.has(folder.id)}
            onSelect={() => void moveTo(folder.id)}
          />
        ))}
      </div>

      <div className="mt-3 pt-3" style={{ borderTop: '1px solid var(--color-border)' }}>
        {isCreating ? (
          <>
            {current && (
              <p className="text-xs mb-2 truncate" style={{ color: 'var(--color-text-tertiary)' }}>
                New folder inside <bdi>{current.name}</bdi>
              </p>
            )}
            <NewFolderForm
              submitLabel="Create & Move"
              onCreate={createAndMove}
              onCancel={() => setIsCreating(false)}
            />
          </>
        ) : (
          <button
            type="button"
            onClick={() => setIsCreating(true)}
            className="w-full min-h-10 flex items-center gap-2 px-3 py-2 text-sm rounded-md cursor-pointer transition-colors hover:bg-[var(--color-muted)]"
            style={{ color: 'var(--color-text-secondary)', border: 'none', fontFamily: 'var(--font-sans)' }}
          >
            <FolderPlus size={16} className="flex-shrink-0" />
            <span>New folder</span>
          </button>
        )}
      </div>
    </Modal>
  );
}

export default MoveToFolderModal;
