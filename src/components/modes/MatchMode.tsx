import { useState, useEffect, useCallback, useRef } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import {
  DndContext,
  DragOverlay,
  useDraggable,
  useDroppable,
  PointerSensor,
  TouchSensor,
  useSensor,
  useSensors,
} from '@dnd-kit/core';
import type { DragStartEvent, DragEndEvent, DragOverEvent } from '@dnd-kit/core';
import type { Card } from '@/types';
import { useNavigate } from 'react-router-dom';
import { shuffleArray, normalizeAnswer, formatTime } from '@/lib/utils';
import { markStudied } from '@/lib/spaced-repetition';
import { Button } from '@/components/ui/Button';
import StudyContent from '@/components/StudyContent';

interface MatchModeProps {
  cards: Card[];
  setId: string;
  exitUrl?: string;
}

interface Tile {
  id: string;
  cardId: string;
  content: string;
  side: 'term' | 'definition';
  matched: boolean;
}

/** Key of a valid pair, from normalized sides. */
function pairKey(term: string, definition: string): string {
  return `${term}\u0000${definition}`;
}

/**
 * Pick up to `count` cards that can always be fully matched. When cards share
 * terms and definitions (A-X, A-Y, B-Y), a correct match can use up the only
 * tile another card needs and leave the board unfinishable, so two cards that
 * could be cross-matched that way are never dealt together.
 */
function dealCards(cards: Card[], count: number): { picked: Card[]; validPairs: Set<string> } {
  const entries = cards.map((card) => ({
    card,
    term: normalizeAnswer(card.term),
    def: normalizeAnswer(card.definition),
  }));
  const validPairs = new Set(entries.map((e) => pairKey(e.term, e.def)));
  const picked: typeof entries = [];
  for (const e of shuffleArray(entries)) {
    if (picked.length >= count) break;
    const conflicts = picked.some(
      (o) =>
        o.term !== e.term &&
        o.def !== e.def &&
        (validPairs.has(pairKey(e.term, o.def)) || validPairs.has(pairKey(o.term, e.def))),
    );
    if (!conflicts) picked.push(e);
  }
  return { picked: picked.map((e) => e.card), validPairs };
}

function DraggableDroppableTile({
  tile,
  isOver,
  activeDragId,
  isSelected,
  onSelect,
}: {
  tile: Tile;
  isOver: boolean;
  activeDragId: string | null;
  isSelected: boolean;
  onSelect: (tileId: string) => void;
}) {
  const { attributes, listeners, setNodeRef: setDragRef, isDragging } = useDraggable({ id: tile.id });
  const { setNodeRef: setDropRef } = useDroppable({ id: tile.id });

  const setRefs = useCallback(
    (node: HTMLElement | null) => {
      setDragRef(node);
      setDropRef(node);
    },
    [setDragRef, setDropRef],
  );

  if (tile.matched) {
    return (
      <motion.div
        exit={{ opacity: 0, scale: 0.8 }}
        transition={{ duration: 0.3 }}
        className="match-tile min-h-28 rounded-xl"
        style={{ background: 'var(--color-muted)', opacity: 0.3 }}
      />
    );
  }

  const isBeingDragged = isDragging;
  const isDropTarget = (isOver && activeDragId !== tile.id) || isSelected;

  return (
    <motion.div
      ref={setRefs}
      {...listeners}
      {...attributes}
      aria-roledescription={undefined}
      aria-describedby={undefined}
      aria-pressed={isSelected}
      onClick={() => onSelect(tile.id)}
      onKeyDown={(e) => {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        e.preventDefault();
        if (!e.repeat) onSelect(tile.id);
      }}
      layout
      whileTap={{ scale: 0.95 }}
      className="match-tile min-h-28 flex items-center justify-center p-3 rounded-xl cursor-grab active:cursor-grabbing touch-none break-words [overflow-wrap:anywhere] text-base transition-shadow"
      style={{
        background: isDropTarget
          ? 'var(--color-primary-light)'
          : 'var(--color-surface)',
        border: `2px solid ${isDropTarget ? 'var(--color-primary)' : 'var(--color-border)'}`,
        borderRadius: 'var(--radius-lg)',
        boxShadow: isDropTarget ? 'var(--shadow-md)' : 'var(--shadow-xs)',
        opacity: isBeingDragged ? 0.3 : 1,
        color: 'var(--color-text)',
        transform: isDropTarget ? 'scale(1.03)' : undefined,
      }}
    >
      <StudyContent html={tile.content} />
    </motion.div>
  );
}

function MatchMode({ cards, setId, exitUrl }: MatchModeProps) {
  const navigate = useNavigate();
  const exitTo = exitUrl ?? `/sets/${setId}`;

  const [pairCount, setPairCount] = useState(Math.min(6, cards.length));
  const [phase, setPhase] = useState<'setup' | 'playing' | 'complete'>('setup');

  // These are set when the game starts
  const [selectedCards, setSelectedCards] = useState<Card[]>([]);
  const [validPairs, setValidPairs] = useState<Set<string>>(new Set());

  const [tiles, setTiles] = useState<Tile[]>([]);
  const [activeDragId, setActiveDragId] = useState<string | null>(null);
  const [overId, setOverId] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [matchedPairs, setMatchedPairs] = useState(0);
  const [mismatchFlash, setMismatchFlash] = useState(false);
  const [timer, setTimer] = useState(0);
  const [timerRunning, setTimerRunning] = useState(false);
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const mismatchTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // 12 pairs = 24 tiles, the most that stays readable in the grid.
  const maxPairs = Math.min(12, cards.length);

  useEffect(() => () => {
    if (mismatchTimeoutRef.current) clearTimeout(mismatchTimeoutRef.current);
  }, []);

  const pointerSensor = useSensor(PointerSensor, { activationConstraint: { distance: 5 } });
  const touchSensor = useSensor(TouchSensor, { activationConstraint: { delay: 100, tolerance: 5 } });
  const sensors = useSensors(pointerSensor, touchSensor);

  const startGame = useCallback(() => {
    const { picked, validPairs: pairs } = dealCards(cards, pairCount);
    setValidPairs(pairs);
    setSelectedCards(picked);
    setSelectedId(null);

    const tilePairs: Tile[] = [];
    picked.forEach((card, i) => {
      const uid = `${card.id}-${i}`;
      tilePairs.push({ id: `term-${uid}`, cardId: uid, content: card.term, side: 'term', matched: false });
      tilePairs.push({ id: `def-${uid}`, cardId: uid, content: card.definition, side: 'definition', matched: false });
    });
    setTiles(shuffleArray(tilePairs));
    setMatchedPairs(0);
    setActiveDragId(null);
    setOverId(null);
    setMismatchFlash(false);
    setTimer(0);
    setTimerRunning(false);
    setPhase('playing');
  }, [cards, pairCount]);

  // Timer
  useEffect(() => {
    if (timerRunning && phase === 'playing') {
      // Read the clock instead of counting ticks, which browsers slow down in
      // background tabs.
      const startedAt = Date.now();
      intervalRef.current = setInterval(() => setTimer((Date.now() - startedAt) / 1000), 100);
    }
    return () => {
      if (intervalRef.current) clearInterval(intervalRef.current);
    };
  }, [timerRunning, phase]);

  // Confetti on complete
  useEffect(() => {
    if (phase === 'complete') {
      import('canvas-confetti').then((mod) => {
        mod.default({ particleCount: 150, spread: 80, origin: { y: 0.6 } });
      }).catch(() => {});
    }
  }, [phase]);

  const isMatch = useCallback(
    (tile1: Tile, tile2: Tile) => {
      if (tile1.side === tile2.side) return false;
      if (tile1.cardId === tile2.cardId) return true;

      const termTile = tile1.side === 'term' ? tile1 : tile2;
      const defTile = tile1.side === 'definition' ? tile1 : tile2;

      return validPairs.has(
        pairKey(normalizeAnswer(termTile.content), normalizeAnswer(defTile.content)),
      );
    },
    [validPairs],
  );

  const handleDragStart = useCallback(
    (event: DragStartEvent) => {
      setActiveDragId(event.active.id as string);
      setSelectedId(null);
      if (!timerRunning) setTimerRunning(true);
    },
    [timerRunning],
  );

  const handleDragOver = useCallback((event: DragOverEvent) => {
    setOverId(event.over ? String(event.over.id) : null);
  }, []);

  const attemptMatch = useCallback(
    (firstId: string, secondId: string) => {
      const draggedTile = tiles.find((t) => t.id === firstId);
      const droppedOnTile = tiles.find((t) => t.id === secondId);
      if (!draggedTile || !droppedOnTile || draggedTile.matched || droppedOnTile.matched) return;

      if (isMatch(draggedTile, droppedOnTile)) {
        const newMatched = matchedPairs + 1;
        setMatchedPairs(newMatched);
        setTiles((prev) =>
          prev.map((t) =>
            t.id === draggedTile.id || t.id === droppedOnTile.id ? { ...t, matched: true } : t,
          ),
        );
        if (newMatched >= selectedCards.length) {
          setTimerRunning(false);
          setPhase('complete');
          markStudied(setId);
        }
      } else {
        setMismatchFlash(true);
        if (mismatchTimeoutRef.current) clearTimeout(mismatchTimeoutRef.current);
        mismatchTimeoutRef.current = setTimeout(() => setMismatchFlash(false), 600);
      }
    },
    [tiles, isMatch, matchedPairs, selectedCards.length, setId],
  );

  const handleDragEnd = useCallback(
    (event: DragEndEvent) => {
      const { active, over } = event;
      setActiveDragId(null);
      setOverId(null);
      if (!over || active.id === over.id) return;
      attemptMatch(String(active.id), String(over.id));
    },
    [attemptMatch],
  );

  const handleDragCancel = useCallback(() => {
    setActiveDragId(null);
    setOverId(null);
  }, []);

  // Tap, click or Enter: pick one tile, then the tile it belongs to.
  const handleSelect = useCallback(
    (tileId: string) => {
      if (!timerRunning) setTimerRunning(true);
      if (selectedId === null) {
        setSelectedId(tileId);
        return;
      }
      setSelectedId(null);
      if (selectedId !== tileId) attemptMatch(selectedId, tileId);
    },
    [timerRunning, selectedId, attemptMatch],
  );

  const activeTile = tiles.find((t) => t.id === activeDragId);

  // Setup screen
  if (phase === 'setup') {
    return (
      <div className="max-w-lg mx-auto px-4 py-8">
        <h2 className="text-2xl font-bold mb-6 text-center" style={{ color: 'var(--color-text)' }}>
          Match
        </h2>

        <div
          className="rounded-2xl p-6 space-y-6"
          style={{
            background: 'var(--color-surface)',
            boxShadow: 'var(--shadow-card)',
            borderRadius: 'var(--radius-xl)',
          }}
        >
          <div>
            <label className="block text-sm font-medium mb-3" style={{ color: 'var(--color-text-secondary)' }}>
              Number of Pairs
            </label>
            <div className="flex items-center gap-4 justify-center">
              <button
                onClick={() => setPairCount((c) => Math.max(2, c - 1))}
                aria-label="Fewer pairs"
                className="w-10 h-10 rounded-lg text-xl font-bold cursor-pointer"
                style={{
                  background: 'var(--color-muted)',
                  color: 'var(--color-text)',
                  border: 'none',
                  borderRadius: 'var(--radius-md)',
                }}
              >
                -
              </button>
              <span className="text-3xl font-bold w-12 text-center" style={{ color: 'var(--color-primary)' }}>
                {pairCount}
              </span>
              <button
                onClick={() => setPairCount((c) => Math.min(maxPairs, c + 1))}
                disabled={pairCount >= maxPairs}
                aria-label="More pairs"
                className="w-10 h-10 rounded-lg text-xl font-bold cursor-pointer disabled:cursor-not-allowed"
                style={{
                  background: 'var(--color-muted)',
                  color: 'var(--color-text)',
                  border: 'none',
                  borderRadius: 'var(--radius-md)',
                  opacity: pairCount >= maxPairs ? 0.5 : 1,
                }}
              >
                +
              </button>
            </div>
            <p className="text-sm text-center mt-2" style={{ color: 'var(--color-text-tertiary)' }}>
              {pairCount * 2} tiles total — randomly selected from {cards.length} cards
              {pairCount >= maxPairs ? ` (max ${maxPairs})` : ''}
            </p>
          </div>

          <div className="flex gap-3">
            <Button variant="primary" className="flex-1" onClick={startGame}>
              Start Game
            </Button>
            <Button variant="outline" onClick={() => navigate(exitTo)}>
              Exit
            </Button>
          </div>
        </div>
      </div>
    );
  }

  // Complete screen
  if (phase === 'complete') {
    return (
      <div className="max-w-2xl mx-auto px-4 py-8">
        <motion.div
          initial={{ opacity: 0, scale: 0.95 }}
          animate={{ opacity: 1, scale: 1 }}
          className="rounded-2xl p-8 text-center"
          style={{
            background: 'var(--color-surface)',
            boxShadow: 'var(--shadow-card)',
            borderRadius: 'var(--radius-xl)',
          }}
        >
          <h2 className="text-2xl font-bold mb-2" style={{ color: 'var(--color-text)' }}>
            All Matched!
          </h2>
          <p className="text-lg mb-6" style={{ color: 'var(--color-text-secondary)' }}>
            Completed in {formatTime(timer)}
          </p>
          <div className="flex flex-wrap gap-3 justify-center">
            <Button variant="primary" onClick={startGame}>Play Again</Button>
            <Button variant="outline" onClick={() => setPhase('setup')}>Change Settings</Button>
            <Button variant="ghost" onClick={() => navigate(exitTo)}>Exit</Button>
          </div>
        </motion.div>
      </div>
    );
  }

  // Playing screen
  return (
    <div className="max-w-3xl mx-auto px-4 py-8">
      {/* Header */}
      <div className="flex items-center justify-between mb-6">
        <Button variant="ghost" size="sm" onClick={() => navigate(exitTo)}>
          Exit
        </Button>
        <span className="text-sm font-medium font-mono" style={{ color: 'var(--color-text-secondary)' }}>
          {formatTime(timer)}
        </span>
        <span className="text-sm font-medium" style={{ color: 'var(--color-text-secondary)' }}>
          {matchedPairs} / {selectedCards.length} pairs
        </span>
      </div>

      <DndContext
        sensors={sensors}
        onDragStart={handleDragStart}
        onDragOver={handleDragOver}
        onDragEnd={handleDragEnd}
        onDragCancel={handleDragCancel}
      >
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3">
          <AnimatePresence>
            {tiles.map((tile) => (
              <DraggableDroppableTile
                key={tile.id}
                tile={tile}
                isOver={overId === tile.id}
                activeDragId={activeDragId}
                isSelected={selectedId === tile.id}
                onSelect={handleSelect}
              />
            ))}
          </AnimatePresence>
        </div>

        <DragOverlay>
          {activeTile ? (
            <div
              className="match-tile min-h-28 flex items-center justify-center p-3 rounded-xl break-words [overflow-wrap:anywhere] text-base shadow-xl"
              style={{
                background: 'var(--color-primary-light)',
                border: '2px solid var(--color-primary)',
                borderRadius: 'var(--radius-lg)',
                color: 'var(--color-text)',
              }}
            >
              <StudyContent html={activeTile.content} />
            </div>
          ) : null}
        </DragOverlay>
      </DndContext>

      <AnimatePresence>
        {mismatchFlash && (
          <motion.div
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0 }}
            role="status"
            className="fixed bottom-8 left-1/2 -translate-x-1/2 px-4 py-2 rounded-lg text-sm font-medium"
            style={{ background: 'var(--color-danger)', color: '#ffffff' }}
          >
            Not a match — try again!
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

export default MatchMode;
