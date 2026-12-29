import { useState, useCallback, useEffect, useRef } from 'react';
import {
  DndContext,
  closestCenter,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
} from '@dnd-kit/core';
import type { DragEndEvent, DragStartEvent } from '@dnd-kit/core';
import {
  SortableContext,
  sortableKeyboardCoordinates,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { defaultRangeExtractor, useVirtualizer, type Range } from '@tanstack/react-virtual';
import type { Card } from '@/types';
import { EditableCard } from '@/components/EditableCard';
import { useToastStore } from '@/stores/useToastStore';

interface CardListProps {
  setId: string;
  userId?: string;
  cards: Card[];
  onUpdateCard: (id: string, field: 'term' | 'definition', value: string) => void;
  onDeleteCard: (id: string) => void;
  onReorderCards: (cards: Card[]) => void;
  excludedCardIds?: Set<string>;
}

const VIRTUALIZATION_THRESHOLD = 20;
const ESTIMATED_CARD_HEIGHT = 120;

export function CardList({
  setId,
  userId,
  cards,
  onUpdateCard,
  onDeleteCard,
  onReorderCards,
  excludedCardIds,
}: CardListProps) {
  const [activeCardId, setActiveCardId] = useState('');
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const parentRef = useRef<HTMLDivElement>(null);

  // Current cards for work that finishes later; null once the list is gone.
  const cardsRef = useRef<Card[] | null>(null);
  useEffect(() => {
    cardsRef.current = cards;
    return () => {
      cardsRef.current = null;
    };
  }, [cards]);

  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: { distance: 8 },
    }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    }),
  );

  const handleDragEnd = useCallback(
    (event: DragEndEvent) => {
      setDraggingId(null);
      const { active, over } = event;
      if (!over || active.id === over.id) return;

      const oldIndex = cards.findIndex((c) => c.id === active.id);
      const newIndex = cards.findIndex((c) => c.id === over.id);
      if (oldIndex === -1 || newIndex === -1) return;

      const reordered = [...cards];
      const [moved] = reordered.splice(oldIndex, 1);
      reordered.splice(newIndex, 0, moved);
      onReorderCards(reordered);
    },
    [cards, onReorderCards],
  );

  const handleDragStart = useCallback((event: DragStartEvent) => {
    setDraggingId(String(event.active.id));
  }, []);

  const handleDragCancel = useCallback(() => setDraggingId(null), []);

  const handleActivate = useCallback((id: string) => {
    setActiveCardId(id);
  }, []);

  const handleDeactivate = useCallback((id: string) => {
    setActiveCardId((current) => (current === id ? '' : current));
  }, []);

  const handleAppend = useCallback(
    (id: string, field: 'term' | 'definition', html: string) => {
      const card = cardsRef.current?.find((c) => c.id === id);
      if (card) {
        onUpdateCard(id, field, card[field] + html);
      } else {
        useToastStore
          .getState()
          .addToast('error', 'The image was not added because its card was closed too soon.');
      }
    },
    [onUpdateCard],
  );

  // A picture dropped on a card that is not open would otherwise make the
  // browser leave the app and show the file.
  const handleFileDragOver = (e: React.DragEvent) => {
    if (e.dataTransfer.types.includes('Files')) e.preventDefault();
  };
  const handleFileDrop = (e: React.DragEvent) => {
    if (e.defaultPrevented || e.dataTransfer.files.length === 0) return;
    e.preventDefault();
    useToastStore
      .getState()
      .addToast('info', 'Open the card first, then drop the picture into it.');
  };

  const useVirtual = cards.length > VIRTUALIZATION_THRESHOLD;

  // Sizes are remembered per card, not per position, or cards overlap after a
  // delete or a reorder.
  const getItemKey = useCallback((index: number) => cards[index]?.id ?? index, [cards]);

  // The card being edited or dragged stays mounted when scrolled out of view:
  // unmounting it would drop the cursor, the undo history or the drag.
  const activeIndex = activeCardId ? cards.findIndex((c) => c.id === activeCardId) : -1;
  const draggingIndex = draggingId ? cards.findIndex((c) => c.id === draggingId) : -1;
  const rangeExtractor = useCallback(
    (range: Range) => {
      const indexes = new Set(defaultRangeExtractor(range));
      if (activeIndex >= 0) indexes.add(activeIndex);
      if (draggingIndex >= 0) indexes.add(draggingIndex);
      return [...indexes].sort((a, b) => a - b);
    },
    [activeIndex, draggingIndex],
  );

  const virtualizer = useVirtualizer({
    count: cards.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => ESTIMATED_CARD_HEIGHT,
    overscan: 3,
    enabled: useVirtual,
    getItemKey,
    rangeExtractor,
  });

  // A long list scrolls inside its own box, so show a card added at the end.
  const lastCardId = cards.at(-1)?.id;
  const previousCount = useRef(cards.length);
  const previousLastId = useRef(lastCardId);
  useEffect(() => {
    const appended =
      cards.length === previousCount.current + 1 && lastCardId !== previousLastId.current;
    previousCount.current = cards.length;
    previousLastId.current = lastCardId;
    if (appended && useVirtual) virtualizer.scrollToIndex(cards.length - 1, { align: 'end' });
  }, [cards.length, lastCardId, useVirtual, virtualizer]);

  const cardIds = cards.map((c) => c.id);

  if (useVirtual) {
    return (
      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        onDragStart={handleDragStart}
        onDragCancel={handleDragCancel}
        onDragEnd={handleDragEnd}
      >
        <SortableContext items={cardIds} strategy={verticalListSortingStrategy}>
          <div
            ref={parentRef}
            className="overflow-auto"
            style={{ maxHeight: '70vh' }}
            onDragOver={handleFileDragOver}
            onDrop={handleFileDrop}
          >
            <div
              style={{
                height: `${virtualizer.getTotalSize()}px`,
                width: '100%',
                position: 'relative',
              }}
            >
              {virtualizer.getVirtualItems().map((virtualItem) => {
                const card = cards[virtualItem.index];
                return (
                  <div
                    key={card.id}
                    style={{
                      position: 'absolute',
                      top: 0,
                      left: 0,
                      width: '100%',
                      transform: `translateY(${virtualItem.start}px)`,
                      zIndex: card.id === draggingId ? 1 : undefined,
                    }}
                    data-index={virtualItem.index}
                    ref={virtualizer.measureElement}
                  >
                    <div className="pb-3">
                      <EditableCard
                        card={card}
                        setId={setId}
                        userId={userId}
                        index={virtualItem.index}
                        isActive={activeCardId === card.id}
                        dimmed={excludedCardIds?.has(card.id) ?? false}
                        onActivate={handleActivate}
                        onDeactivate={handleDeactivate}
                        onUpdate={onUpdateCard}
                        onDelete={onDeleteCard}
                        onAppend={handleAppend}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </SortableContext>
      </DndContext>
    );
  }

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      onDragStart={handleDragStart}
      onDragCancel={handleDragCancel}
      onDragEnd={handleDragEnd}
    >
      <SortableContext items={cardIds} strategy={verticalListSortingStrategy}>
        <div
          className="flex flex-col gap-3"
          onDragOver={handleFileDragOver}
          onDrop={handleFileDrop}
        >
          {cards.map((card, i) => (
            <EditableCard
              key={card.id}
              card={card}
              setId={setId}
              userId={userId}
              index={i}
              isActive={activeCardId === card.id}
              dimmed={excludedCardIds?.has(card.id) ?? false}
              onActivate={handleActivate}
              onDeactivate={handleDeactivate}
              onUpdate={onUpdateCard}
              onDelete={onDeleteCard}
              onAppend={handleAppend}
            />
          ))}
        </div>
      </SortableContext>
    </DndContext>
  );
}
