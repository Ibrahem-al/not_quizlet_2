import { useState, useEffect, useMemo, useCallback, useDeferredValue } from 'react';
import { useNavigate } from 'react-router-dom';
import { Search, Plus, BarChart3, Folder, FolderPlus, PanelLeftClose, PanelLeft, Flame } from 'lucide-react';
import PageTransition from '@/components/layout/PageTransition';
import { useSetStore } from '@/stores/useSetStore';
import { useFolderStore } from '@/stores/useFolderStore';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Spinner } from '@/components/ui/Spinner';
import SetCard from '@/components/SetCard';
import FolderSidebar from '@/components/FolderSidebar';
import LibraryCare from '@/components/LibraryCare';
import { FolderCard, FolderGrid } from '@/components/FolderCard';
import { NewFolderForm } from '@/components/NewFolderForm';
import { Modal } from '@/components/ui/Modal';
import { foldersIn, pathLabel } from '@/lib/folderTree';
import { createFolder } from '@/lib/libraryActions';
import { searchLibrary, type SetResult } from '@/lib/search';
import { FOLDER_COLORS } from '@/lib/utils';

function HomePage() {
  const navigate = useNavigate();
  const { sets, loading, searchQuery, setSearchQuery, loadSets, removeSet } =
    useSetStore();
  const folders = useFolderStore((s) => s.folders);
  const loadFolders = useFolderStore((s) => s.loadFolders);
  const [newFolderOpen, setNewFolderOpen] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(true);

  useEffect(() => {
    loadSets();
    loadFolders();
  }, [loadSets, loadFolders]);

  const searching = searchQuery.trim().length > 0;
  // Typing stays quick in a large library: results may arrive a moment later.
  const query = useDeferredValue(searchQuery);
  const results = useMemo(
    () => (query.trim() ? searchLibrary(query, sets, folders) : null),
    [query, sets, folders],
  );
  const shownSets: SetResult[] = results?.sets ?? sets.map((set) => ({ set }));
  const shownFolders = results?.folders ?? [];
  const topFolders = useMemo(() => foldersIn(undefined, folders), [folders]);
  // Sets from every folder are listed together, so each says where it is.
  const paths = useMemo(
    () => new Map(folders.map((f) => [f.id, pathLabel(f.id, folders)])),
    [folders],
  );

  const handleDelete = useCallback(
    (id: string) => {
      removeSet(id);
    },
    [removeSet],
  );

  if (loading) {
    return (
      <PageTransition>
        <div className="flex items-center justify-center min-h-[60vh]">
          <Spinner size="lg" />
        </div>
      </PageTransition>
    );
  }

  return (
    <PageTransition>
      <div className="flex min-h-[calc(100dvh-7rem)]">
        {/* Sidebar — desktop only */}
        {sidebarOpen && (
          <div className="hidden md:block flex-shrink-0">
            <FolderSidebar />
          </div>
        )}

        {/* Main content */}
        <div className="flex-1 min-w-0 px-4 py-6 max-w-6xl mx-auto w-full">
          {/* Top bar */}
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3 mb-6">
            <div className="flex items-center gap-2 flex-1">
              <button
                onClick={() => setSidebarOpen((v) => !v)}
                className="hidden md:flex items-center justify-center w-9 h-9 rounded-lg cursor-pointer transition-colors flex-shrink-0"
                style={{
                  background: 'transparent',
                  border: 'none',
                  color: 'var(--color-text-secondary)',
                }}
                onMouseEnter={(e) => {
                  e.currentTarget.style.background = 'var(--color-muted)';
                }}
                onMouseLeave={(e) => {
                  e.currentTarget.style.background = 'transparent';
                }}
                aria-label={sidebarOpen ? 'Hide folders' : 'Show folders'}
              >
                {sidebarOpen ? <PanelLeftClose size={18} /> : <PanelLeft size={18} />}
              </button>
              <div className="flex-1">
                <Input
                  placeholder="Search sets, cards and folders..."
                  aria-label="Search sets, cards and folders"
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  icon={<Search size={18} />}
                />
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="primary"
                onClick={() => navigate('/sets/new')}
                icon={<Plus size={18} />}
                className="flex-1 sm:flex-none whitespace-nowrap"
              >
                New Set
              </Button>
              <Button
                variant="outline"
                onClick={() => navigate('/daily')}
                icon={<Flame size={18} />}
                className="flex-1 sm:flex-none whitespace-nowrap"
              >
                Daily Quest
              </Button>
              <Button
                variant="ghost"
                size="icon"
                onClick={() => navigate('/stats')}
                aria-label="Statistics"
              >
                <BarChart3 size={20} />
              </Button>
            </div>
          </div>

          {/* Folders on phones, where there is no sidebar */}
          {!searching && (
            <div className="flex md:hidden items-center gap-2 mb-4 overflow-x-auto pb-1">
              <button
                type="button"
                onClick={() => setNewFolderOpen(true)}
                className="flex items-center gap-1.5 min-h-10 px-3 rounded-full text-sm font-medium whitespace-nowrap cursor-pointer flex-shrink-0"
                style={{
                  color: 'var(--color-text-secondary)',
                  border: '1px dashed var(--color-border)',
                  fontFamily: 'var(--font-sans)',
                }}
              >
                <FolderPlus size={14} />
                New Folder
              </button>
              {topFolders.map((folder) => (
                <button
                  key={folder.id}
                  type="button"
                  onClick={() => navigate(`/folders/${folder.id}`)}
                  aria-label={`Open folder ${folder.name}`}
                  className="flex items-center gap-1.5 min-h-10 px-3 rounded-full text-sm font-medium whitespace-nowrap cursor-pointer flex-shrink-0 max-w-[60vw]"
                  style={{
                    background: 'var(--color-muted)',
                    color: 'var(--color-text-secondary)',
                    border: 'none',
                    fontFamily: 'var(--font-sans)',
                  }}
                >
                  <Folder size={14} className="flex-shrink-0" style={{ color: FOLDER_COLORS[folder.color] }} />
                  <span className="truncate"><bdi>{folder.name}</bdi></span>
                </button>
              ))}
            </div>
          )}

          <LibraryCare sets={sets} folders={folders} />

          {shownFolders.length > 0 && (
            <div className="mb-4">
              <FolderGrid>
              {shownFolders.map((folder) => (
                <FolderCard key={folder.id} folder={folder} detail={paths.get(folder.id) ?? ''} />
              ))}
              </FolderGrid>
            </div>
          )}

          {/* Set grid or empty state */}
          {shownSets.length > 0 ? (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {shownSets.map(({ set, card }) => (
                <SetCard
                  key={set.id}
                  set={set}
                  location={set.folderId && paths.get(set.folderId)}
                  matchedCard={card}
                  onDelete={handleDelete}
                />
              ))}
            </div>
          ) : shownFolders.length > 0 ? null : (
            <div className="flex flex-col items-center justify-center py-20 text-center">
              <div
                className="w-16 h-16 rounded-full flex items-center justify-center mb-4"
                style={{ background: 'var(--color-muted)' }}
              >
                <Plus
                  size={28}
                  style={{ color: 'var(--color-text-tertiary)' }}
                />
              </div>
              <h2
                className="text-lg font-semibold mb-1"
                style={{ color: 'var(--color-text)' }}
              >
                {searching ? 'Nothing found' : 'No study sets yet'}
              </h2>
              <p
                className="text-sm mb-4"
                style={{ color: 'var(--color-text-secondary)' }}
              >
                {searching
                  ? 'Titles, tags, cards and folder names were searched. Try fewer or different words.'
                  : 'Create your first study set to get started'}
              </p>
              {!searching && (
                <Button
                  variant="primary"
                  onClick={() => navigate('/sets/new')}
                  icon={<Plus size={18} />}
                >
                  Create Your First Set
                </Button>
              )}
            </div>
          )}
        </div>
      </div>

      <Modal isOpen={newFolderOpen} onClose={() => setNewFolderOpen(false)} title="New Folder" size="sm">
        <NewFolderForm
          onCreate={async (name, color) => {
            await createFolder(name, color, undefined);
            setNewFolderOpen(false);
          }}
          onCancel={() => setNewFolderOpen(false)}
        />
      </Modal>
    </PageTransition>
  );
}

export default HomePage;
