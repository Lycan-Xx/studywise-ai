/**
 * Splits an upload into pages and decides, per page, whether its text can be
 * read directly (PDF text layer) or it needs OCR (scanned page, photo).
 *
 * Pages are rendered one at a time and the canvas is released straight after,
 * so a 50-page scan doesn't hold 50 images in memory on a low-end phone.
 */
import { loadPdfDocument, textItemsToText } from './documentProcessor';
import type { PDFDocumentProxy } from 'pdfjs-dist';

/** A page with fewer non-space characters than this in its text layer is treated as scanned */
export const MIN_TEXT_LAYER_CHARS = 40;
/** Long side of a rendered page, in pixels (≈ 140 dpi for A4: enough for handwriting) */
export const RENDER_LONG_SIDE = 1600;
const JPEG_QUALITY = 0.82;

export const IMAGE_EXTENSIONS = ['.jpg', '.jpeg', '.png', '.webp'];

export function isImageFile(file: File): boolean {
  const name = file.name.toLowerCase();
  return file.type.startsWith('image/') || IMAGE_EXTENSIONS.some((ext) => name.endsWith(ext));
}

export interface PageImage {
  base64: string;
  mimeType: 'image/jpeg';
  bytes: number;
}

export interface PreparedDocument {
  filename: string;
  /** Identifies the same upload again, so an interrupted job can resume */
  fingerprint: string;
  totalPages: number;
  /** Page number → text, for pages with a usable text layer */
  textPages: Map<number, string>;
  /** Pages that need OCR, ascending */
  imagePages: number[];
  renderPage(pageNumber: number): Promise<PageImage>;
  close(): void;
}

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

function fingerprintOf(files: File[]): Promise<string> {
  return sha256(files.map((f) => `${f.name}|${f.size}|${f.lastModified}`).join('\n'));
}

function canvasToJpeg(canvas: HTMLCanvasElement): Promise<PageImage> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) return reject(new Error('Could not encode the page image'));
        const reader = new FileReader();
        reader.onload = () => {
          const url = String(reader.result);
          resolve({ base64: url.slice(url.indexOf(',') + 1), mimeType: 'image/jpeg', bytes: blob.size });
        };
        reader.onerror = () => reject(reader.error ?? new Error('Could not read the page image'));
        reader.readAsDataURL(blob);
      },
      'image/jpeg',
      JPEG_QUALITY
    );
  });
}

function releaseCanvas(canvas: HTMLCanvasElement) {
  // Browsers (Safari especially) keep canvas memory until the size is zeroed
  canvas.width = 0;
  canvas.height = 0;
}

function newCanvas(width: number, height: number) {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width));
  canvas.height = Math.max(1, Math.round(height));
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) throw new Error('Canvas is not available in this browser');
  ctx.fillStyle = '#ffffff'; // transparent PDF backgrounds would turn black in JPEG
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  return { canvas, ctx };
}

// ─── PDF ────────────────────────────────────────────────────────────────────

async function preparePdf(file: File, onScan?: (done: number, total: number) => void): Promise<PreparedDocument> {
  const pdf: PDFDocumentProxy = await loadPdfDocument(await file.arrayBuffer());
  const textPages = new Map<number, string>();
  const imagePages: number[] = [];

  for (let n = 1; n <= pdf.numPages; n++) {
    let text = '';
    try {
      const page = await pdf.getPage(n);
      text = textItemsToText((await page.getTextContent()).items);
      page.cleanup();
    } catch (err) {
      console.warn(`Could not read the text layer of page ${n}; it will be OCR'd`, err);
    }
    if (text.replace(/\s/g, '').length >= MIN_TEXT_LAYER_CHARS) textPages.set(n, text);
    else imagePages.push(n);
    onScan?.(n, pdf.numPages);
  }

  return {
    filename: file.name,
    fingerprint: await fingerprintOf([file]),
    totalPages: pdf.numPages,
    textPages,
    imagePages,
    async renderPage(pageNumber) {
      const page = await pdf.getPage(pageNumber);
      const base = page.getViewport({ scale: 1 });
      const scale = Math.min(4, RENDER_LONG_SIDE / Math.max(base.width, base.height));
      const viewport = page.getViewport({ scale });
      const { canvas, ctx } = newCanvas(viewport.width, viewport.height);
      try {
        await page.render({ canvasContext: ctx, viewport, canvas }).promise;
        return await canvasToJpeg(canvas);
      } finally {
        releaseCanvas(canvas);
        page.cleanup();
      }
    },
    close() {
      pdf.destroy().catch(() => undefined);
    },
  };
}

// ─── Photos ─────────────────────────────────────────────────────────────────

async function renderImageFile(file: File): Promise<PageImage> {
  // imageOrientation applies the phone's EXIF rotation, so pages aren't sideways
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' } as ImageBitmapOptions);
  try {
    const scale = Math.min(1, RENDER_LONG_SIDE / Math.max(bitmap.width, bitmap.height));
    const { canvas, ctx } = newCanvas(bitmap.width * scale, bitmap.height * scale);
    try {
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      return await canvasToJpeg(canvas);
    } finally {
      releaseCanvas(canvas);
    }
  } finally {
    bitmap.close();
  }
}

async function prepareImages(files: File[]): Promise<PreparedDocument> {
  return {
    filename: files.length === 1 ? files[0].name : `${files[0].name} (+${files.length - 1} photos)`,
    fingerprint: await fingerprintOf(files),
    totalPages: files.length,
    textPages: new Map(),
    imagePages: files.map((_, i) => i + 1),
    renderPage: (pageNumber) => renderImageFile(files[pageNumber - 1]),
    close() {},
  };
}

/**
 * Open a PDF, or one or more photos (each photo is one page, in the order given).
 * onScan reports progress while a PDF's text layer is checked page by page.
 */
export async function prepareDocument(
  files: File[],
  onScan?: (done: number, total: number) => void
): Promise<PreparedDocument> {
  if (!files.length) throw new Error('No file selected');
  if (files.every(isImageFile)) return prepareImages(files);
  if (files.length === 1 && (files[0].type === 'application/pdf' || files[0].name.toLowerCase().endsWith('.pdf'))) {
    return preparePdf(files[0], onScan);
  }
  throw new Error('Upload either one PDF or one or more photos');
}

/** Text of a document whose pages all have a text layer (no OCR needed). */
export function joinTextPages(doc: PreparedDocument): string {
  return Array.from({ length: doc.totalPages }, (_, i) => doc.textPages.get(i + 1) ?? '')
    .filter(Boolean)
    .join('\n\n');
}
