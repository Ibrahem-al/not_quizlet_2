import { useState, useMemo, useCallback, useDeferredValue, useEffect } from 'react';
import { useParams, useNavigate, Link } from 'react-router-dom';
import {
  ArrowLeft,
  Edit3,
  Trash2,
  Plus,
  Search,
  ChevronRight,
  Palette,
  FolderInput,
  FolderPlus,
  Share2,
  Link2Off,
  Copy,
  Loader2,
} from 'lucide-react';
import type { Folder, FolderColor } from '@/types';
import { useFolderStore } from '@/stores/useFolderStore';
import { useSetStore } from '@/stores/useSetStore';
import { useAuthStore } from '@/stores/useAuthStore';
import { isSupabaseConfigured } from '@/lib/supabase';
import { getFolderShareLinkErrorMessage } from '@/lib/cloudSync';
import { copyText, shareFolder, unshareFolder } from '@/lib/sharing';
import { useToastStore } from '@/stores/useToastStore';
import PageTransition from '@/components/layout/PageTransition';
import SetCard from '@/components/SetCard';
import { Button } from '@/components/ui/Button';
import { Modal } from '@/components/ui/Modal';
import { FolderCard, FolderGrid } from '@/components/FolderCard';
import { FolderColorPicker, NewFolderForm } from '@/components/NewFolderForm';
import MoveToFolderModal from '@/components/MoveToFolderModal';
import { folderPath, foldersBelow, foldersIn, pathLabel } from '@/lib/folderTree';
import { createFolder, deleteFolder, renameItem } from '@/lib/libraryActions';
import { searchLibrary, type SetResult } from '@/lib/search';
import { FOLDER_COLORS } from '@/lib/utils';

function FolderDetailPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { folders, loadFolders, patchFolder } = useFolderStore();
  const { sets, loadSets, removeSet } = useSetStore();
  const [loaded, setLoaded] = useState(false);

  // Opened directly or refreshed: nothing else has loaded the library yet.
  useEffect(() => {
    void Promise.allSettled([loadFolders(), loadSets()]).then(() => setLoaded(true));
  }, [loadFolders, loadSets]);
  const user = useAuthStore((s) => s.user);
  const addToast = useToastStore((s) => s.addToast);

  const folder = folders.find((f) => f.id === id);

  const [isEditing, setIsEditing] = useState(false);
  const [editName, setEditName] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const [showColorPicker, setShowColorPicker] = useState(false);
  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [deleteWithSets, setDeleteWithSets] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [showNewSubfolder, setShowNewSubfolder] = useState(false);
  const [moveOpen, setMoveOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [sharing, setSharing] = useState(false);

  // Seed the edit fields only when NOT editing (i.e. on mount / when the
  // folder id changes / after a save or cancel). Depending on folder.id
  // rather than the whole folder object means a background loadFolders sync
  // that returns a new folder reference won't re-run this and clobber
  // keystrokes the user is typing mid-edit.
  useEffect(() => {
    if (!isEditing && folder) {
      setEditName(folder.name);
      setEditDescription(folder.description);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [folder?.id, isEditing]);

  const childFolders = useMemo(() => foldersIn(id, folders), [folders, id]);
  const query = useDeferredValue(searchQuery);
  const searching = query.trim().length > 0;
  /** Search covers this folder and everything below it. */
  const results = useMemo(
    () => (searching ? searchLibrary(query, sets, folders, id) : null),
    [searching, query, sets, folders, id],
  );
  const shownFolders = results?.folders ?? childFolders;
  const shownSets: SetResult[] = useMemo(
    () => results?.sets ?? sets.filter((s) => s.folderId === id).map((set) => ({ set })),
    [results, sets, id],
  );

  /** What is inside a folder, or where it is when it was found by searching. */
  const folderDetail = (folder: Folder) => {
    if (searching) return pathLabel(folder.id, folders);
    const setCount = sets.filter((s) => s.folderId === folder.id).length;
    const folderCount = foldersIn(folder.id, folders).length;
    if (setCount + folderCount === 0) return 'Empty';
    return [
      setCount > 0 && `${setCount} set${setCount === 1 ? '' : 's'}`,
      folderCount > 0 && `${folderCount} folder${folderCount === 1 ? '' : 's'}`,
    ]
      .filter(Boolean)
      .join(', ');
  };

  const handleSaveEdit = useCallback(async () => {
    if (!folder) return;
    const name = editName.trim();
    if (!name) return;
    setIsEditing(false);
    await patchFolder(folder.id, { description: editDescription.trim() });
    if (name !== folder.name) await renameItem('folder', folder.id, name);
  }, [folder, editName, editDescription, patchFolder]);

  const handleChangeColor = useCallback(
    async (color: FolderColor) => {
      if (!folder) return;
      await patchFolder(folder.id, { color });
      setShowColorPicker(false);
    },
    [folder, patchFolder],
  );

  const handleDelete = useCallback(async () => {
    if (!folder || deleting) return;
    setDeleting(true);
    const parentId = folderPath(folder.id, folders).at(-2)?.id;
    try {
      await deleteFolder(folder.id, deleteWithSets);
      navigate(parentId ? `/folders/${parentId}` : '/', { replace: true });
    } catch (error) {
      console.error('Could not delete the folder', error);
      addToast('error', 'The folder could not be deleted completely. Please try again.');
      setDeleting(false);
    }
  }, [folder, folders, deleting, deleteWithSets, navigate, addToast]);

  const handleNewSet = useCallback(() => navigate(`/sets/new?folder=${id}`), [id, navigate]);

  const handleDeleteSet = useCallback(
    async (setId: string) => {
      await removeSet(setId);
    },
    [removeSet],
  );

  const shareUrl = folder?.shareToken
    ? `${window.location.origin}/shared/folder/${folder.shareToken}`
    : null;

  const handleShareToggle = useCallback(async () => {
    if (!folder) return;
    if (!isSupabaseConfigured()) {
      addToast('warning', 'Cloud features are not configured. Set up Supabase to share folders.');
      return;
    }
    if (!user) {
      addToast('warning', 'Sign in to share folders via link.');
      return;
    }
    setSharing(true);

    try {
      if (folder.shareToken) {
        await unshareFolder(folder.id);
        addToast('info', 'Share link removed.');
      } else {
        const { token, failed } = await shareFolder(folder.id, foldersBelow(folder.id, folders), sets);
        const copied = await copyText(`${window.location.origin}/shared/folder/${token}`);
        addToast(
          'success',
          copied
            ? 'Share link created and copied to clipboard!'
            : 'Share link created. Use Copy Link to copy it.',
        );
        if (failed.length > 0) {
          addToast(
            'warning',
            `Not visible to others yet, because uploading failed: ${failed.join(', ')}`,
          );
        }
      }
    } catch (error) {
      addToast('error', getFolderShareLinkErrorMessage(error));
    } finally {
      setSharing(false);
    }
  }, [folder, folders, user, sets, addToast]);

  const handleCopyShareLink = useCallback(async () => {
    if (!shareUrl) return;
    if (await copyText(shareUrl)) addToast('success', 'Link copied to clipboard!');
    else addToast('error', 'Failed to copy link.');
  }, [shareUrl, addToast]);

  const breadcrumbs = useMemo(() => folderPath(id, folders), [id, folders]);

  if (!folder && !loaded) {
    return (
      <PageTransition>
        <div className="flex items-center justify-center min-h-[50vh]">
          <Loader2 size={32} className="animate-spin" style={{ color: 'var(--color-primary)' }} />
        </div>
      </PageTransition>
    );
  }

  if (!folder) {
    return (
      <PageTransition>
        <div className="max-w-4xl mx-auto px-4 py-8">
          <p style={{ color: 'var(--color-text-tertiary)' }}>Folder not found.</p>
          <Button variant="ghost" onClick={() => navigate('/')} className="mt-4">
            <ArrowLeft size={16} />
            Back to Home
          </Button>
        </div>
      </PageTransition>
    );
  }

  return (
    <PageTransition>
      <div className="max-w-5xl mx-auto px-4 py-6">
        {/* Breadcrumb */}
        <nav className="flex flex-wrap items-center gap-1 text-sm mb-4">
          <Link
            to="/"
            className="transition-colors"
            style={{ color: 'var(--color-text-tertiary)', textDecoration: 'none' }}
            onMouseEnter={(e) => {
              e.currentTarget.style.color = 'var(--color-text)';
            }}
            onMouseLeave={(e) => {
              e.currentTarget.style.color = 'var(--color-text-tertiary)';
            }}
          >
            Home
          </Link>
          {breadcrumbs.map((crumb, i) => (
            <span key={crumb.id} className="flex items-center gap-1 min-w-0">
              <ChevronRight size={14} className="flex-shrink-0" style={{ color: 'var(--color-text-tertiary)' }} />
              {i === breadcrumbs.length - 1 ? (
                <span className="truncate max-w-[10rem]" style={{ color: 'var(--color-text)', fontWeight: 500 }}>
                  {crumb.name}
                </span>
              ) : (
                <Link
                  to={`/folders/${crumb.id}`}
                  className="transition-colors truncate max-w-[10rem]"
                  style={{ color: 'var(--color-text-tertiary)', textDecoration: 'none' }}
                  onMouseEnter={(e) => {
                    e.currentTarget.style.color = 'var(--color-text)';
                  }}
                  onMouseLeave={(e) => {
                    e.currentTarget.style.color = 'var(--color-text-tertiary)';
                  }}
                >
                  {crumb.name}
                </Link>
              )}
            </span>
          ))}
        </nav>

        {/* Header */}
        <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3 sm:gap-4 mb-6">
          <div className="flex items-center gap-3 min-w-0">
            <div
              className="w-3 h-3 rounded-full flex-shrink-0"
              style={{ background: FOLDER_COLORS[folder.color] }}
            />
            {isEditing ? (
              <div className="flex flex-col gap-2">
                <input
                  autoFocus
                  value={editName}
                  dir="auto"
                  aria-label="Folder name"
                  onChange={(e) => setEditName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') handleSaveEdit();
                    if (e.key === 'Escape') setIsEditing(false);
                  }}
                  className="w-full min-w-0 text-2xl font-bold h-10 px-2"
                  style={{
                    color: 'var(--color-text)',
                    background: 'var(--color-surface)',
                    border: '1px solid var(--color-border)',
                    borderRadius: 'var(--radius-md)',
                    fontFamily: 'var(--font-sans)',
                    outline: 'none',
                  }}
                />
                <input
                  value={editDescription}
                  onChange={(e) => setEditDescription(e.target.value)}
                  placeholder="Description (optional)"
                  className="text-sm h-8 px-2"
                  style={{
                    color: 'var(--color-text-secondary)',
                    background: 'var(--color-surface)',
                    border: '1px solid var(--color-border)',
                    borderRadius: 'var(--radius-md)',
                    fontFamily: 'var(--font-sans)',
                    outline: 'none',
                  }}
                />
                <div className="flex gap-2">
                  <Button size="sm" onClick={handleSaveEdit}>
                    Save
                  </Button>
                  <Button size="sm" variant="secondary" onClick={() => setIsEditing(false)}>
                    Cancel
                  </Button>
                </div>
              </div>
            ) : (
              <div className="min-w-0">
                <h1
                  className="text-2xl font-bold [overflow-wrap:anywhere]"
                  style={{ color: 'var(--color-text)' }}
                >
                  {folder.name}
                </h1>
                {folder.description && (
                  <p
                    className="text-sm mt-1"
                    style={{ color: 'var(--color-text-secondary)' }}
                  >
                    {folder.description}
                  </p>
                )}
              </div>
            )}
          </div>

          {!isEditing && (
            <div className="flex flex-wrap items-center gap-1 sm:flex-shrink-0">
              <Button
                variant="ghost"
                size="icon"
                onClick={() => setIsEditing(true)}
                aria-label="Rename folder"
                title="Rename folder"
                icon={<Edit3 size={16} />}
              >
                {''}
              </Button>
              <Button
                variant="ghost"
                size="icon"
                onClick={() => setShowColorPicker(true)}
                aria-label="Change color"
                title="Change color"
                icon={<Palette size={16} />}
              >
                {''}
              </Button>
              <Button
                variant="ghost"
                size="icon"
                onClick={() => setMoveOpen(true)}
                aria-label="Move folder"
                title="Move folder"
                icon={<FolderInput size={16} />}
              >
                {''}
              </Button>
              <Button
                variant="ghost"
                size="icon"
                onClick={() => setShowDeleteModal(true)}
                aria-label="Delete folder"
                title="Delete folder"
                icon={<Trash2 size={16} />}
              >
                {''}
              </Button>
              <Button
                variant={folder.shareToken ? 'secondary' : 'ghost'}
                size="sm"
                icon={sharing ? <Loader2 size={16} className="animate-spin" /> : folder.shareToken ? <Link2Off size={16} /> : <Share2 size={16} />}
                onClick={handleShareToggle}
                disabled={sharing}
              >
                {folder.shareToken ? 'Stop Sharing' : 'Share'}
              </Button>
              {shareUrl && (
                <Button
                  variant="ghost"
                  size="icon"
                  onClick={handleCopyShareLink}
                  aria-label="Copy share link"
                  icon={<Copy size={16} />}
                >
                  {''}
                </Button>
              )}
            </div>
          )}
        </div>

        {/* Share URL banner */}
        {shareUrl && (
          <div
            className="flex items-center gap-2 px-4 py-2 rounded-lg mb-4 text-sm"
            style={{
              background: 'var(--color-primary-light)',
              border: '1px solid color-mix(in srgb, var(--color-primary) 30%, transparent)',
            }}
          >
            <Share2 size={14} style={{ color: 'var(--color-primary)', flexShrink: 0 }} />
            <span className="truncate" style={{ color: 'var(--color-text-secondary)' }}>{shareUrl}</span>
            <button
              onClick={handleCopyShareLink}
              className="tap-area flex items-center gap-1 px-2 py-1 rounded text-xs font-medium cursor-pointer flex-shrink-0"
              style={{
                background: 'var(--color-primary)',
                color: '#ffffff',
                border: 'none',
                borderRadius: 'var(--radius-md)',
              }}
            >
              <Copy size={12} /> Copy
            </button>
          </div>
        )}

        {/* Search + New Set + New Subfolder */}
        <div className="flex flex-col sm:flex-row sm:items-center gap-3 mb-6">
          <div className="relative flex-1">
            <Search
              size={16}
              className="absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
              style={{ color: 'var(--color-text-tertiary)' }}
            />
            <input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search in this folder..."
              aria-label="Search in this folder"
              type="search"
              className="w-full h-10 pl-10 pr-3 text-sm"
              style={{
                background: 'var(--color-surface)',
                color: 'var(--color-text)',
                border: '1px solid var(--color-border)',
                borderRadius: 'var(--radius-md)',
                fontFamily: 'var(--font-sans)',
                outline: 'none',
              }}
              onFocus={(e) => {
                e.target.style.borderColor = 'var(--color-primary)';
                e.target.style.boxShadow = 'var(--shadow-focus)';
              }}
              onBlur={(e) => {
                e.target.style.borderColor = 'var(--color-border)';
                e.target.style.boxShadow = '';
              }}
            />
          </div>
          <div className="flex gap-3">
            <Button onClick={() => setShowNewSubfolder(true)} variant="outline" icon={<FolderPlus size={16} />}>
              Subfolder
            </Button>
            <Button onClick={handleNewSet} icon={<Plus size={16} />}>
              New Set
            </Button>
          </div>
        </div>

        {showNewSubfolder && (
          <div
            className="p-4 mb-6"
            style={{
              background: 'var(--color-surface)',
              border: '1px solid var(--color-border)',
              borderRadius: 'var(--radius-lg)',
            }}
          >
            <NewFolderForm
              placeholder="Subfolder name"
              onCreate={async (name, color) => {
                await createFolder(name, color, folder.id);
                setShowNewSubfolder(false);
              }}
              onCancel={() => setShowNewSubfolder(false)}
            />
          </div>
        )}

        {shownFolders.length > 0 && (
          <div className="mb-6">
            <p className="text-xs font-semibold uppercase tracking-wider mb-3" style={{ color: 'var(--color-text-tertiary)' }}>
              Subfolders
            </p>
            <FolderGrid>
              {shownFolders.map((child) => (
                <FolderCard key={child.id} folder={child} detail={folderDetail(child)} />
              ))}
            </FolderGrid>
          </div>
        )}

        {shownSets.length > 0 && (
          <div>
            {shownFolders.length > 0 && (
              <p className="text-xs font-semibold uppercase tracking-wider mb-3" style={{ color: 'var(--color-text-tertiary)' }}>
                Sets
              </p>
            )}
            <div
              className="grid gap-4"
              style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(min(17.5rem, 100%), 1fr))' }}
            >
              {shownSets.map(({ set, card }) => (
                <SetCard
                  key={set.id}
                  set={set}
                  location={set.folderId !== id ? pathLabel(set.folderId, folders) : undefined}
                  matchedCard={card}
                  onDelete={handleDeleteSet}
                />
              ))}
            </div>
          </div>
        )}

        {shownSets.length === 0 && shownFolders.length === 0 && (
          <div className="text-center py-16">
            <p className="text-sm" style={{ color: 'var(--color-text-tertiary)' }}>
              {searching
                ? 'Nothing in this folder or its subfolders matches your search.'
                : 'This folder is empty. Create a new set or subfolder to get started.'}
            </p>
          </div>
        )}

        <MoveToFolderModal isOpen={moveOpen} onClose={() => setMoveOpen(false)} kind="folder" id={folder.id} />

        {/* Color Picker Modal */}
        <Modal
          isOpen={showColorPicker}
          onClose={() => setShowColorPicker(false)}
          title="Change Color"
          size="sm"
        >
          <FolderColorPicker value={folder.color} onChange={(color) => void handleChangeColor(color)} />
        </Modal>

        {/* Delete Confirmation Modal */}
        <Modal
          isOpen={showDeleteModal}
          onClose={() => { setShowDeleteModal(false); setDeleteWithSets(false); }}
          title="Delete Folder"
          danger
          size="sm"
        >
          <p
            className="text-sm mb-4"
            style={{ color: 'var(--color-text-secondary)' }}
          >
            Are you sure you want to delete &quot;{folder.name}&quot;?
          </p>

          {/* Delete options */}
          <div className="flex flex-col gap-2 mb-4">
            <label
              className="flex items-start gap-3 p-3 rounded-lg cursor-pointer"
              style={{
                background: !deleteWithSets ? 'var(--color-primary-light)' : 'var(--color-surface)',
                border: `2px solid ${!deleteWithSets ? 'var(--color-primary)' : 'var(--color-border)'}`,
                borderRadius: 'var(--radius-md)',
              }}
            >
              <input
                type="radio"
                name="deleteOption"
                checked={!deleteWithSets}
                onChange={() => setDeleteWithSets(false)}
                style={{ accentColor: 'var(--color-primary)', marginTop: 2 }}
              />
              <div>
                <p className="text-sm font-medium" style={{ color: 'var(--color-text)' }}>
                  Keep sets
                </p>
                <p className="text-xs" style={{ color: 'var(--color-text-tertiary)' }}>
                  Sets will be moved to {breadcrumbs.length > 1 ? 'the parent folder' : 'Home'}. Subfolders will also be moved up.
                </p>
              </div>
            </label>
            <label
              className="flex items-start gap-3 p-3 rounded-lg cursor-pointer"
              style={{
                background: deleteWithSets ? 'var(--color-danger-light)' : 'var(--color-surface)',
                border: `2px solid ${deleteWithSets ? 'var(--color-danger)' : 'var(--color-border)'}`,
                borderRadius: 'var(--radius-md)',
              }}
            >
              <input
                type="radio"
                name="deleteOption"
                checked={deleteWithSets}
                onChange={() => setDeleteWithSets(true)}
                style={{ accentColor: 'var(--color-danger)', marginTop: 2 }}
              />
              <div>
                <p className="text-sm font-medium" style={{ color: 'var(--color-text)' }}>
                  Delete everything
                </p>
                <p className="text-xs" style={{ color: 'var(--color-text-tertiary)' }}>
                  All sets and subfolders inside will be permanently deleted.
                </p>
              </div>
            </label>
          </div>

          <div className="flex justify-end gap-2">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => { setShowDeleteModal(false); setDeleteWithSets(false); }}
            >
              Cancel
            </Button>
            <Button variant="danger" size="sm" onClick={handleDelete} disabled={deleting}>
              {deleting ? 'Deleting...' : 'Delete'}
            </Button>
          </div>
        </Modal>
      </div>
    </PageTransition>
  );
}

export default FolderDetailPage;
