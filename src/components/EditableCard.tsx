import { memo, useCallback, useRef, useEffect, useMemo, useState } from 'react';
import { flushSync } from 'react-dom';
import { useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { GripVertical, Trash2, AlertCircle } from 'lucide-react';
import type { Card } from '@/types';
import { cn, hasTextContent, isImageOnly } from '@/lib/utils';
import { sanitizeHtml } from '@/lib/sanitize';
import { TipTapEditor } from '@/components/TipTapEditor';

interface EditableCardProps {
  card: Card;
  setId: string;
  userId?: string;
  index: number;
  isActive: boolean;
  dimmed?: boolean;
  onActivate: (id: string) => void;
  /** Close this card's editors, unless another card was opened meanwhile. */
  onDeactivate: (id: string) => void;
  onUpdate: (id: string, field: 'term' | 'definition', value: string) => void;
  onDelete: (id: string) => void;
  /** Add HTML to the end of a side; used when the editor is already closed. */
  onAppend: (id: string, field: 'term' | 'definition', html: string) => void;
}

function hasCardContent(content: string): boolean {
  return hasTextContent(content) || isImageOnly(content);
}

const EditableCard = memo(
  function EditableCard({
    card,
    setId,
    userId,
    index,
    isActive,
    dimmed,
    onActivate,
    onDeactivate,
    onUpdate,
    onDelete,
    onAppend,
  }: EditableCardProps) {
    const containerRef = useRef<HTMLDivElement>(null);
    // The side that was clicked, so its editor opens with the cursor in it.
    const [clickedField, setClickedField] = useState<'term' | 'definition'>('term');

    const {
      attributes,
      listeners,
      setNodeRef,
      transform,
      transition,
      isDragging,
    } = useSortable({ id: card.id });

    const style = {
      transform: CSS.Transform.toString(transform),
      transition,
      opacity: isDragging ? 0.5 : dimmed ? 0.4 : 1,
    };

    // Close on click, not on mousedown: closing shrinks this card, so the card
    // being clicked moved away between press and release and never opened.
    useEffect(() => {
      if (!isActive) return;
      let pressedInside = false;
      // composedPath, because the clicked preview is already gone from the page
      // when the click that opened this card reaches the document.
      const isInside = (e: MouseEvent) =>
        containerRef.current !== null && e.composedPath().includes(containerRef.current);
      const onMouseDown = (e: MouseEvent) => {
        pressedInside = isInside(e);
      };
      const onClick = (e: MouseEvent) => {
        if (!pressedInside && !isInside(e)) onDeactivate(card.id);
        pressedInside = false;
      };
      document.addEventListener('mousedown', onMouseDown, true);
      document.addEventListener('click', onClick);
      return () => {
        document.removeEventListener('mousedown', onMouseDown, true);
        document.removeEventListener('click', onClick);
      };
    }, [isActive, card.id, onDeactivate]);

    const handleDelete = useCallback(
      (e: React.MouseEvent<HTMLButtonElement>) => {
        if (!window.confirm('Delete this card?')) return;
        // Keep keyboard focus in the list instead of dropping it to the page.
        const buttons = Array.from(
          document.querySelectorAll<HTMLButtonElement>('[data-delete-card]'),
        );
        const at = buttons.indexOf(e.currentTarget);
        onDelete(card.id);
        (buttons[at + 1] ?? buttons[at - 1])?.focus({ preventScroll: true });
      },
      [card.id, onDelete],
    );

    const handleTermUpdate = useCallback(
      (html: string) => onUpdate(card.id, 'term', html),
      [card.id, onUpdate],
    );

    const handleDefUpdate = useCallback(
      (html: string) => onUpdate(card.id, 'definition', html),
      [card.id, onUpdate],
    );

    const handleLateTermImage = useCallback(
      (html: string) => onAppend(card.id, 'term', html),
      [card.id, onAppend],
    );

    const handleLateDefImage = useCallback(
      (html: string) => onAppend(card.id, 'definition', html),
      [card.id, onAppend],
    );

    const termEmpty = !hasCardContent(card.term);
    const defEmpty = !hasCardContent(card.definition);

    // Sanitized because a set copied from a share link holds a stranger's HTML.
    // The objects are memoized because React rewrites the HTML whenever it gets
    // a new one, and a rewrite between press and release makes a click vanish.
    const termPreview = useMemo(
      () => ({ __html: termEmpty ? '<p>Click to edit term</p>' : sanitizeHtml(card.term) }),
      [termEmpty, card.term],
    );
    const defPreview = useMemo(
      () => ({ __html: defEmpty ? '<p>Click to edit definition</p>' : sanitizeHtml(card.definition) }),
      [defEmpty, card.definition],
    );

    return (
      <div
        ref={(node) => {
          setNodeRef(node);
          (containerRef as React.MutableRefObject<HTMLDivElement | null>).current = node;
        }}
        style={{
          ...style,
          background: 'var(--color-surface)',
          border: `1px solid ${isActive ? 'var(--color-primary)' : 'var(--color-border)'}`,
          borderRadius: 'var(--radius-lg)',
        }}
        className={cn(
          'flex items-stretch gap-0 transition-shadow',
          isActive && 'shadow-lg',
        )}
      >
        {/* Drag handle */}
        <div
          className="flex items-center justify-center w-8 sm:w-10 shrink-0 cursor-grab active:cursor-grabbing rounded-l-lg touch-none"
          style={{ color: 'var(--color-text-tertiary)' }}
          {...attributes}
          {...listeners}
        >
          <GripVertical size={18} />
        </div>

        {/* Card number */}
        <div
          className="flex items-center justify-center w-6 sm:w-8 shrink-0 text-sm font-medium"
          style={{ color: 'var(--color-text-tertiary)' }}
        >
          {index + 1}
        </div>

        {/* Content area */}
        <div
          className="flex-1 min-w-0 grid grid-cols-1 sm:grid-cols-2 gap-0 min-h-[5rem]"
          onClick={(e) => {
            if (isActive) return;
            const inDefinition = (e.target as Element).closest('[data-side="definition"]');
            // Opened and focused within the tap itself: iPhones only bring up
            // the keyboard for a field that gets the focus right then.
            flushSync(() => {
              setClickedField(inDefinition ? 'definition' : 'term');
              onActivate(card.id);
            });
            const editors = containerRef.current?.querySelectorAll<HTMLElement>('.ProseMirror');
            editors?.[inDefinition ? 1 : 0]?.focus({ preventScroll: true });
          }}
        >
          {/* Term */}
          <div
            className="border-b sm:border-b-0 sm:border-r px-3 py-2 min-w-0"
            style={{ borderColor: 'var(--color-border)' }}
          >
            <div
              className="text-xs font-medium mb-1 uppercase tracking-wide"
              style={{ color: 'var(--color-text-tertiary)' }}
            >
              Term
            </div>
            {isActive ? (
              <TipTapEditor
                content={card.term}
                onUpdate={handleTermUpdate}
                autoFocus={clickedField === 'term'}
                onLateImage={handleLateTermImage}
                placeholder="Enter term"
                imageUploadContext={
                  userId
                    ? { userId, setId, cardId: card.id }
                    : undefined
                }
              />
            ) : (
              <div
                className="prose prose-sm max-w-none min-h-[2.5rem] break-words [overflow-wrap:anywhere] cursor-pointer card-preview"
                style={{
                  color: termEmpty
                    ? 'var(--color-text-tertiary)'
                    : 'var(--color-text)',
                  fontFamily: 'var(--font-sans)',
                }}
                dangerouslySetInnerHTML={termPreview}
              />
            )}
            {termEmpty && isActive && (
              <div
                className="flex items-center gap-1 mt-1 text-xs"
                style={{ color: 'var(--color-danger)' }}
              >
                <AlertCircle size={12} />
                Term is required
              </div>
            )}
          </div>

          {/* Definition */}
          <div className="px-3 py-2 min-w-0" data-side="definition">
            <div
              className="text-xs font-medium mb-1 uppercase tracking-wide"
              style={{ color: 'var(--color-text-tertiary)' }}
            >
              Definition
            </div>
            {isActive ? (
              <TipTapEditor
                content={card.definition}
                onUpdate={handleDefUpdate}
                autoFocus={clickedField === 'definition'}
                onLateImage={handleLateDefImage}
                placeholder="Enter definition"
                imageUploadContext={
                  userId
                    ? { userId, setId, cardId: card.id }
                    : undefined
                }
              />
            ) : (
              <div
                className="prose prose-sm max-w-none min-h-[2.5rem] break-words [overflow-wrap:anywhere] cursor-pointer card-preview"
                style={{
                  color: defEmpty
                    ? 'var(--color-text-tertiary)'
                    : 'var(--color-text)',
                  fontFamily: 'var(--font-sans)',
                }}
                dangerouslySetInnerHTML={defPreview}
              />
            )}
            {defEmpty && isActive && (
              <div
                className="flex items-center gap-1 mt-1 text-xs"
                style={{ color: 'var(--color-danger)' }}
              >
                <AlertCircle size={12} />
                Definition is required
              </div>
            )}
          </div>
        </div>

        {/* Delete button */}
        <div className="flex items-center justify-center w-8 sm:w-10 shrink-0">
          <button
            type="button"
            onClick={handleDelete}
            className="flex items-center justify-center w-8 h-8 rounded-full cursor-pointer transition-colors"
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
            title="Delete card"
            data-delete-card
          >
            <Trash2 size={16} />
          </button>
        </div>
      </div>
    );
  },
  (prev, next) =>
    prev.card.id === next.card.id &&
    prev.setId === next.setId &&
    prev.userId === next.userId &&
    prev.card.term === next.card.term &&
    prev.card.definition === next.card.definition &&
    prev.index === next.index &&
    prev.isActive === next.isActive &&
    prev.dimmed === next.dimmed &&
    prev.onActivate === next.onActivate &&
    prev.onDeactivate === next.onDeactivate &&
    prev.onUpdate === next.onUpdate &&
    prev.onDelete === next.onDelete &&
    prev.onAppend === next.onAppend,
);

export { EditableCard };
