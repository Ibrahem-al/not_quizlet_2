import React, { lazy, Suspense, useState, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { SetDetailPage } from '@/routes';
import { Folder, FolderInput, Trash2 } from 'lucide-react';
import type { StudySet } from '@/types';
import { Card } from '@/components/ui/Card';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Modal } from '@/components/ui/Modal';

const MoveToFolderModal = lazy(() => import('@/components/MoveToFolderModal'));

interface SetCardProps {
  set: StudySet;
  /** Folder path, where the page itself doesn't already say it. */
  location?: string;
  /** The card that made this set a search result. */
  matchedCard?: { term: string; definition: string };
  onDelete: (id: string) => void;
}

function formatRelativeTime(timestamp: number): string {
  const now = Date.now();
  const diff = now - timestamp;
  const seconds = Math.floor(diff / 1000);
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);

  if (days > 0) return `${days} day${days === 1 ? '' : 's'} ago`;
  if (hours > 0) return `${hours} hour${hours === 1 ? '' : 's'} ago`;
  if (minutes > 0) return `${minutes} minute${minutes === 1 ? '' : 's'} ago`;
  return 'just now';
}

const iconButtonClass =
  'tap-area flex-shrink-0 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100 transition-opacity p-1 rounded cursor-pointer';

function SetCard({ set, location, matchedCard, onDelete }: SetCardProps) {
  const navigate = useNavigate();
  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [moveOpen, setMoveOpen] = useState(false);
  const [moveUsed, setMoveUsed] = useState(false);

  const handleClick = useCallback(() => {
    navigate(`/sets/${set.id}`);
  }, [navigate, set.id]);

  const preloadDetail = useCallback(() => {
    void SetDetailPage.preload();
  }, []);

  const handleDelete = useCallback(
    (e: React.MouseEvent<HTMLButtonElement>) => {
      e.stopPropagation();
      setShowDeleteModal(true);
    },
    [],
  );

  const confirmDelete = useCallback(() => {
    onDelete(set.id);
    setShowDeleteModal(false);
  }, [onDelete, set.id]);

  return (
    <>
      {/* Fetch the editor chunk on hover/focus so the click opens instantly */}
      <div onMouseEnter={preloadDetail} onFocus={preloadDetail}>
        <Card
          hover
          onClick={handleClick}
          className="relative group"
          role="link"
          tabIndex={0}
          aria-label={`Open ${set.title || 'untitled set'}`}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && e.target === e.currentTarget) handleClick();
          }}
        >
          <div className="flex items-start justify-between gap-2">
            <h3
              className="text-base font-semibold truncate"
              style={{ color: 'var(--color-text)' }}
              title={set.title}
            >
              {set.title}
            </h3>
            <span className="flex flex-shrink-0 gap-1 [@media(hover:none)]:gap-4">
            <button
              onClick={(e) => {
                e.stopPropagation();
                setMoveUsed(true);
                setMoveOpen(true);
              }}
              className={`${iconButtonClass} hover:bg-[var(--color-muted)]`}
              style={{ color: 'var(--color-text-tertiary)', border: 'none' }}
              aria-label="Move set"
              title="Move to folder"
            >
              <FolderInput size={16} />
            </button>
            <button
              onClick={handleDelete}
              className={iconButtonClass}
              style={{
                color: 'var(--color-text-tertiary)',
                background: 'transparent',
                border: 'none',
              }}
              onMouseEnter={(e) => {
                e.currentTarget.style.color = 'var(--color-danger)';
                e.currentTarget.style.background = 'var(--color-danger-light)';
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.color = 'var(--color-text-tertiary)';
                e.currentTarget.style.background = 'transparent';
              }}
              aria-label="Delete set"
            >
              <Trash2 size={16} />
            </button>
            </span>
          </div>

          {set.description && (
            <p
              className="mt-1 text-sm line-clamp-2"
              style={{ color: 'var(--color-text-secondary)' }}
            >
              {set.description}
            </p>
          )}

          <div className="mt-3 flex items-center gap-2">
            <span
              className="text-sm font-medium"
              style={{ color: 'var(--color-text-tertiary)' }}
            >
              {set.cards.length} {set.cards.length === 1 ? 'card' : 'cards'}
            </span>
            {set.lastStudied > 0 && (
              <span
                className="text-xs"
                style={{ color: 'var(--color-text-tertiary)' }}
              >
                &middot; Studied {formatRelativeTime(set.lastStudied)}
              </span>
            )}
          </div>

          {location && (
            <p
              className="mt-1 flex items-center gap-1 text-xs"
              style={{ color: 'var(--color-text-tertiary)' }}
              title={location}
            >
              <Folder size={12} className="flex-shrink-0" />
              <span className="truncate"><bdi>{location}</bdi></span>
            </p>
          )}

          {matchedCard && (
            <p
              className="mt-2 text-xs line-clamp-2 [overflow-wrap:anywhere]"
              style={{ color: 'var(--color-text-secondary)' }}
            >
              Card: <bdi>{matchedCard.term || '(picture)'}</bdi>
              {matchedCard.definition && <> = <bdi>{matchedCard.definition}</bdi></>}
            </p>
          )}

          {set.tags.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-1">
              {set.tags.slice(0, 4).map((tag) => (
                <Badge key={tag} className="max-w-full">
                  <span className="truncate" title={tag}>{tag}</span>
                </Badge>
              ))}
              {set.tags.length > 4 && (
                <Badge>+{set.tags.length - 4}</Badge>
              )}
            </div>
          )}
        </Card>
      </div>

      {moveUsed && (
        <Suspense fallback={null}>
          <MoveToFolderModal isOpen={moveOpen} onClose={() => setMoveOpen(false)} kind="set" id={set.id} />
        </Suspense>
      )}

      <Modal
        isOpen={showDeleteModal}
        onClose={() => setShowDeleteModal(false)}
        title="Delete Set"
        danger
        size="sm"
      >
        <p
          className="text-sm mb-4"
          style={{ color: 'var(--color-text-secondary)' }}
        >
          Are you sure you want to delete &quot;{set.title}&quot;? This action
          cannot be undone.
        </p>
        <div className="flex justify-end gap-2">
          <Button
            variant="secondary"
            size="sm"
            onClick={() => setShowDeleteModal(false)}
          >
            Cancel
          </Button>
          <Button variant="danger" size="sm" onClick={confirmDelete}>
            Delete
          </Button>
        </div>
      </Modal>
    </>
  );
}

export default React.memo(SetCard, (prev, next) => {
  return (
    prev.set.id === next.set.id &&
    prev.location === next.location &&
    prev.matchedCard?.term === next.matchedCard?.term &&
    prev.matchedCard?.definition === next.matchedCard?.definition &&
    prev.set.updatedAt === next.set.updatedAt &&
    prev.set.title === next.set.title &&
    prev.set.cards.length === next.set.cards.length
  );
});
