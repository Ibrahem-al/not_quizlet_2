import coreUrl from 'tesseract.js-core/tesseract-core-simd-lstm.wasm.js?url';
import workerUrl from 'tesseract.js/dist/worker.min.js?url';
import { lineFromWords } from '@/lib/ocrParser';

// ============================================================
// Reads text from a photo on the user's own device; the photo is never sent
// anywhere. The reader (4 MB) is only downloaded when someone uses it, and the
// language files come from the public CDN of tesseract.js and are then kept.
// ============================================================

export type PhotoLanguage = 'eng' | 'ara' | 'ara+eng';

/** Large enough for small print, small enough for a phone's memory. */
const MAX_SIDE = 2400;

async function prepare(file: File): Promise<HTMLCanvasElement> {
  // Also turns photos the way they were taken.
  const image = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const scale = Math.min(1, MAX_SIDE / Math.max(image.width, image.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(image.width * scale);
  canvas.height = Math.round(image.height * scale);
  const context = canvas.getContext('2d');
  if (!context) throw new Error('No canvas');
  context.fillStyle = '#ffffff'; // behind transparent pictures
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  image.close();
  return canvas;
}

export async function readPhoto(
  file: File,
  language: PhotoLanguage,
  onProgress: (share: number, reading: boolean) => void,
  signal: AbortSignal,
): Promise<string> {
  const canvas = await prepare(file);
  const { createWorker, OEM, PSM } = await import('tesseract.js');
  signal.throwIfAborted();
  // Without errorHandler a failed download would never settle or be reported.
  let fail: (reason: unknown) => void = () => {};
  const failed = new Promise<never>((_, reject) => {
    fail = reject;
  });
  signal.addEventListener('abort', () => fail(signal.reason), { once: true });
  const starting = createWorker(language.split('+'), OEM.LSTM_ONLY, {
    workerPath: workerUrl,
    corePath: coreUrl,
    workerBlobURL: false,
    logger: (m) => onProgress(m.progress, m.status === 'recognizing text'),
    errorHandler: (error) => fail(error),
  });
  try {
    const worker = await Promise.race([starting, failed]);
    // One block read line by line, so both columns of a list stay together.
    await worker.setParameters({ tessedit_pageseg_mode: PSM.SINGLE_BLOCK });
    const { data } = await Promise.race([
      worker.recognize(canvas, {}, { blocks: true }),
      failed,
    ]);
    return (data.blocks ?? [])
      .flatMap((block) => block.paragraphs)
      .flatMap((paragraph) => paragraph.lines)
      .map((line) => lineFromWords(line.words))
      .filter(Boolean)
      .join('\n');
  } finally {
    starting.then((worker) => worker.terminate()).catch(() => {});
  }
}
