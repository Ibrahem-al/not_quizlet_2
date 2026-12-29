import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Copy, History } from 'lucide-react';
import type { Folder, StudySet } from '@/types';
import { getRecovery, type RecoveryEntry, type RecoveryReason } from '@/db';
import { isVisibleToActiveUser } from '@/lib/activeUser';
import { findSameNames, pathLabel, type SameNameGroup } from '@/lib/folderTree';
import { createSet, numberSameNames } from '@/lib/libraryActions';
import { useSetStore } from '@/stores/useSetStore';
import { useToastStore } from '@/stores/useToastStore';
import { Button } from '@/components/ui/Button';
import { Modal } from '@/components/ui/Modal';

const REASONS: Record<RecoveryReason, string> = {
  deleted: 'You deleted it',
  duplicate: 'Duplicate of a set you still have',
  conflict: 'Replaced by a newer edit',
  'deleted-elsewhere': 'Deleted on another device',
};

const cardLabel = (set: StudySet) => `${set.cards.length} card${set.cards.length === 1 ? '' : 's'}`;

/** Home page helpers: review items that share a name in one folder, and bring back sets
 *  that were removed on this device in the last 30 days. */
function LibraryCare({ sets, folders }: { sets: StudySet[]; folders: Folder[] }) {
  const navigate = useNavigate();
  const removeSet = useSetStore((s) => s.removeSet);
  const addToast = useToastStore((s) => s.addToast);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [recoveryOpen, setRecoveryOpen] = useState(false);
  const [recovery, setRecovery] = useState<RecoveryEntry[]>([]);

  const groups = useMemo(() => findSameNames(sets, folders), [sets, folders]);

  useEffect(() => {
    let active = true;
    void getRecovery().then((entries) => {
      if (active) setRecovery(entries.filter((e) => isVisibleToActiveUser(e.set.userId)));
    });
    return () => {
      active = false;
    };
  }, [sets]);

  const keepAll = async (group: SameNameGroup) => {
    setReviewOpen(false);
    await numberSameNames(group.kind, group.ids);
  };

  const restore = useCallback(
    async (entry: RecoveryEntry) => {
      // Back to its folder if that still exists, otherwise to the top level.
      const id = await createSet(entry.set.title, entry.set.folderId, {
        ...entry.set,
        shareToken: undefined,
        hiddenReason: undefined,
      });
      setRecoveryOpen(false);
      addToast('success', `"${entry.set.title}" is back in your library.`);
      navigate(`/sets/${id}`);
    },
    [addToast, navigate],
  );

  if (groups.length === 0 && recovery.length === 0) return null;

  const rowStyle = { border: '1px solid var(--color-border)', background: 'var(--color-surface)' };

  return (
    <div className="flex flex-wrap items-center gap-2 mb-4">
      {groups.length > 0 && (
        <Button
          variant="outline"
          size="sm"
          icon={<Copy size={16} />}
          onClick={() => setReviewOpen(true)}
        >
          {groups.length === 1
            ? 'A name is used more than once'
            : `${groups.length} names are used more than once`}
        </Button>
      )}
      {recovery.length > 0 && (
        <Button
          variant="ghost"
          size="sm"
          icon={<History size={16} />}
          onClick={() => setRecoveryOpen(true)}
        >
          Recently removed
        </Button>
      )}

      <Modal isOpen={reviewOpen} onClose={() => setReviewOpen(false)} title="Same name, same place">
        <div className="flex flex-col gap-5 max-h-[60vh] overflow-y-auto">
          {groups.length === 0 && (
            <p className="text-sm" style={{ color: 'var(--color-text-secondary)' }}>
              All done.
            </p>
          )}
          {groups.map((group) => (
            <div key={group.ids.join()} className="flex flex-col gap-2">
              {group.kind === 'set'
                ? sets
                    .filter((s) => group.ids.includes(s.id))
                    .map((set) => (
                      <div key={set.id} className="flex items-center gap-2 p-3 rounded-lg" style={rowStyle}>
                        <div className="flex-1 min-w-0">
                          <p className="font-medium truncate" style={{ color: 'var(--color-text)' }}>
                            <bdi>{set.title}</bdi>
                          </p>
                          <p className="text-xs" style={{ color: 'var(--color-text-secondary)' }}>
                            {cardLabel(set)}, edited {new Date(set.updatedAt).toLocaleDateString()}
                            {set.shareToken ? ', has a share link' : ''}
                          </p>
                        </div>
                        <Button variant="ghost" size="sm" onClick={() => navigate(`/sets/${set.id}`)}>
                          Open
                        </Button>
                        <Button variant="danger" size="sm" onClick={() => void removeSet(set.id)}>
                          Delete
                        </Button>
                      </div>
                    ))
                : folders
                    .filter((f) => group.ids.includes(f.id))
                    .map((folder) => (
                      <div key={folder.id} className="flex items-center gap-2 p-3 rounded-lg" style={rowStyle}>
                        <div className="flex-1 min-w-0">
                          <p className="font-medium truncate" style={{ color: 'var(--color-text)' }}>
                            <bdi>{pathLabel(folder.id, folders)}</bdi>
                          </p>
                          <p className="text-xs" style={{ color: 'var(--color-text-secondary)' }}>
                            Folder, {sets.filter((s) => s.folderId === folder.id).length} sets
                          </p>
                        </div>
                        <Button variant="ghost" size="sm" onClick={() => navigate(`/folders/${folder.id}`)}>
                          Open
                        </Button>
                      </div>
                    ))}
              <Button variant="outline" size="sm" onClick={() => void keepAll(group)}>
                Keep all and number them
              </Button>
            </div>
          ))}
        </div>
      </Modal>

      <Modal isOpen={recoveryOpen} onClose={() => setRecoveryOpen(false)} title="Recently removed">
        <p className="text-sm mb-3" style={{ color: 'var(--color-text-secondary)' }}>
          Kept on this device for 30 days.
        </p>
        <div className="flex flex-col gap-2 max-h-[60vh] overflow-y-auto">
          {recovery.map((entry) => (
            <div key={entry.id} className="flex items-center gap-2 p-3 rounded-lg" style={rowStyle}>
              <div className="flex-1 min-w-0">
                <p className="font-medium truncate" style={{ color: 'var(--color-text)' }}>
                  {entry.set.title}
                </p>
                <p className="text-xs" style={{ color: 'var(--color-text-secondary)' }}>
                  {cardLabel(entry.set)}, {new Date(entry.savedAt).toLocaleDateString()}.{' '}
                  {REASONS[entry.reason]}
                </p>
              </div>
              <Button variant="outline" size="sm" onClick={() => void restore(entry)}>
                Restore
              </Button>
            </div>
          ))}
        </div>
      </Modal>
    </div>
  );
}

export default LibraryCare;
