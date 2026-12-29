import type { StudySet, Card, AnswerDirection, QuestionType } from '@/types';
import {
  stripHtml,
  shuffleArray,
  normalizeAnswer,
  parseInertHtml,
  hasTermContent,
  hasDefinitionContent,
} from '@/lib/utils';
import { buildEquivalenceGroups, getEquivalentAnswers, getWrongOptionPool } from '@/lib/equivalence';

export interface PDFConfig {
  direction: AnswerDirection;
  count: number;
  questionTypes?: QuestionType[];
  multiAnswerMC?: boolean;
}

export interface PDFResult {
  /** Pictures that could not be loaded and are missing from the file. */
  missingImages: number;
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

type CardSide = 'term' | 'definition';

interface Picture {
  data: string;
  width: number;
  height: number;
}

/** One side of a card, ready to print. */
interface Content {
  text: string;
  pictures: Picture[];
}

interface CardPair {
  card: Card;
  question: Content;
  answer: Content;
  /** Which side of the card is the answer — used to pick correctly-typed MC distractors. */
  answerSide: CardSide;
  /** Normalized values of every answer that counts as correct. */
  validKeys: Set<string>;
  /** Other correct answers: HTML for options, text for the answer key. */
  equivalentHtml: string[];
  equivalentTexts: string[];
}

/**
 * Spreadsheet-style base-26 column label: 0->A … 25->Z, 26->AA, 27->AB, …
 * Prevents answer letters from spilling past 'Z' into punctuation for sets > 26 items.
 */
function columnLabel(index: number): string {
  let n = index;
  let label = '';
  do {
    label = String.fromCharCode(65 + (n % 26)) + label;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return label;
}

type DocType = InstanceType<Awaited<ReturnType<typeof getJsPDF>>>;

const MARGIN = 15;
const PAGE_W = 180; // printable width
const PAGE_TOP = 18;
const PAGE_BOTTOM = 275;

async function getJsPDF() {
  const { jsPDF } = await import('jspdf');
  return jsPDF;
}

async function newDoc() {
  const JsPDF = await getJsPDF();
  return new JsPDF({ unit: 'mm', format: 'a4' });
}

// ---------------------------------------------------------------------------
// Text
//
// jsPDF's built-in fonts only cover Western European characters, and jsPDF does
// not join Arabic letters correctly. Any other text is drawn by the browser on a
// canvas, which handles shaping, vowel marks and mixed direction, and is placed
// in the PDF as a picture.
// ---------------------------------------------------------------------------

const MM_PER_PT = 25.4 / 72;
const CANVAS_PX_PER_MM = 12; // about 300 dpi
const CANVAS_PAD_MM = 0.5;
const CANVAS_FONTS =
  "'IBM Plex Sans', 'IBM Plex Sans Arabic', system-ui, -apple-system, 'Segoe UI', sans-serif";

// Everything jsPDF's standard fonts can encode (Windows-1252).
const STANDARD_FONT_TEXT = /^[\x20-\x7e\xa0-\xff€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ]*$/;
const RTL_LETTER = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufeff]/;

// Unicode "isolate" marks: they keep a right-to-left phrase in one piece when it
// sits inside an English sentence.
const LEFT_TO_RIGHT = '\u2066';
const RIGHT_TO_LEFT = '\u2067';
const END_ISOLATE = '\u2069';
const ISOLATED = /[\u2066\u2067][^\u2069]*\u2069/g;

function startsRtl(text: string): boolean {
  return RTL_LETTER.test(text.match(/\p{L}/u)?.[0] ?? '');
}

/** Protect card text that is about to be placed inside a sentence. */
function isolate(text: string): string {
  if (!RTL_LETTER.test(text)) return text;
  return `${startsRtl(text) ? RIGHT_TO_LEFT : LEFT_TO_RIGHT}${text}${END_ISOLATE}`;
}

interface TextBlock {
  lines: string[];
  size: number;
  bold: boolean;
  onCanvas: boolean;
  rtl: boolean;
  lineHeight: number;
  /** Distance from the top of a line to its baseline. */
  baseline: number;
  height: number;
}

let measureContext: CanvasRenderingContext2D | null = null;

function canvasFont(size: number, bold: boolean): string {
  return `${bold ? 600 : 400} ${size * MM_PER_PT * CANVAS_PX_PER_MM}px ${CANVAS_FONTS}`;
}

function getContext(canvas: HTMLCanvasElement, options?: CanvasRenderingContext2DSettings) {
  const ctx = canvas.getContext('2d', options);
  if (!ctx) throw new Error('This browser could not draw the text for the PDF.');
  return ctx;
}

function wrapOnCanvas(text: string, maxWidth: number, size: number, bold: boolean): string[] {
  measureContext ??= getContext(document.createElement('canvas'));
  const ctx = measureContext;
  ctx.font = canvasFont(size, bold);
  const limit = maxWidth * CANVAS_PX_PER_MM;
  const fits = (s: string) => ctx.measureText(s).width <= limit;

  const lines: string[] = [];
  let line = '';
  for (const word of text.split(' ')) {
    const joined = line ? `${line} ${word}` : word;
    if (fits(joined)) {
      line = joined;
      continue;
    }
    if (line) lines.push(line);
    line = '';
    // Longer than a whole line (or Chinese/Japanese, which has no spaces).
    for (const char of fits(word) ? [word] : Array.from(word)) {
      if (line && !fits(line + char)) {
        lines.push(line);
        line = '';
      }
      line += char;
    }
  }
  if (line) lines.push(line);

  // Each line is drawn on its own, so carry an open isolate over to the next one.
  let open = '';
  return lines.map((text) => {
    const full = open + text;
    const start = Math.max(full.lastIndexOf(LEFT_TO_RIGHT), full.lastIndexOf(RIGHT_TO_LEFT));
    open = start > full.lastIndexOf(END_ISOLATE) ? full[start] : '';
    return open ? full + END_ISOLATE : full;
  });
}

function layoutText(doc: DocType, raw: string, maxWidth: number, size: number, bold = false): TextBlock {
  const text = raw.replace(/\s+/g, ' ').trim();
  const onCanvas = !STANDARD_FONT_TEXT.test(text);
  let lines: string[];
  if (!text) {
    lines = [];
  } else if (onCanvas) {
    lines = wrapOnCanvas(text, maxWidth, size, bold);
  } else {
    doc.setFont('helvetica', bold ? 'bold' : 'normal');
    doc.setFontSize(size);
    lines = doc.splitTextToSize(text, maxWidth) as string[];
  }
  // Arabic with vowel marks is taller than Latin text.
  const lineHeight = size * MM_PER_PT * (onCanvas ? 1.55 : 1.25);
  return {
    lines,
    size,
    bold,
    onCanvas,
    // The sentence decides the direction; card text inside it only if there is no sentence.
    rtl: startsRtl(/\p{L}/u.test(text.replace(ISOLATED, '')) ? text.replace(ISOLATED, '') : text),
    lineHeight,
    baseline: size * MM_PER_PT * (onCanvas ? 1.08 : 0.95),
    height: lines.length * lineHeight,
  };
}

/** Lay out text in a box: shrink it until it fits, and cut it only as a last resort. */
function fitText(
  doc: DocType,
  text: string,
  maxWidth: number,
  maxHeight: number,
  size: number,
  bold = false,
): TextBlock {
  const smallest = 5;
  let block = layoutText(doc, text, maxWidth, size, bold);
  for (let s = size - 0.5; block.height > maxHeight && s >= smallest; s -= 0.5) {
    block = layoutText(doc, text, maxWidth, s, bold);
  }
  if (block.height <= maxHeight) return block;
  const lines = block.lines.slice(0, Math.max(1, Math.floor(maxHeight / block.lineHeight)));
  lines[lines.length - 1] = `${lines[lines.length - 1].slice(0, -2)}…`;
  return { ...block, lines, height: lines.length * block.lineHeight };
}

interface DrawOptions {
  /** 'start' puts right-to-left text on the right side of the box. */
  align?: 'left' | 'center' | 'start';
  /** Box width; needed for 'center' and 'start'. */
  width?: number;
  gray?: number;
}

/** Draw a laid-out block with its top-left corner at x, y. */
function drawText(doc: DocType, block: TextBlock, x: number, y: number, options: DrawOptions = {}) {
  if (block.lines.length === 0) return;
  const { align = 'left', width = 0, gray = 0 } = options;

  if (!block.onCanvas) {
    doc.setFont('helvetica', block.bold ? 'bold' : 'normal');
    doc.setFontSize(block.size);
    doc.setTextColor(gray);
    doc.text(block.lines, align === 'center' ? x + width / 2 : x, y + block.baseline, {
      align: align === 'center' ? 'center' : 'left',
      lineHeightFactor: 1.25,
    });
    doc.setTextColor(0);
    return;
  }

  const px = CANVAS_PX_PER_MM;
  const pad = CANVAS_PAD_MM * px;
  const font = canvasFont(block.size, block.bold);
  const canvas = document.createElement('canvas');
  let ctx = getContext(canvas, { alpha: false });
  ctx.font = font;
  const textWidth = Math.ceil(Math.max(...block.lines.map((l) => ctx.measureText(l).width)));
  canvas.width = textWidth + pad * 2;
  canvas.height = Math.ceil(block.height * px);
  // Resizing the canvas resets its state.
  ctx = getContext(canvas, { alpha: false });
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = `rgb(${gray}, ${gray}, ${gray})`;
  ctx.font = font;
  ctx.direction = block.rtl ? 'rtl' : 'ltr';
  ctx.textAlign = align === 'center' ? 'center' : block.rtl ? 'right' : 'left';
  const lineX = align === 'center' ? canvas.width / 2 : block.rtl ? canvas.width - pad : pad;
  block.lines.forEach((line, i) => {
    ctx.fillText(line, lineX, (i * block.lineHeight + block.baseline) * px);
  });

  const widthMm = canvas.width / px;
  let left = x - CANVAS_PAD_MM;
  if (align === 'center') left = x + (width - widthMm) / 2;
  else if (align === 'start' && block.rtl) left = x + width - widthMm + CANVAS_PAD_MM;
  // Without 'FAST' compression every line of text would be stored as raw pixels.
  doc.addImage(
    canvas.toDataURL('image/png'), 'PNG', left, y, widthMm, canvas.height / px, undefined, 'FAST',
  );
}

/** Draw a block that may continue on the next page. Returns the new y. */
function flowText(doc: DocType, block: TextBlock, x: number, y: number): number {
  let rest = block.lines;
  while (rest.length > 0) {
    const room = Math.floor((PAGE_BOTTOM - y) / block.lineHeight);
    if (room < 1) {
      doc.addPage();
      y = PAGE_TOP;
      continue;
    }
    const lines = rest.slice(0, room);
    const height = lines.length * block.lineHeight;
    drawText(doc, { ...block, lines, height }, x, y);
    rest = rest.slice(room);
    y += height;
  }
  return y;
}

/** Short fixed label on a given baseline, so it lines up with the text next to it. */
function label(
  doc: DocType,
  text: string,
  x: number,
  baselineY: number,
  { size = 10, bold = false, gray = 0, align = 'left' as 'left' | 'center' | 'right' } = {},
) {
  doc.setFont('helvetica', bold ? 'bold' : 'normal');
  doc.setFontSize(size);
  doc.setTextColor(gray);
  doc.text(text, x, baselineY, { align });
  doc.setTextColor(0);
}

/** The app's Arabic web font must be ready before anything is measured. Offline
 *  it may never load; the canvas then uses the device's own font. */
async function loadCanvasFonts(texts: string[]): Promise<void> {
  const sample = texts.find((t) => !STANDARD_FONT_TEXT.test(t));
  if (!sample || !document.fonts) return;
  const loads = [400, 600].map((weight) =>
    document.fonts.load(`${weight} 40px 'IBM Plex Sans Arabic'`, sample),
  );
  await Promise.race([
    Promise.allSettled(loads),
    new Promise((resolve) => setTimeout(resolve, 4000)),
  ]);
}

// ---------------------------------------------------------------------------
// Pictures
// ---------------------------------------------------------------------------

const IMAGE_TIMEOUT_MS = 15_000;
const MAX_IMAGE_PX = 900;
const PICTURE_GAP = 2;
const MAX_PICTURES = 6;

function imageSources(html: string): string[] {
  if (!html) return [];
  return Array.from(parseInertHtml(html).querySelectorAll('img'))
    .map((img) => img.getAttribute('src') ?? '')
    .filter((src) => /^(https?:|data:image\/)/i.test(src));
}

/** Load a picture and convert it to JPEG, the one format every source can become
 *  (cards hold PNG, WEBP and GIF as data URIs or cloud links). */
async function loadPicture(src: string): Promise<Picture> {
  let url = src;
  if (!src.startsWith('data:')) {
    const signal = AbortSignal.timeout(IMAGE_TIMEOUT_MS);
    // A copy the page cached without CORS headers fails; then ask the server.
    const response = await fetch(src, { signal }).catch(() =>
      fetch(src, { cache: 'reload', signal }),
    );
    if (!response.ok) throw new Error(`Image request failed: ${response.status}`);
    url = URL.createObjectURL(await response.blob());
  }
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const scale = Math.min(1, MAX_IMAGE_PX / Math.max(img.naturalWidth, img.naturalHeight, 1));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    const ctx = getContext(canvas);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    return { data: canvas.toDataURL('image/jpeg', 0.85), width: canvas.width, height: canvas.height };
  } finally {
    if (url !== src) URL.revokeObjectURL(url);
  }
}

function pictureGrid(count: number): { cols: number; rows: number } {
  const n = Math.min(count, MAX_PICTURES);
  if (n === 0) return { cols: 0, rows: 0 };
  const cols = n <= 3 ? n : n === 4 ? 2 : 3;
  return { cols, rows: Math.ceil(n / cols) };
}

/** Height of a picture grid whose rows are `rowHeight` tall, with the gap below it. */
function picturesHeight(pictures: Picture[], rowHeight: number): number {
  return pictureGrid(pictures.length).rows * (rowHeight + PICTURE_GAP);
}

function drawPictures(
  doc: DocType,
  pictures: Picture[],
  x: number,
  y: number,
  width: number,
  rowHeight: number,
  centered = false,
) {
  const { cols } = pictureGrid(pictures.length);
  if (cols === 0) return;
  const cellW = (width - PICTURE_GAP * (cols - 1)) / cols;
  pictures.slice(0, MAX_PICTURES).forEach((picture, i) => {
    const scale = Math.min(cellW / picture.width, rowHeight / picture.height);
    const w = picture.width * scale;
    const h = picture.height * scale;
    const cellX = x + (i % cols) * (cellW + PICTURE_GAP);
    const cellY = y + Math.floor(i / cols) * (rowHeight + PICTURE_GAP);
    doc.addImage(
      picture.data,
      'JPEG',
      centered ? cellX + (cellW - w) / 2 : cellX,
      cellY + (rowHeight - h) / 2,
      w,
      h,
    );
  });
}

/** Fill a fixed box with one side of a card: text, pictures, or text above pictures. */
function drawBox(
  doc: DocType,
  content: Content,
  x: number,
  y: number,
  width: number,
  height: number,
  { size, bold = false, align = 'center' }: { size: number; bold?: boolean; align?: 'center' | 'start' },
) {
  const { rows } = pictureGrid(content.pictures.length);
  if (rows === 0) {
    const block = fitText(doc, content.text, width, height, size, bold);
    drawText(doc, block, x, y + (height - block.height) / 2, { align, width });
    return;
  }
  let top = y;
  if (content.text) {
    const block = fitText(doc, content.text, width, height * 0.4, size, bold);
    drawText(doc, block, x, y, { align, width });
    top += block.height + 1;
  }
  const rowHeight = (y + height - top - PICTURE_GAP * (rows - 1)) / rows;
  drawPictures(doc, content.pictures, x, top, width, rowHeight, align === 'center');
}

// ---------------------------------------------------------------------------
// Shared building blocks
// ---------------------------------------------------------------------------

interface PreparedSet {
  pairs: CardPair[];
  groups: Map<string, Card[]>;
  toContent: (html: string) => Content;
  missingImages: number;
}

interface PrepareOptions {
  /** Repeat cards when more items than cards are requested. */
  repeat?: boolean;
  /** Also use cards that only have one side filled in. */
  allowOneSided?: boolean;
  /** Any card's picture may be needed, e.g. for wrong options. */
  allImages?: boolean;
}

async function prepare(
  set: StudySet,
  config: PDFConfig,
  { repeat = false, allowOneSided = false, allImages = false }: PrepareOptions = {},
): Promise<PreparedSet> {
  const usable = set.cards.filter((c) =>
    allowOneSided
      ? hasTermContent(c) || hasDefinitionContent(c)
      : hasTermContent(c) && hasDefinitionContent(c),
  );
  if (usable.length === 0) {
    throw new Error('Fill in both sides of at least one card before printing.');
  }

  let cards = shuffleArray(usable);
  while (repeat && cards.length < config.count) cards.push(...shuffleArray(usable));
  cards = cards.slice(0, config.count);

  const sources = new Set(
    (allImages ? usable : cards).flatMap((c) => [
      ...imageSources(c.term),
      ...imageSources(c.definition),
    ]),
  );
  const pictures = new Map<string, Picture>();
  await Promise.all(
    [...sources].map((src) =>
      loadPicture(src).then(
        (picture) => pictures.set(src, picture),
        (error: unknown) => console.warn('Picture left out of the PDF:', error),
      ),
    ),
  );
  await loadCanvasFonts([set.title, ...set.cards.flatMap((c) => [stripHtml(c.term), stripHtml(c.definition)])]);

  const toContent = (html: string): Content => {
    const wanted = imageSources(html);
    const found = wanted.map((src) => pictures.get(src)).filter((p): p is Picture => p != null);
    const text = stripHtml(html);
    return {
      text: text || (wanted.length > 0 && found.length === 0 ? '(picture missing)' : ''),
      pictures: found,
    };
  };

  const groups = buildEquivalenceGroups(set.cards);
  const pairs = cards.map((card): CardPair => {
    const termFirst =
      config.direction === 'both' ? Math.random() < 0.5 : config.direction === 'term-to-def';
    const answerSide: CardSide = termFirst ? 'definition' : 'term';
    const answerKey = normalizeAnswer(card[answerSide]);
    const validKeys = new Set([answerKey]);
    const equivalentHtml = getEquivalentAnswers(card, answerSide, groups).filter((html) => {
      const key = normalizeAnswer(html);
      if (!key || validKeys.has(key)) return false;
      validKeys.add(key);
      return true;
    });
    return {
      card,
      question: toContent(termFirst ? card.term : card.definition),
      answer: toContent(card[answerSide]),
      answerSide,
      validKeys,
      equivalentHtml,
      equivalentTexts: equivalentHtml.map(stripHtml).filter(Boolean),
    };
  });

  return { pairs, groups, toContent, missingImages: sources.size - pictures.size };
}

function slugify(text: string): string {
  // Keep letters of every script, or an Arabic title leaves an empty file name.
  const slug = text
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\s-]/gu, '')
    .trim()
    .replace(/\s+/g, '-')
    .slice(0, 50);
  return slug || 'set';
}

/** PDF header: title + subtitle + rule. Returns Y position after header. */
function header(doc: DocType, title: string, setTitle: string): number {
  const heading = fitText(doc, title, PAGE_W, 15, 16, true);
  drawText(doc, heading, MARGIN, 12);
  let y = 12 + heading.height + 0.5;
  const subtitle = fitText(doc, `${setTitle}  |  ${new Date().toLocaleDateString()}`, PAGE_W, 5, 9);
  drawText(doc, subtitle, MARGIN, y, { gray: 120 });
  y += subtitle.height + 1.5;
  doc.setDrawColor(200);
  doc.setLineWidth(0.3);
  doc.line(MARGIN, y, MARGIN + PAGE_W, y);
  return y + 5;
}

function ensureRoom(doc: DocType, y: number, needed: number): number {
  // Something taller than a page has to break anyway, so don't skip ahead for it.
  if (y + needed > PAGE_BOTTOM && y > PAGE_TOP && needed <= PAGE_BOTTOM - PAGE_TOP) {
    doc.addPage();
    return PAGE_TOP;
  }
  return y;
}

function save(doc: DocType, type: string, title: string) {
  const pageCount = doc.getNumberOfPages();
  for (let i = 1; i <= pageCount; i++) {
    doc.setPage(i);
    label(doc, `Page ${i} of ${pageCount}`, 105, 290, { size: 8, gray: 150, align: 'center' });
  }
  doc.save(`studyflow-${type}-${slugify(title)}.pdf`);
}

function orAlternatives(pair: CardPair): string {
  return pair.equivalentTexts.length > 0 ? ` (or ${pair.equivalentTexts.map(isolate).join(', ')})` : '';
}

/** How a sentence refers to card content that may be a picture. */
function mention(content: Content, picture = 'the picture below'): string {
  return content.text ? `"${isolate(content.text)}"` : picture;
}

/** "Terms", "Definitions", or a neutral word when both are mixed. */
function sideName(direction: AnswerDirection, which: 'question' | 'answer', neutral: string): string {
  if (direction === 'both') return neutral;
  return (direction === 'term-to-def') === (which === 'question') ? 'Terms' : 'Definitions';
}

// ---------------------------------------------------------------------------
// 1. Printable Test
// ---------------------------------------------------------------------------

export async function generateTestPDF(set: StudySet, config: PDFConfig): Promise<PDFResult> {
  const doc = await newDoc();
  const { pairs, groups, toContent, missingImages } = await prepare(set, config, {
    repeat: true,
    allImages: true,
  });
  const types: QuestionType[] = config.questionTypes?.length ? config.questionTypes : ['written'];

  // Questions pages
  let y = header(doc, `${set.title} — Test`, set.title);

  // Student info
  label(doc, 'Name: ________________________________________', MARGIN, y);
  y += 6;
  label(doc, `Date: _________________    Score: ______ / ${pairs.length}`, MARGIN, y);
  y += 4;
  doc.setDrawColor(200);
  doc.line(MARGIN, y, MARGIN + PAGE_W, y);
  y += 5;

  const textX = 23;
  const textW = 157;
  const answerKey: { text: string; pictures: Picture[] }[] = [];

  /** Number, sentence and pictures, kept on the same page as what follows. */
  const drawQuestion = (n: number, sentence: string, pictures: Picture[], roomAfter: number) => {
    const block = layoutText(doc, sentence, textW, 10);
    const picturesH = picturesHeight(pictures, 18);
    y = ensureRoom(doc, y, block.height + picturesH + roomAfter + 2);
    label(doc, `${n}.`, MARGIN, y + block.baseline, { bold: true });
    y = flowText(doc, block, textX, y) + 2;
    if (picturesH > 0) {
      y = ensureRoom(doc, y, picturesH);
      drawPictures(doc, pictures, textX, y, Math.min(textW, pictures.length * 40), 18);
      y += picturesH;
    }
  };

  pairs.forEach((pair, i) => {
    const qType = types[i % types.length];
    const askForTerm = pair.answerSide === 'term';

    if (qType === 'written') {
      const verb = askForTerm ? 'What term means' : 'Define';
      drawQuestion(i + 1, `${verb}: ${mention(pair.question)}`, pair.question.pictures, 16);

      // Answer lines
      y = ensureRoom(doc, y, 14);
      doc.setDrawColor(180);
      doc.setLineWidth(0.2);
      doc.line(textX, y + 4, 180, y + 4);
      doc.line(textX, y + 10, 180, y + 10);
      y += 15;

      answerKey.push({ text: isolate(pair.answer.text) + orAlternatives(pair), pictures: pair.answer.pictures });
    } else if (qType === 'multiple-choice') {
      // Reserve the correct answers first so they are never randomly dropped,
      // then fill up to 4 options with wrong ones from the same side.
      const correct = [
        pair.card[pair.answerSide],
        ...(config.multiAnswerMC ? pair.equivalentHtml.slice(0, 1) : []),
      ];
      const wrong = getWrongOptionPool(pair.card, set.cards, groups, pair.answerSide).filter(
        (html) => !pair.validKeys.has(normalizeAnswer(html)),
      );
      const options = shuffleArray([
        ...correct.map((html) => ({ ...toContent(html), isCorrect: true })),
        ...shuffleArray(wrong)
          .slice(0, 4 - correct.length)
          .map((html) => ({ ...toContent(html), isCorrect: false })),
      ]).map((option) => {
        const block = layoutText(doc, option.text, 142, 10);
        return { ...option, block, height: Math.max(5.5, block.height + 1) + picturesHeight(option.pictures, 12) };
      });

      const verb = askForTerm ? 'Which term matches' : 'What is the definition of';
      const optionsH = options.reduce((sum, option) => sum + option.height, 0);
      drawQuestion(i + 1, `${verb} ${mention(pair.question)}?`, pair.question.pictures, Math.min(optionsH, 80));

      const correctLetters: string[] = [];
      options.forEach((option, oi) => {
        const letter = 'abcd'[oi];
        if (option.isCorrect) correctLetters.push(letter);
        y = ensureRoom(doc, y, option.height);
        // Empty circle
        const baseline = y + option.block.baseline;
        doc.setDrawColor(120);
        doc.setLineWidth(0.3);
        doc.circle(26, baseline - 1.2, 2);
        label(doc, `${letter})`, 30, baseline);
        const end = y + option.height;
        if (option.block.lines.length > 0) y = flowText(doc, option.block, 36, y) + 1;
        if (option.pictures.length > 0) drawPictures(doc, option.pictures, 36, y, 60, 12);
        y = Math.max(end > PAGE_BOTTOM ? y : end, y);
      });
      y += 3;

      answerKey.push({
        text: `${correctLetters.join(', ')}) ${isolate(pair.answer.text)}${orAlternatives(pair)}`,
        pictures: pair.answer.pictures,
      });
    } else {
      // A false statement needs an answer that is really wrong for this card. If
      // the set has none, the statement stays true so the key is never wrong.
      const wrong = shuffleArray(
        getWrongOptionPool(pair.card, set.cards, groups, pair.answerSide).filter(
          (html) => !pair.validKeys.has(normalizeAnswer(html)),
        ),
      )[0];
      const isTrue = !wrong || Math.random() > 0.5;
      const shown = isTrue ? pair.answer : toContent(wrong);

      const bothPictures = !pair.question.text && !shown.text;
      const q = mention(pair.question, bothPictures ? 'the first picture below' : undefined);
      const a = mention(shown, bothPictures ? 'the last picture below' : undefined);
      const statement = askForTerm ? `${a} is the term for ${q}` : `${q} means ${a}`;
      drawQuestion(
        i + 1,
        `True or False: ${statement}`,
        [...pair.question.pictures, ...shown.pictures],
        8,
      );

      // True / False circles
      y = ensureRoom(doc, y, 8);
      doc.setDrawColor(120);
      doc.setLineWidth(0.3);
      doc.circle(28, y + 3, 2.5);
      label(doc, 'True', 33, y + 4);
      doc.circle(58, y + 3, 2.5);
      label(doc, 'False', 63, y + 4);
      y += 11;

      answerKey.push({ text: isTrue ? 'True' : 'False', pictures: [] });
    }
  });

  // Answer key page
  doc.addPage();
  y = header(doc, 'Answer Key — Test', set.title);
  answerKey.forEach((entry, i) => {
    const block = layoutText(doc, entry.text, 165, 10);
    const picturesH = picturesHeight(entry.pictures, 12);
    y = ensureRoom(doc, y, block.height + picturesH);
    label(doc, `${i + 1}.`, MARGIN, y + (block.lines.length > 0 ? block.baseline : 3.4), { bold: true });
    y = flowText(doc, block, 24, y);
    if (picturesH > 0) {
      y = ensureRoom(doc, y, picturesH);
      drawPictures(doc, entry.pictures, 24, y + 1, 60, 12);
      y += picturesH;
    }
    y += 3;
  });

  save(doc, 'test', set.title);
  return { missingImages };
}

// ---------------------------------------------------------------------------
// 2. Line Matching
// ---------------------------------------------------------------------------

export async function generateLineMatchingPDF(set: StudySet, config: PDFConfig): Promise<PDFResult> {
  const doc = await newDoc();
  const { pairs, missingImages } = await prepare(set, config);

  let y = header(doc, 'Line Matching Worksheet', set.title);
  label(doc, 'Draw a line from each item on the left to its match on the right.', MARGIN, y, { size: 9, gray: 120 });
  y += 8;
  label(doc, sideName(config.direction, 'question', 'Questions'), MARGIN, y, { bold: true });
  label(doc, sideName(config.direction, 'answer', 'Answers'), 125, y, { bold: true });
  y += 3;

  const cellTextW = 61;
  const rowGap = 4;
  const measure = (content: Content) => {
    const block = fitText(doc, content.text, cellTextW, 70, 10);
    return { block, pictures: content.pictures, height: Math.max(4.5, block.height) + picturesHeight(content.pictures, 14) };
  };
  const rows = pairs.map((pair) => ({ pair, left: measure(pair.question), right: measure(pair.answer) }));

  // A line cannot reach another sheet, so each page is matched within itself.
  // Fill a page only while its rows fit in the least lucky shuffle.
  const tallestShuffle = (page: typeof rows) => {
    const lefts = page.map((r) => r.left.height).sort((a, b) => a - b);
    const rights = page.map((r) => r.right.height).sort((a, b) => b - a);
    return lefts.reduce((sum, h, i) => sum + Math.max(h, rights[i]) + rowGap, 0);
  };
  const pages: (typeof rows)[] = [[]];
  for (const row of rows) {
    const page = pages[pages.length - 1];
    const room = PAGE_BOTTOM - (pages.length === 1 ? y : PAGE_TOP);
    if (page.length > 0 && (page.length >= 10 || tallestShuffle([...page, row]) > room)) {
      pages.push([row]);
    } else {
      page.push(row);
    }
  }

  const keyLines: string[] = [];
  let offset = 0;
  pages.forEach((page, p) => {
    if (p > 0) {
      doc.addPage();
      y = PAGE_TOP;
    }
    const answers = shuffleArray(page);

    page.forEach(({ left }, i) => {
      const { right } = answers[i];
      const rowH = Math.max(left.height, right.height);
      for (const [cell, x, name] of [
        [left, MARGIN, `${offset + i + 1}.`],
        [right, 125, `${columnLabel(offset + i)}.`],
      ] as const) {
        const hasText = cell.block.lines.length > 0;
        label(doc, name, x, y + (hasText ? cell.block.baseline : 3.4));
        drawText(doc, cell.block, x + 9, y);
        drawPictures(doc, cell.pictures, x + 9, y + cell.block.height + 1, cellTextW - 1, 14);
      }

      // Dotted connecting line
      doc.setDrawColor(200);
      doc.setLineDashPattern([1, 1], 0);
      doc.setLineWidth(0.2);
      doc.line(87, y + rowH / 2, 123, y + rowH / 2);
      doc.setLineDashPattern([], 0);
      y += rowH + rowGap;
    });

    page.forEach((row, i) => {
      const own = answers.indexOf(row);
      const others = answers.flatMap(({ pair }, ai) =>
        ai !== own && row.pair.validKeys.has(normalizeAnswer(pair.card[pair.answerSide]))
          ? [columnLabel(offset + ai)]
          : [],
      );
      keyLines.push(
        `${offset + i + 1} = ${columnLabel(offset + own)}${others.length > 0 ? ` (or ${others.join(', ')})` : ''}`,
      );
    });
    offset += page.length;
  });

  // Answer key
  doc.addPage();
  y = header(doc, 'Answer Key — Line Matching', set.title);
  keyLines.forEach((line) => {
    y = ensureRoom(doc, y, 7);
    label(doc, line, MARGIN, y + 4, { size: 11 });
    y += 7;
  });

  save(doc, 'matching-worksheet', set.title);
  return { missingImages };
}

// ---------------------------------------------------------------------------
// 3. Flashcards
// ---------------------------------------------------------------------------

export async function generateFlashcardsPDF(set: StudySet, config: PDFConfig): Promise<PDFResult> {
  const doc = await newDoc();
  const { pairs, missingImages } = await prepare(set, config, { allowOneSided: true });

  const cols = 2;
  const rows = 4;
  const perPage = cols * rows;
  const marginY = 15;
  const gapX = 6;
  const gapY = 2;
  const cardW = (PAGE_W - gapX) / cols; // ~87mm
  const cardH = (270 - marginY * 2) / rows; // ~60mm
  const halfH = cardH / 2;
  const pad = 4;

  pairs.forEach((pair, idx) => {
    const slot = idx % perPage;
    if (slot === 0) {
      if (idx > 0) doc.addPage();
      const title = fitText(doc, `${set.title} — Flashcards`, PAGE_W, 5, 8);
      drawText(doc, title, MARGIN, 7, { gray: 150 });
    }
    const x = MARGIN + (slot % cols) * (cardW + gapX);
    const y = marginY + Math.floor(slot / cols) * (cardH + gapY);

    // Card border (dashed)
    doc.setDrawColor(180);
    doc.setLineWidth(0.3);
    doc.setLineDashPattern([2, 2], 0);
    doc.roundedRect(x, y, cardW, cardH, 2, 2);

    // Dashed divider
    doc.setDrawColor(200);
    doc.setLineWidth(0.2);
    doc.setLineDashPattern([1.5, 1.5], 0);
    doc.line(x + 2, y + halfH, x + cardW - 2, y + halfH);
    doc.setLineDashPattern([], 0);

    label(doc, `#${idx + 1}`, x + cardW - 2, y + 4, { size: 7, gray: 180, align: 'right' });

    // Top half: prompt (bold). Bottom half: answer.
    drawBox(doc, pair.question, x + pad, y + 5, cardW - pad * 2, halfH - 7, { size: 10, bold: true, align: 'start' });
    drawBox(doc, pair.answer, x + pad, y + halfH + 2, cardW - pad * 2, halfH - 4, { size: 9, align: 'start' });
  });

  doc.setPage(1);
  label(doc, 'Cut along dashed lines to create individual flashcards.', 105, marginY + rows * (cardH + gapY) + 2, {
    size: 7,
    gray: 150,
    align: 'center',
  });

  save(doc, 'flashcards', set.title);
  return { missingImages };
}

// ---------------------------------------------------------------------------
// 4. Matching Game
// ---------------------------------------------------------------------------

export async function generateMatchingGamePDF(set: StudySet, config: PDFConfig): Promise<PDFResult> {
  const doc = await newDoc();
  const { pairs, missingImages } = await prepare(set, config);

  const cols = 3;
  const gapX = 3;
  const gapY = 3;
  const tileW = (PAGE_W - gapX * (cols - 1)) / cols; // ~58mm
  const tileH = 38;

  // Each pair produces a term tile (T) and a definition tile (D)
  const tiles = shuffleArray(
    pairs.flatMap((p, i) => {
      const answerIsTerm = p.answerSide === 'term';
      return [
        { content: p.question, isTerm: !answerIsTerm, matchNum: i + 1 },
        { content: p.answer, isTerm: answerIsTerm, matchNum: i + 1 },
      ];
    }),
  );

  // First page header
  label(doc, 'Matching Game', MARGIN, 16, { size: 14, bold: true });
  const subtitle = fitText(
    doc,
    `${set.title}  |  Cut out cards. Match each term (T) with its definition (D).`,
    PAGE_W,
    5,
    8,
  );
  drawText(doc, subtitle, MARGIN, 19, { gray: 120 });
  label(doc, 'Matching numbers in the corners can be used to verify correct pairs.', MARGIN, 27, { size: 8, gray: 120 });

  let y = 33;
  tiles.forEach((tile, i) => {
    const col = i % cols;
    if (col === 0) y = ensureRoom(doc, y, tileH + gapY);
    const x = MARGIN + col * (tileW + gapX);

    // Dashed border
    doc.setDrawColor(160);
    doc.setLineWidth(0.3);
    doc.setLineDashPattern([2, 1.5], 0);
    doc.roundedRect(x, y, tileW, tileH, 2, 2);
    doc.setLineDashPattern([], 0);

    // Type badge
    if (tile.isTerm) doc.setFillColor(59, 130, 246);
    else doc.setFillColor(16, 185, 129);
    doc.roundedRect(x + 2, y + 2, 8, 5, 1, 1, 'F');
    label(doc, tile.isTerm ? 'T' : 'D', x + 6, y + 5.5, { size: 7, bold: true, gray: 255, align: 'center' });

    // Match number
    label(doc, `#${tile.matchNum}`, x + tileW - 3, y + 5.5, { size: 6, gray: 190, align: 'right' });

    drawBox(doc, tile.content, x + 4, y + 8, tileW - 8, tileH - 10, { size: 9, bold: tile.isTerm });

    if (col === cols - 1) y += tileH + gapY;
  });

  // Instruction on first page
  doc.setPage(1);
  label(doc, 'Cut along dashed lines. Match term cards (T) with definition cards (D).', 105, 285, {
    size: 7,
    gray: 150,
    align: 'center',
  });

  save(doc, 'matching-game', set.title);
  return { missingImages };
}

// ---------------------------------------------------------------------------
// 5. Cut & Glue
// ---------------------------------------------------------------------------

export async function generateCutAndGluePDF(set: StudySet, config: PDFConfig): Promise<PDFResult> {
  const doc = await newDoc();
  const { pairs, missingImages } = await prepare(set, config);

  const pieces = sideName(config.direction, 'question', 'Pieces').toLowerCase();
  const targets = { terms: 'term', definitions: 'definition', pieces: 'text' }[
    sideName(config.direction, 'answer', 'Pieces').toLowerCase()
  ];

  // Section 1: answer sheet with glue spaces
  let y = header(doc, 'Cut & Glue Activity', set.title);
  label(doc, 'Name: ________________________________________', MARGIN, y);
  y += 6;
  label(doc, 'Date: _________________', MARGIN, y);
  y += 6;
  label(doc, `Cut out the ${pieces} and glue each one next to its matching ${targets}.`, MARGIN, y, {
    size: 9,
    gray: 120,
  });
  y += 5;

  const termCols = 3;
  const termGap = 4;
  const boxW = (PAGE_W - termGap * (termCols - 1)) / termCols; // ~57mm
  // Every piece gets the height of the tallest one, and so do the glue boxes.
  const pieceH = Math.min(
    40,
    Math.max(
      22,
      ...pairs.map(
        ({ question }) =>
          layoutText(doc, question.text, boxW - 6, 9, true).height + picturesHeight(question.pictures, 16) + 6,
      ),
    ),
  );
  const answerW = PAGE_W - boxW - 6 - 9;

  let rowsOnPage = 0;
  pairs.forEach((pair, i) => {
    const block = fitText(doc, pair.answer.text, answerW, 180, 10);
    const picturesH = picturesHeight(pair.answer.pictures, 14);
    const rowH = Math.max(pieceH, block.height + picturesH + 4);
    if (rowsOnPage === 8 || (rowsOnPage > 0 && y + rowH > PAGE_BOTTOM)) {
      doc.addPage();
      y = PAGE_TOP;
      rowsOnPage = 0;
    }
    rowsOnPage++;

    label(doc, `${i + 1}.`, MARGIN, y + (block.lines.length > 0 ? block.baseline : 3.4));
    drawText(doc, block, MARGIN + 9, y);
    drawPictures(doc, pair.answer.pictures, MARGIN + 9, y + block.height + 1, answerW, 14);

    // Glue box (right side)
    const boxX = MARGIN + PAGE_W - boxW;
    doc.setDrawColor(160);
    doc.setLineWidth(0.4);
    doc.roundedRect(boxX, y, boxW, rowH, 1.5, 1.5);
    label(doc, 'Glue here', boxX + boxW / 2, y + rowH / 2 + 1, { size: 7, gray: 210, align: 'center' });

    y += rowH + 4;
  });

  // Section 2: pieces to cut out
  doc.addPage();
  label(doc, 'Cut Out & Glue', MARGIN, 16, { size: 14, bold: true });
  label(doc, `Cut along the dotted lines. Glue each one next to its matching ${targets}.`, MARGIN, 22, {
    size: 8,
    gray: 120,
  });

  // Dashed divider
  doc.setDrawColor(150);
  doc.setLineWidth(0.4);
  doc.setLineDashPattern([2, 2], 0);
  doc.line(MARGIN, 25, MARGIN + PAGE_W, 25);
  doc.setLineDashPattern([], 0);

  y = 30;
  shuffleArray(pairs).forEach((pair, i) => {
    const col = i % termCols;
    if (col === 0) y = ensureRoom(doc, y, pieceH + termGap);
    const x = MARGIN + col * (boxW + termGap);

    // Dotted border (heavier for cutting)
    doc.setDrawColor(80);
    doc.setLineWidth(0.5);
    doc.setLineDashPattern([2, 2], 0);
    doc.roundedRect(x, y, boxW, pieceH, 1.5, 1.5);
    doc.setLineDashPattern([], 0);

    drawBox(doc, pair.question, x + 3, y + 2, boxW - 6, pieceH - 4, { size: 9, bold: true });
    if (col === termCols - 1) y += pieceH + termGap;
  });

  // Instruction at bottom of cut page
  label(doc, 'Cut along dotted lines, then glue each one next to its matching pair.', 105, 285, {
    size: 7,
    gray: 150,
    align: 'center',
  });

  // Answer key
  doc.addPage();
  y = header(doc, 'Answer Key — Cut & Glue', set.title);
  pairs.forEach((pair, i) => {
    const text = `${isolate(pair.question.text) || '(picture)'} = ${isolate(pair.answer.text) || '(picture)'}${orAlternatives(pair)}`;
    const block = layoutText(doc, text, 165, 10);
    y = ensureRoom(doc, y, block.height);
    label(doc, `${i + 1}.`, MARGIN, y + block.baseline);
    y = flowText(doc, block, 24, y) + 3;
  });

  save(doc, 'cut-and-glue', set.title);
  return { missingImages };
}

// ---------------------------------------------------------------------------
// 6. Lift the Flap
// ---------------------------------------------------------------------------

export async function generateLiftTheFlapPDF(set: StudySet, config: PDFConfig): Promise<PDFResult> {
  const doc = await newDoc();
  const { pairs, missingImages } = await prepare(set, config);

  const marginX = 12;
  const contentW = 210 - marginX * 2; // 186mm
  const cellH = 28;
  const gapY = 4;
  const glueStripW = 10;
  const itemsPerPage = Math.floor((270 - 25) / (cellH + gapY)); // 7

  // Process pairs in chunks for page pairs
  for (let start = 0; start < pairs.length; start += itemsPerPage) {
    const chunk = pairs.slice(start, start + itemsPerPage);

    // --- Page 1 of pair: Base Sheet (Answers) ---
    if (start > 0) doc.addPage();
    drawText(doc, fitText(doc, set.title, contentW, 7, 11, true), marginX, 9);
    label(doc, 'Base Sheet — Answers are revealed when flaps are lifted', marginX, 20, { size: 7, gray: 120 });

    chunk.forEach((pair, i) => {
      const y = 25 + i * (cellH + gapY);
      const stripX = marginX + contentW - glueStripW;

      // Glue strip (right side), then the cell border over it
      doc.setFillColor(230, 230, 230);
      doc.rect(stripX, y, glueStripW, cellH, 'F');
      doc.setDrawColor(180);
      doc.setLineWidth(0.3);
      doc.rect(marginX, y, contentW, cellH);
      doc.line(stripX, y, stripX, y + cellH);

      // "GLUE HERE" rotated text. jsPDF centers before it rotates, so center by hand.
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(6);
      doc.setTextColor(160);
      doc.text('GLUE HERE', stripX + glueStripW / 2 + 0.7, y + (cellH + doc.getTextWidth('GLUE HERE')) / 2, {
        angle: 90,
      });
      doc.setTextColor(0);

      drawBox(doc, pair.answer, marginX + 4, y + 2, contentW - glueStripW - 8, cellH - 4, { size: 9, align: 'start' });
    });

    // --- Page 2 of pair: Flap Sheet (Questions) ---
    doc.addPage();
    label(
      doc,
      'Cut along the dotted lines. Apply glue to the shaded strip on the base sheet, then press the flap onto the matching cell.',
      marginX,
      14,
      { size: 7, gray: 120 },
    );

    chunk.forEach((pair, i) => {
      const y = 25 + i * (cellH + gapY);
      // Flap border (dashed — cut line)
      doc.setDrawColor(80);
      doc.setLineWidth(0.4);
      doc.setLineDashPattern([2, 2], 0);
      doc.rect(marginX, y, contentW, cellH);
      doc.setLineDashPattern([], 0);
      drawBox(doc, pair.question, marginX + 5, y + 2, contentW - 10, cellH - 4, { size: 9, bold: true });
    });
  }

  save(doc, 'lift-the-flap', set.title);
  return { missingImages };
}
