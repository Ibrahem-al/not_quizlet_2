import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Copy, History } from 'lucide-react';
import type { StudySet } from '@/types';
import { getRecovery, type RecoveryEntry, type RecoveryReason } from '@/db';
import { isVisibleToActiveUser } from '@/lib/activeUser';
import { findSameNameSets } from '@/lib/setMerge';
import { generateId } from '@/lib/utils';
import { useSetStore } from '@/stores/useSetStore';
import { useToastStore } from '@/stores/useToastStore';
import { Button } from '@/components/ui/Button';
import { Modal } from '@/components/ui/Modal';

const KEPT_KEY = 'sf_same_name_ok';

const REASONS: Record<RecoveryReason, string> = {
  deleted: 'You deleted it',
  duplicate: 'Duplicate of a set you still have',
  conflict: 'Replaced by a newer edit',
  'deleted-elsewhere': 'Deleted on another device',
};

const groupKey = (group: StudySet[]) => group.map((s) => s.id).sort().join(',');
const cardLabel = (set: StudySet) => `${set.cards.length} card${set.cards.length === 1 ? '' : 's'}`;

function readKept(): string[] {
  try {
    return JSON.parse(localStorage.getItem(KEPT_KEY) || '[]') as string[];
  } catch {
    return [];
  }
}

/** Home page helpers: review sets that share a name, and bring back sets
 *  that were removed on this device in the last 30 days. */
function LibraryCare({ sets }: { sets: StudySet[] }) {
  const navigate = useNavigate();
  const removeSet = useSetStore((s) => s.removeSet);
  const addSet = useSetStore((s) => s.addSet);
  const addToast = useToastStore((s) => s.addToast);
  const [kept, setKept] = useState(readKept);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [recoveryOpen, setRecoveryOpen] = useState(false);
  const [recovery, setRecovery] = useState<RecoveryEntry[]>([]);

  const groups = useMemo(
    () => findSameNameSets(sets).filter((g) => !kept.includes(groupKey(g))),
    [sets, kept],
  );

  useEffect(() => {
    let active = true;
    void getRecovery().then((entries) => {
      if (active) setRecovery(entries.filter((e) => isVisibleToActiveUser(e.set.userId)));
    });
    return () => {
      active = false;
    };
  }, [sets]);

  const keepAll = useCallback(
    (group: StudySet[]) => {
      const next = [...kept, groupKey(group)];
      setKept(next);
      try {
        localStorage.setItem(KEPT_KEY, JSON.stringify(next));
      } catch {
        // asked again next time
      }
    },
    [kept],
  );

  const restore = useCallback(
    async (entry: RecoveryEntry) => {
      const id = generateId();
      await addSet({
        ...entry.set,
        id,
        shareToken: undefined,
        folderId: undefined,
        hiddenReason: undefined,
        updatedAt: Date.now(),
      });
      setRecoveryOpen(false);
      addToast('success', `"${entry.set.title}" is back in your library.`);
      navigate(`/sets/${id}`);
    },
    [addSet, addToast, navigate],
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
            ? 'Some sets have the same name'
            : `${groups.length} names are used by more than one set`}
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

      <Modal isOpen={reviewOpen} onClose={() => setReviewOpen(false)} title="Sets with the same name">
        <div className="flex flex-col gap-5 max-h-[60vh] overflow-y-auto">
          {groups.length === 0 && (
            <p className="text-sm" style={{ color: 'var(--color-text-secondary)' }}>
              All done.
            </p>
          )}
          {groups.map((group) => (
            <div key={groupKey(group)} className="flex flex-col gap-2">
              {group.map((set) => (
                <div key={set.id} className="flex items-center gap-2 p-3 rounded-lg" style={rowStyle}>
                  <div className="flex-1 min-w-0">
                    <p className="font-medium truncate" style={{ color: 'var(--color-text)' }}>
                      {set.title}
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
              ))}
              <Button variant="ghost" size="sm" onClick={() => keepAll(group)}>
                Keep all of these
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
