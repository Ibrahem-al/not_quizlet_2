import { useEffect, useRef, useState } from 'react';
import { ArrowLeftRight, Camera, Loader2, Plus, Trash2, Upload } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { Modal } from '@/components/ui/Modal';
import { parseOCRText, type CardText } from '@/lib/ocrParser';
import { readPhoto, type PhotoLanguage } from '@/lib/photoText';

interface PhotoImportModalProps {
  isOpen: boolean;
  onClose: () => void;
  onImportCards: (cards: CardText[]) => void;
}

const LANGUAGES: { value: PhotoLanguage; label: string }[] = [
  { value: 'ara+eng', label: 'Arabic and English' },
  { value: 'eng', label: 'English' },
  { value: 'ara', label: 'Arabic' },
];

const fieldStyle = {
  background: 'var(--color-surface)',
  color: 'var(--color-text)',
  border: '1px solid var(--color-border)',
  borderRadius: 'var(--radius-md)',
};

/** Photo of a word list → text → cards the user checks before adding them. */
export function PhotoImportModal({ isOpen, onClose, onImportCards }: PhotoImportModalProps) {
  const [step, setStep] = useState<'choose' | 'reading' | 'check'>('choose');
  const [photo, setPhoto] = useState<{ file: File; url: string } | null>(null);
  const [language, setLanguage] = useState<PhotoLanguage>('ara+eng');
  const [progress, setProgress] = useState({ share: 0, reading: false });
  const [text, setText] = useState('');
  const [cards, setCards] = useState<CardText[]>([]);
  const [error, setError] = useState('');
  const [dragOver, setDragOver] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const readingRef = useRef<AbortController | null>(null);

  useEffect(() => () => readingRef.current?.abort(), []);
  useEffect(() => {
    if (photo) return () => URL.revokeObjectURL(photo.url);
  }, [photo]);

  const reset = () => {
    readingRef.current?.abort();
    readingRef.current = null;
    setStep('choose');
    setPhoto(null);
    setText('');
    setCards([]);
    setError('');
  };
  const close = () => {
    reset();
    onClose();
  };

  const choose = (file: File | undefined) => {
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      setError('That file is not a picture.');
      return;
    }
    setError('');
    setPhoto({ file, url: URL.createObjectURL(file) });
  };

  const read = async () => {
    if (!photo) return;
    const reading = new AbortController();
    readingRef.current = reading;
    setError('');
    setProgress({ share: 0, reading: false });
    setStep('reading');
    try {
      const found = await readPhoto(
        photo.file,
        language,
        (share, isReading) => {
          if (!reading.signal.aborted) setProgress({ share, reading: isReading });
        },
        reading.signal,
      );
      if (reading.signal.aborted) return;
      const parsed = parseOCRText(found);
      if (parsed.length === 0) {
        setError('No text was found. Try a sharper, straight photo with good light.');
        setStep('choose');
        return;
      }
      setText(found);
      setCards(parsed);
      setStep('check');
    } catch (reason) {
      if (reading.signal.aborted) return;
      console.warn('Reading the photo failed:', reason);
      setError(
        navigator.onLine
          ? 'This photo could not be read. Try again, or use another photo.'
          : 'Reading a photo needs an internet connection the first time.',
      );
      setStep('choose');
    }
  };

  const change = (index: number, patch: Partial<CardText>) =>
    setCards((prev) => prev.map((c, i) => (i === index ? { ...c, ...patch } : c)));

  const ready = cards.filter((c) => c.term.trim() && c.definition.trim());
  const incomplete = cards.length - ready.length;
  const percent = Math.round(progress.share * 100);

  return (
    <Modal isOpen={isOpen} onClose={close} title="Import from Photo" size="lg">
      {step === 'choose' && (
        <div className="flex flex-col gap-4">
          <button
            type="button"
            onDrop={(e) => {
              e.preventDefault();
              setDragOver(false);
              choose(e.dataTransfer.files[0]);
            }}
            onDragOver={(e) => {
              e.preventDefault();
              setDragOver(true);
            }}
            onDragLeave={() => setDragOver(false)}
            onClick={() => fileInputRef.current?.click()}
            className="w-full flex flex-col items-center justify-center gap-2 p-6 rounded-xl cursor-pointer transition-colors"
            style={{
              border: `2px dashed ${dragOver ? 'var(--color-primary)' : 'var(--color-border)'}`,
              background: 'var(--color-muted)',
              color: 'var(--color-text-secondary)',
              fontFamily: 'var(--font-sans)',
            }}
          >
            {photo ? (
              <img src={photo.url} alt="Chosen" className="max-h-[35dvh] max-w-full rounded-lg object-contain" />
            ) : (
              <>
                <Upload size={32} />
                <span>Take or choose a photo</span>
                <span className="text-xs" style={{ color: 'var(--color-text-tertiary)' }}>
                  Works best with printed lists: one word and its meaning per line
                </span>
              </>
            )}
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            aria-label="Photo"
            className="hidden"
            onChange={(e) => {
              choose(e.target.files?.[0]);
              e.target.value = ''; // so the same photo can be picked again
            }}
          />
          <label className="flex flex-wrap items-center gap-2 text-sm" style={{ color: 'var(--color-text-secondary)' }}>
            Text in the photo
            <select
              value={language}
              onChange={(e) => setLanguage(e.target.value as PhotoLanguage)}
              className="h-10 px-2 text-sm"
              style={fieldStyle}
            >
              {LANGUAGES.map((l) => (
                <option key={l.value} value={l.value}>
                  {l.label}
                </option>
              ))}
            </select>
          </label>
          {error && (
            <p role="alert" className="text-sm" style={{ color: 'var(--color-danger)' }}>
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2">
            {photo && (
              <Button variant="secondary" onClick={() => setPhoto(null)}>
                Clear
              </Button>
            )}
            <Button onClick={() => void read()} disabled={!photo} icon={<Camera size={16} />}>
              Read text
            </Button>
          </div>
        </div>
      )}

      {step === 'reading' && (
        <div className="flex flex-col items-center gap-4 py-8" role="status">
          <Loader2 size={40} className="animate-spin" style={{ color: 'var(--color-primary)' }} />
          <p className="text-sm font-medium" style={{ color: 'var(--color-text)' }}>
            {progress.reading ? `Reading the photo... ${percent}%` : 'Getting ready. The first time takes a little longer.'}
          </p>
          <div className="w-full max-w-xs h-2 rounded-full overflow-hidden" style={{ background: 'var(--color-muted)' }}>
            <div
              className="h-full rounded-full transition-all duration-300"
              style={{ width: `${progress.reading ? percent : 0}%`, background: 'var(--color-primary)' }}
            />
          </div>
          <Button variant="secondary" size="sm" onClick={reset}>
            Cancel
          </Button>
        </div>
      )}

      {step === 'check' && (
        <div className="flex flex-col gap-4">
          <p className="text-sm" style={{ color: 'var(--color-text-secondary)' }}>
            Check the cards before adding them: reading a photo is never perfect.
          </p>
          <div className="flex flex-col gap-2 max-h-[45dvh] overflow-y-auto">
            {cards.map((card, i) => (
              <div key={i} className="flex items-center gap-2 p-2 rounded-lg" style={{ background: 'var(--color-muted)' }}>
                <div className="flex-1 min-w-0 grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {(['term', 'definition'] as const).map((side) => (
                    <input
                      key={side}
                      dir="auto"
                      value={card[side]}
                      onChange={(e) => change(i, { [side]: e.target.value })}
                      placeholder={side === 'term' ? 'Term' : 'Definition'}
                      aria-label={`${side === 'term' ? 'Term' : 'Definition'} ${i + 1}`}
                      className="w-full min-w-0 h-9 px-2 text-sm"
                      style={fieldStyle}
                    />
                  ))}
                </div>
                <button
                  type="button"
                  onClick={() => setCards((prev) => prev.filter((_, at) => at !== i))}
                  aria-label={`Remove card ${i + 1}`}
                  className="tap-area p-1 rounded cursor-pointer flex-shrink-0"
                  style={{ color: 'var(--color-text-tertiary)', background: 'transparent', border: 'none' }}
                >
                  <Trash2 size={16} />
                </button>
              </div>
            ))}
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              size="sm"
              icon={<ArrowLeftRight size={14} />}
              onClick={() => setCards((prev) => prev.map((c) => ({ term: c.definition, definition: c.term })))}
            >
              Swap sides
            </Button>
            <Button
              variant="outline"
              size="sm"
              icon={<Plus size={14} />}
              onClick={() => setCards((prev) => [...prev, { term: '', definition: '' }])}
            >
              Add a line
            </Button>
          </div>
          <details>
            <summary className="text-sm cursor-pointer" style={{ color: 'var(--color-text-secondary)' }}>
              Edit the text that was read
            </summary>
            <textarea
              dir="auto"
              value={text}
              onChange={(e) => {
                setText(e.target.value);
                setCards(parseOCRText(e.target.value));
              }}
              rows={5}
              aria-label="Text that was read"
              className="w-full mt-2 p-3 text-sm resize-y"
              style={fieldStyle}
            />
          </details>
          {incomplete > 0 && (
            <p className="text-xs" style={{ color: 'var(--color-text-tertiary)' }}>
              {incomplete} {incomplete === 1 ? 'line has' : 'lines have'} only one side and will be left out unless you
              fill in the other.
            </p>
          )}
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="secondary" onClick={reset}>
              Another photo
            </Button>
            <Button
              disabled={ready.length === 0}
              onClick={() => {
                onImportCards(ready);
                close();
              }}
            >
              Add {ready.length} {ready.length === 1 ? 'card' : 'cards'}
            </Button>
          </div>
        </div>
      )}
    </Modal>
  );
}
