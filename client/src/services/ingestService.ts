/**
 * Runs the page-by-page reading of a scanned / photographed document against
 * /api/ingest (see docs/ocr-plan.md). The browser renders and sends one page
 * at a time; the server OCRs and stores each page as it arrives, so a dropped
 * connection only costs the page in flight and re-uploading the same file
 * resumes where it stopped.
 */
import { ApiService } from './apiService';
import type { PreparedDocument } from '@/utils/pageExtractor';

/** Pages sent at once. Matches the server's per-user limit with headroom. */
const CONCURRENCY = 3;
const MAX_ATTEMPTS = 3;
/** Client-side mirror of the server's INGEST_MAX_PAGES (the server has the final say) */
export const MAX_SCANNED_PAGES = 50;

export interface IngestProgress {
  /** Pages finished (text-layer pages count as finished from the start) */
  done: number;
  total: number;
  /** Pages that needed OCR, and how many of those are finished */
  ocrTotal: number;
  ocrDone: number;
  failed: number;
  /** Scanned pages already read on an earlier attempt (continuing an interrupted upload) */
  resumedPages?: number;
}

export interface IngestResult {
  jobId: string;
  text: string;
  totalPages: number;
  ocrPages: number;
  failedPages: number[];
  /** Words the AI was unsure about / couldn't read (kept for the review screen) */
  uncertain: number;
  illegible: number;
}

class HttpError extends Error {
  constructor(message: string, public status: number, public retryable: boolean, public retryAfterMs?: number) {
    super(message);
  }
}

async function call<T>(method: 'post' | 'put', url: string, body: unknown, signal?: AbortSignal): Promise<T> {
  let res: Response;
  try {
    res = method === 'post' ? await ApiService.post(url, body, { signal }) : await ApiService.put(url, body, { signal });
  } catch (err) {
    if (signal?.aborted) throw err; // cancelled by the student: stop, don't retry
    throw new HttpError('Network error', 0, true); // offline / connection dropped
  }
  if (res.ok) return res.json();

  let message = `Request failed (${res.status})`;
  let retryable = res.status === 429 || res.status >= 500;
  try {
    const data = await res.json();
    if (typeof data?.message === 'string') message = data.message;
    if (typeof data?.retryable === 'boolean') retryable = data.retryable;
  } catch {
    // non-JSON error body
  }
  const retryAfter = Number(res.headers.get('Retry-After'));
  throw new HttpError(message, res.status, retryable, Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : undefined);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Read every page of a prepared document through the server and return the
 * joined text. Text-layer pages are sent in the first request; only scanned
 * pages are rendered and OCR'd.
 */
export async function ingestDocument(
  doc: PreparedDocument,
  opts: { handwritten?: boolean; signal?: AbortSignal; onProgress?: (p: IngestProgress) => void } = {}
): Promise<IngestResult> {
  if (doc.totalPages > MAX_SCANNED_PAGES) {
    throw new Error(
      `This document has ${doc.totalPages} pages. Scanned documents are limited to ${MAX_SCANNED_PAGES} pages per upload for now — split it into parts (e.g. by topic) and upload each one.`
    );
  }

  const signal = opts.signal;
  const job = await call<{
    jobId: string;
    resumed: boolean;
    maxImageBytes: number;
    pages: Array<{ page_number: number; source: string; status: string }>;
  }>('post', '/api/ingest/jobs', {
    filename: doc.filename,
    fingerprint: doc.fingerprint,
    totalPages: doc.totalPages,
    handwritten: !!opts.handwritten,
    textPages: Array.from(doc.textPages, ([page, text]) => ({ page, text })),
  }, signal);

  // On resume, skip pages the server already has
  const alreadyDone = new Set(job.pages.filter((p) => p.status === 'done').map((p) => p.page_number));
  const todo = doc.imagePages.filter((n) => !alreadyDone.has(n));

  const resumedPages = doc.imagePages.length - todo.length;
  const progress: IngestProgress = {
    total: doc.totalPages,
    done: doc.totalPages - todo.length,
    ocrTotal: doc.imagePages.length,
    ocrDone: resumedPages,
    failed: 0,
    ...(resumedPages > 0 ? { resumedPages } : {}),
  };
  opts.onProgress?.({ ...progress });

  let fatal: Error | null = null;
  let next = 0;

  const readPage = async (pageNumber: number) => {
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      if (signal?.aborted) return false;
      try {
        // Re-render on each attempt rather than keeping images in memory
        const image = await doc.renderPage(pageNumber);
        if (image.bytes > job.maxImageBytes) {
          throw new HttpError(`Page ${pageNumber} is too large to send`, 413, false);
        }
        await call('put', `/api/ingest/jobs/${job.jobId}/pages/${pageNumber}`, {
          image: { base64: image.base64, mimeType: image.mimeType },
        }, signal);
        return true;
      } catch (err) {
        if (signal?.aborted) return false;
        const e = err instanceof HttpError ? err : new HttpError(String((err as Error)?.message ?? err), 0, false);
        // Auth/limit/not-found errors won't get better by retrying: stop the whole job
        if ([401, 403, 404, 409].includes(e.status)) {
          fatal = e;
          return false;
        }
        if (!e.retryable || attempt === MAX_ATTEMPTS) {
          console.warn(`Page ${pageNumber} could not be read: ${e.message}`);
          return false;
        }
        await sleep(e.retryAfterMs ?? 1500 * 2 ** (attempt - 1) + Math.random() * 500);
      }
    }
    return false;
  };

  await Promise.all(
    Array.from({ length: Math.min(CONCURRENCY, todo.length) }, async () => {
      while (!fatal && !signal?.aborted && next < todo.length) {
        const pageNumber = todo[next++];
        const ok = await readPage(pageNumber);
        if (signal?.aborted) return;
        if (ok) {
          progress.done++;
          progress.ocrDone++;
        } else {
          progress.failed++;
        }
        opts.onProgress?.({ ...progress });
      }
    })
  );

  if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
  if (fatal) throw fatal;

  return call<IngestResult>('post', `/api/ingest/jobs/${job.jobId}/complete`, {}, signal);
}
