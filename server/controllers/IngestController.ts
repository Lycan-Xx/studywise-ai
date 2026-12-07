import { Request, Response } from 'express';
import { createHash } from 'node:crypto';
import { supabase } from '../lib/supabase.js';
import { ocrPage, OcrError } from '../services/ocr/OcrService.js';

/**
 * Page-by-page ingestion of documents that need OCR (scanned PDFs, photos,
 * handwritten notes). The browser drives the loop: it creates a job, sends the
 * text-layer pages in one go, then sends image pages one at a time; every page
 * is stored as soon as it's read, so nothing is lost if the connection drops.
 * See docs/ocr-plan.md.
 */

const MAX_PAGES = Number(process.env.INGEST_MAX_PAGES ?? 50);
const MAX_IMAGE_BYTES = Number(process.env.INGEST_MAX_IMAGE_BYTES ?? 4 * 1024 * 1024);
const MAX_TEXT_PAGE_CHARS = 100_000;
/** OCR requests one user may have running at once (protects the API budget) */
const MAX_CONCURRENT_OCR_PER_USER = 4;
const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);

const inFlight = new Map<string, number>();

interface JobRow {
  id: string;
  user_id: string;
  filename: string;
  total_pages: number;
  handwritten: boolean;
  status: 'processing' | 'completed' | 'cancelled';
}

async function loadOwnJob(jobId: string, userId: string): Promise<JobRow | null> {
  const { data } = await supabase
    .from('ingest_jobs')
    .select('id, user_id, filename, total_pages, handwritten, status')
    .eq('id', jobId)
    .eq('user_id', userId)
    .maybeSingle();
  return (data as JobRow) ?? null;
}

function pageNumberParam(raw: string, total: number): number | null {
  const n = Number(raw);
  return Number.isInteger(n) && n >= 1 && n <= total ? n : null;
}

/** Text that goes into the course: resolve best guesses, mark unreadable gaps. */
export function textForCourse(raw: string): string {
  return raw
    .replace(/\[\?([^\]\n]+)\]/g, '$1')
    .replace(/\[illegible\]/gi, '…')
    .trim();
}

export class IngestController {
  /**
   * POST /api/ingest/jobs
   * { filename, fingerprint, totalPages, handwritten?, textPages?: [{ page, text }] }
   * Creates a job, or resumes the unfinished job for the same file.
   */
  static async createJob(req: Request, res: Response) {
    try {
      const userId = req.user!.id;
      const { filename, fingerprint, totalPages, handwritten, textPages } = req.body ?? {};

      if (typeof filename !== 'string' || !filename.trim() || typeof fingerprint !== 'string' || !fingerprint) {
        return res.status(400).json({ message: 'filename and fingerprint are required' });
      }
      if (!Number.isInteger(totalPages) || totalPages < 1) {
        return res.status(400).json({ message: 'totalPages must be a positive integer' });
      }
      if (totalPages > MAX_PAGES) {
        return res.status(413).json({
          message: `This document has ${totalPages} pages. Scanned documents are limited to ${MAX_PAGES} pages per upload for now — split it into parts (e.g. by topic) and upload each one.`,
          maxPages: MAX_PAGES,
        });
      }
      const pagesIn: Array<{ page: number; text: string }> = Array.isArray(textPages) ? textPages : [];
      for (const p of pagesIn) {
        if (!Number.isInteger(p?.page) || p.page < 1 || p.page > totalPages || typeof p.text !== 'string') {
          return res.status(400).json({ message: 'Invalid textPages entry' });
        }
        if (p.text.length > MAX_TEXT_PAGE_CHARS) {
          return res.status(413).json({ message: `Page ${p.page} has too much text` });
        }
      }

      // Same user + same file + still unfinished → resume it
      const fp = createHash('sha256').update(fingerprint).digest('hex');
      let { data: job } = await supabase
        .from('ingest_jobs')
        .select('id, total_pages')
        .eq('user_id', userId)
        .eq('file_fingerprint', fp)
        .eq('status', 'processing')
        .eq('total_pages', totalPages)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();
      const resumed = !!job;

      if (!job) {
        const { data: created, error } = await supabase
          .from('ingest_jobs')
          .insert({
            user_id: userId,
            filename: filename.trim().slice(0, 255),
            file_fingerprint: fp,
            total_pages: totalPages,
            handwritten: !!handwritten,
          })
          .select('id, total_pages')
          .single();
        if (error || !created) throw error ?? new Error('Failed to create ingest job');
        job = created;
      } else if (handwritten !== undefined) {
        await supabase.from('ingest_jobs').update({ handwritten: !!handwritten, updated_at: new Date().toISOString() }).eq('id', job.id);
      }

      if (pagesIn.length) {
        const { error } = await supabase.from('ingest_pages').upsert(
          pagesIn.map((p) => ({
            job_id: job!.id,
            page_number: p.page,
            source: 'text',
            status: 'done',
            text: p.text,
            updated_at: new Date().toISOString(),
          })),
          { onConflict: 'job_id,page_number' }
        );
        if (error) throw error;
      }

      const { data: pages } = await supabase
        .from('ingest_pages')
        .select('page_number, source, status')
        .eq('job_id', job.id)
        .order('page_number');

      return res.status(resumed ? 200 : 201).json({
        jobId: job.id,
        resumed,
        maxPages: MAX_PAGES,
        maxImageBytes: MAX_IMAGE_BYTES,
        pages: pages ?? [],
      });
    } catch (error) {
      console.error('Create ingest job error:', error);
      return res.status(500).json({ message: 'Could not start reading this document' });
    }
  }

  /** GET /api/ingest/jobs/:jobId — job and page statuses (text with ?text=1) */
  static async getJob(req: Request, res: Response) {
    try {
      const job = await loadOwnJob(req.params.jobId, req.user!.id);
      if (!job) return res.status(404).json({ message: 'Not found' });

      const columns = 'page_number, source, status, model, uncertain_count, illegible_count, attempts, error' +
        (req.query.text === '1' ? ', text' : '');
      const { data: pages } = await supabase
        .from('ingest_pages')
        .select(columns)
        .eq('job_id', job.id)
        .order('page_number');

      return res.json({ job, pages: pages ?? [] });
    } catch (error) {
      console.error('Get ingest job error:', error);
      return res.status(500).json({ message: 'Failed to load job' });
    }
  }

  /**
   * PUT /api/ingest/jobs/:jobId/pages/:page
   * { image: { base64, mimeType } }  → OCR it
   * { text }                         → store an edited / text-layer page
   * An image page that is already done is returned as is (no second OCR
   * charge) unless ?force=1.
   */
  static async putPage(req: Request, res: Response) {
    const userId = req.user!.id;
    let counted = false;
    try {
      const job = await loadOwnJob(req.params.jobId, userId);
      if (!job) return res.status(404).json({ message: 'Not found' });
      if (job.status !== 'processing') return res.status(409).json({ message: 'This document is already finished' });

      const page = pageNumberParam(req.params.page, job.total_pages);
      if (!page) return res.status(400).json({ message: 'Invalid page number' });

      const { image, text } = req.body ?? {};

      if (typeof text === 'string') {
        if (text.length > MAX_TEXT_PAGE_CHARS) return res.status(413).json({ message: 'Page text too long' });
        const { data, error } = await supabase
          .from('ingest_pages')
          .upsert(
            { job_id: job.id, page_number: page, source: 'text', status: 'done', text, error: null, updated_at: new Date().toISOString() },
            { onConflict: 'job_id,page_number' }
          )
          .select('page_number, source, status, uncertain_count, illegible_count')
          .single();
        if (error) throw error;
        return res.json(data);
      }

      if (!image || typeof image.base64 !== 'string' || !IMAGE_TYPES.has(image.mimeType)) {
        return res.status(400).json({ message: 'Send { image: { base64, mimeType } } (JPEG, PNG or WebP) or { text }' });
      }
      const bytes = Math.floor((image.base64.length * 3) / 4);
      if (bytes > MAX_IMAGE_BYTES) {
        return res.status(413).json({ message: `Page image is ${(bytes / 1e6).toFixed(1)} MB; the limit is ${(MAX_IMAGE_BYTES / 1e6).toFixed(0)} MB` });
      }

      const { data: existing } = await supabase
        .from('ingest_pages')
        .select('page_number, source, status, uncertain_count, illegible_count, attempts')
        .eq('job_id', job.id)
        .eq('page_number', page)
        .maybeSingle();
      if (existing?.status === 'done' && existing.source === 'ocr' && req.query.force !== '1') {
        return res.json(existing);
      }

      const running = inFlight.get(userId) ?? 0;
      if (running >= MAX_CONCURRENT_OCR_PER_USER) {
        res.setHeader('Retry-After', '3');
        return res.status(429).json({ message: 'Too many pages at once', retryable: true });
      }
      inFlight.set(userId, running + 1);
      counted = true;

      const attempts = (existing?.attempts ?? 0) + 1;
      try {
        const result = await ocrPage(
          { base64: image.base64, mimeType: image.mimeType },
          { handwritten: job.handwritten, hint: job.filename.replace(/\.[^/.]+$/, '') }
        );
        const { data, error } = await supabase
          .from('ingest_pages')
          .upsert(
            {
              job_id: job.id,
              page_number: page,
              source: 'ocr',
              status: 'done',
              text: result.text,
              model: result.model,
              uncertain_count: result.uncertainCount,
              illegible_count: result.illegibleCount,
              attempts,
              error: null,
              latency_ms: result.latencyMs,
              cost_usd: result.costUsd ?? null,
              updated_at: new Date().toISOString(),
            },
            { onConflict: 'job_id,page_number' }
          )
          .select('page_number, source, status, uncertain_count, illegible_count')
          .single();
        if (error) throw error;
        return res.json(data);
      } catch (err) {
        if (!(err instanceof OcrError)) throw err;
        await supabase.from('ingest_pages').upsert(
          {
            job_id: job.id,
            page_number: page,
            source: 'ocr',
            status: 'failed',
            attempts,
            error: err.message.slice(0, 1000),
            updated_at: new Date().toISOString(),
          },
          { onConflict: 'job_id,page_number' }
        );
        console.error(`OCR failed for job ${job.id} page ${page}:`, err.message);
        return res.status(502).json({ message: `Couldn't read page ${page}`, retryable: err.retryable });
      }
    } catch (error) {
      console.error('Ingest page error:', error);
      return res.status(500).json({ message: 'Failed to save page', retryable: true });
    } finally {
      if (counted) {
        const n = (inFlight.get(userId) ?? 1) - 1;
        if (n <= 0) inFlight.delete(userId);
        else inFlight.set(userId, n);
      }
    }
  }

  /**
   * POST /api/ingest/jobs/:jobId/complete
   * Joins the pages in order and returns the text for course creation.
   * Pages that are missing or failed are skipped and listed.
   */
  static async complete(req: Request, res: Response) {
    try {
      const job = await loadOwnJob(req.params.jobId, req.user!.id);
      if (!job) return res.status(404).json({ message: 'Not found' });

      const { data: pages, error } = await supabase
        .from('ingest_pages')
        .select('page_number, source, status, text, uncertain_count, illegible_count')
        .eq('job_id', job.id)
        .order('page_number');
      if (error) throw error;

      const byNumber = new Map((pages ?? []).map((p: any) => [p.page_number, p]));
      const parts: string[] = [];
      const failedPages: number[] = [];
      let ocrPages = 0;
      let uncertain = 0;
      let illegible = 0;
      for (let n = 1; n <= job.total_pages; n++) {
        const p: any = byNumber.get(n);
        if (!p || p.status !== 'done') {
          failedPages.push(n);
          continue;
        }
        if (p.source === 'ocr') ocrPages++;
        uncertain += p.uncertain_count ?? 0;
        illegible += p.illegible_count ?? 0;
        const text = textForCourse(p.text ?? '');
        if (text) parts.push(text);
      }

      const text = parts.join('\n\n');
      if (!text.trim()) {
        return res.status(422).json({
          message: 'No readable text was found in this document. If it is a photo, try a sharper, well-lit picture.',
          failedPages,
        });
      }

      await supabase
        .from('ingest_jobs')
        .update({ status: 'completed', updated_at: new Date().toISOString() })
        .eq('id', job.id);

      return res.json({ jobId: job.id, text, totalPages: job.total_pages, ocrPages, failedPages, uncertain, illegible });
    } catch (error) {
      console.error('Complete ingest job error:', error);
      return res.status(500).json({ message: 'Failed to finish reading this document' });
    }
  }
}
