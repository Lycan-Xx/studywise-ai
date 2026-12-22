// @/utils/documentProcessor.ts
import * as pdfjsLib from "pdfjs-dist";
// Import the worker that ships inside the installed pdfjs-dist package. Vite
// fingerprints and emits it, and its version is always identical to the API —
// so it can never drift into a "The API version X does not match the Worker
// version Y" failure the way a hand-copied public/ worker can.
import pdfWorkerSrc from "pdfjs-dist/build/pdf.worker.min.mjs?url";

// ─── Heading detection types ───────────────────────────────────────────────────

/**
 * A structural heading detected in the source document before AI processing.
 * Passing these to the server lets the AI confirm structure rather than guess it.
 */
export interface DetectedHeading {
  text: string;
  /** 1 = major (H1 / Chapter), 2 = section (H2), 3 = subsection (H3) */
  level: number;
  /** Character offset in the full extracted text string */
  position: number;
}

/**
 * What processFile now returns — text plus any structural hints we could extract
 * for free from the document format (docx HTML tags, markdown #, numbered sections).
 */
export interface ProcessedDocument {
  text: string;
  headings: DetectedHeading[];
  /** How headings were found — lets the server know how much to trust them */
  detectionMethod: 'html' | 'markdown' | 'heuristic' | 'none';
}

// Configure the PDF.js worker. Primary source is the worker bundled with the
// installed pdfjs-dist (version-matched, served from our own origin, no
// external dependency). The CDN is only a last-resort fallback.
const CDN_URL = `https://cdnjs.cloudflare.com/ajax/libs/pdf.js/${pdfjsLib.version}/pdf.worker.min.js`;

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerSrc;
console.log('PDF.js worker configured (bundled, version-matched):', pdfWorkerSrc);
console.log('PDF.js worker fallback (CDN):', CDN_URL);

/**
 * Load a PDF with PDF.js. If the bundled worker fails, retry once with the CDN
 * worker, then always restore the bundled worker so a single transient failure
 * can't pin the whole session to the (less reliable) CDN.
 */
export async function loadPdfDocument(data: ArrayBuffer): Promise<pdfjsLib.PDFDocumentProxy> {
  try {
    // PDF.js may detach the buffer it's given; keep the original for the retry
    return await pdfjsLib.getDocument({ data: data.slice(0) }).promise;
  } catch (e) {
    console.warn('PDF.js bundled worker load error, retrying with CDN worker…', e);
    pdfjsLib.GlobalWorkerOptions.workerSrc = CDN_URL;
    try {
      return await pdfjsLib.getDocument({ data: data.slice(0) }).promise;
    } finally {
      pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerSrc;
    }
  }
}

/**
 * Turn a page's text items into text, keeping line breaks (PDF.js marks them
 * with hasEOL). Joining everything with spaces lost every line break, which
 * made headings impossible to detect.
 */
export function textItemsToText(items: Array<{ str?: string; hasEOL?: boolean }>): string {
  let out = '';
  for (const item of items) {
    if (typeof item.str !== 'string') continue; // marked-content entries
    out += item.str;
    out += item.hasEOL ? '\n' : (item.str && !item.str.endsWith(' ') ? ' ' : '');
  }
  return out
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export class DocumentProcessor {
  /**
   * Check if a file type is supported
   */
  static isSupported(file: File): boolean {
    const supportedTypes = [
      'text/plain',
      'text/markdown',
      'application/pdf',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      // Legacy .doc (application/msword) is binary; mammoth can only read .docx
    ];
    
    const supportedExtensions = ['.txt', '.md', '.pdf', '.docx'];
    
    return supportedTypes.includes(file.type) || 
           supportedExtensions.some(ext => file.name.toLowerCase().endsWith(ext));
  }

  /**
   * Process different file types and extract text + structural headings.
   * Returns a ProcessedDocument instead of a plain string so callers can pass
   * detected headings to the server as module boundary hints.
   */
  static async processFile(file: File): Promise<ProcessedDocument> {
    try {
      if (file.type === 'text/plain' || file.name.endsWith('.txt') || file.name.endsWith('.md')) {
        return await this.processTextFile(file);
      } else if (file.type === 'application/pdf' || file.name.endsWith('.pdf')) {
        return await this.processPdf(file);
      } else if (file.name.endsWith('.docx') || file.type === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') {
        return await this.processDocx(file);
      } else {
        throw new Error(`Unsupported file type: ${file.type || 'unknown'}`);
      }
    } catch (error) {
      console.error('Error processing file:', error);
      throw error;
    }
  }

  // ─── Heading extraction helpers ─────────────────────────────────────────────

  /**
   * Extract headings from mammoth's HTML output (<h1>–<h4> tags).
   * This is the most reliable method — DOCX heading styles map directly to HTML tags.
   */
  private static extractHeadingsFromHtml(html: string, fullText: string): DetectedHeading[] {
    const parser = new DOMParser();
    const doc = parser.parseFromString(html, 'text/html');
    const headings: DetectedHeading[] = [];
    let searchFrom = 0;

    doc.body.childNodes.forEach(node => {
      const el = node as HTMLElement;
      if (!el.tagName) return;

      const tag = el.tagName.toLowerCase();
      const text = el.textContent?.trim() || '';

      if (['h1', 'h2', 'h3', 'h4'].includes(tag) && text.length > 0) {
        const level = parseInt(tag[1]);
        // Find the heading's position in the extracted plain text
        const position = fullText.indexOf(text, searchFrom);
        headings.push({
          text,
          level,
          position: position >= 0 ? position : searchFrom,
        });
        if (position >= 0) searchFrom = position + text.length;
      }
    });

    return headings;
  }

  /**
   * Extract headings from plain text / markdown using pattern matching.
   * Handles: # markdown, numbered sections, Chapter/Section/Unit/Topic prefixes,
   * and ALL-CAPS short lines (common in handwritten or scan-converted notes).
   */
  static extractHeadingsFromText(text: string): {
    headings: DetectedHeading[];
    method: 'markdown' | 'heuristic' | 'none';
  } {
    const headings: DetectedHeading[] = [];
    let offset = 0;
    let foundMarkdown = false;

    for (const line of text.split('\n')) {
      const trimmed = line.trim();

      // Markdown headings: #, ##, ###
      const mdMatch = trimmed.match(/^(#{1,3})\s+(.+)/);
      if (mdMatch) {
        foundMarkdown = true;
        headings.push({
          text: mdMatch[2].trim(),
          level: mdMatch[1].length,
          position: offset,
        });
      } else {
        // Numbered section: "1.", "2.1", "1.2.3  Title"
        const numberedMatch = trimmed.match(/^(\d+(?:\.\d+)*)\s{1,4}([A-Z].{2,60})$/);
        // A numbered list item is not a heading: it ends like a sentence, or
        // ("2 …") sits in a document that already marks headings with #
        if (numberedMatch && !/[.,;:]$/.test(trimmed) && (numberedMatch[1].includes('.') || !/^#{1,3}\s+\S/m.test(text))) {
          const dots = (numberedMatch[1].match(/\./g) || []).length;
          headings.push({ text: trimmed, level: Math.min(dots + 1, 3), position: offset });
        }
        // Chapter / Section / Unit / Topic / Part prefix
        else if (/^(chapter|section|unit|topic|part)\s+\d+/i.test(trimmed) && trimmed.length < 80) {
          headings.push({ text: trimmed, level: 1, position: offset });
        }
        // ALL-CAPS short line — typical in handwritten / low-fidelity scans
        else if (
          /^[A-Z][A-Z\s\d\-:]{3,50}$/.test(trimmed) &&
          trimmed.split(' ').length <= 8 &&
          trimmed.split(' ').length >= 2
        ) {
          headings.push({ text: trimmed, level: 2, position: offset });
        }
      }

      offset += line.length + 1; // +1 for the newline
    }

    if (headings.length === 0) return { headings: [], method: 'none' };
    return { headings, method: foundMarkdown ? 'markdown' : 'heuristic' };
  }

  /**
   * Process plain text / markdown files.
   * Extracts markdown headings (#, ##, ###) and heuristic section markers.
   */
  private static async processTextFile(file: File): Promise<ProcessedDocument> {
    const text = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = (e) => resolve(e.target?.result as string || '');
      reader.onerror = () => reject(new Error('Failed to read text file'));
      reader.readAsText(file);
    });

    const { headings, method } = this.extractHeadingsFromText(text);
    console.log(`📑 Text/MD heading detection (${method}): ${headings.length} headings found`);

    return { text, headings, detectionMethod: method };
  }

  /**
   * Process PDF files using PDF.js.
   * After text extraction, runs heuristic heading detection on the result.
   * (PDF.js exposes font-size metadata per item but it requires canvas rendering —
   *  heuristic pattern matching gives us 80% of the value at zero extra cost.)
   */
  private static async processPdf(file: File): Promise<ProcessedDocument> {
    try {
      // Convert file to ArrayBuffer
      const arrayBuffer = await file.arrayBuffer();
      
      // Load the PDF document
      console.log('PDF.js workerSrc:', pdfjsLib.GlobalWorkerOptions.workerSrc);
      console.log('PDF.js version:', pdfjsLib.version);
      
      const loadedPdf = await loadPdfDocument(arrayBuffer);

      let fullText = '';
      
      // Extract text from all pages
  for (let pageNum = 1; pageNum <= (loadedPdf as any).numPages; pageNum++) {
        try {
          const page = await (loadedPdf as any).getPage(pageNum);
          const textContent = await page.getTextContent();
          
          const pageText = textItemsToText(textContent.items);
          
          if (pageText) {
            fullText += (fullText ? '\n\n' : '') + pageText;
          }
        } catch (pageError) {
          console.warn(`Error processing page ${pageNum}:`, pageError);
          continue; // Skip problematic pages
        }
      }

      if (!fullText.trim()) {
        throw new Error('No text content found in PDF. The PDF might contain only images or be password protected.');
      }

      const { headings, method } = this.extractHeadingsFromText(fullText);
      console.log(`📑 PDF heading detection (${method}): ${headings.length} headings found`);

      return { text: fullText, headings, detectionMethod: method };
    } catch (error) {
      console.error('PDF processing error:', error);
      if (error instanceof Error) {
        throw new Error(`Failed to process PDF: ${error.message}`);
      }
      throw new Error('Failed to process PDF file');
    }
  }

  /**
   * Convert mammoth's HTML to Markdown: headings, paragraphs, bullet and
   * numbered lists (nested), bold/italic, tables. Images are dropped.
   */
  static htmlToMarkdown(html: string): string {
    const doc = new DOMParser().parseFromString(html, 'text/html');

    const inline = (node: Node): string => {
      if (node.nodeType === Node.TEXT_NODE) return (node.textContent ?? '').replace(/\s+/g, ' ');
      if (node.nodeType !== Node.ELEMENT_NODE) return '';
      const el = node as HTMLElement;
      const inner = Array.from(el.childNodes).map(inline).join('');
      const wrap = (mark: string) => {
        const t = inner.trim();
        if (!t) return inner;
        // keep surrounding spaces outside the markers
        return inner.replace(t, `${mark}${t}${mark}`);
      };
      switch (el.tagName.toLowerCase()) {
        case 'strong':
        case 'b':
          return wrap('**');
        case 'em':
        case 'i':
          return wrap('*');
        case 'br':
          return '\n';
        case 'img':
          return '';
        default:
          return inner;
      }
    };

    const list = (el: Element, depth: number): string[] => {
      const ordered = el.tagName.toLowerCase() === 'ol';
      const lines: string[] = [];
      let n = 1;
      for (const li of Array.from(el.children)) {
        if (li.tagName.toLowerCase() !== 'li') continue;
        const nested = Array.from(li.children).filter((c) => /^(ul|ol)$/i.test(c.tagName));
        const own = Array.from(li.childNodes)
          .filter((c) => !(c instanceof Element && /^(ul|ol)$/i.test(c.tagName)))
          .map(inline)
          .join('')
          .trim();
        lines.push(`${'  '.repeat(depth)}${ordered ? `${n++}.` : '-'} ${own}`);
        for (const sub of nested) lines.push(...list(sub, depth + 1));
      }
      return lines;
    };

    const table = (el: Element): string[] => {
      const rows = Array.from(el.querySelectorAll('tr')).map((tr) =>
        Array.from(tr.children).map((cell) => inline(cell).trim().replace(/\|/g, '\\|').replace(/\n/g, ' '))
      );
      if (!rows.length) return [];
      const width = Math.max(...rows.map((r) => r.length));
      const pad = (r: string[]) => [...r, ...Array(width - r.length).fill('')];
      return [
        `| ${pad(rows[0]).join(' | ')} |`,
        `| ${Array(width).fill('---').join(' | ')} |`,
        ...rows.slice(1).map((r) => `| ${pad(r).join(' | ')} |`),
      ];
    };

    const blocks: string[] = [];
    const walk = (parent: Element) => {
      for (const node of Array.from(parent.childNodes)) {
        if (node.nodeType === Node.TEXT_NODE) {
          const t = (node.textContent ?? '').trim();
          if (t) blocks.push(t);
          continue;
        }
        if (!(node instanceof Element)) continue;
        const tag = node.tagName.toLowerCase();
        if (/^h[1-6]$/.test(tag)) {
          const t = (node.textContent ?? '').replace(/\s+/g, ' ').trim();
          if (t) blocks.push(`${'#'.repeat(Number(tag[1]))} ${t}`);
        } else if (tag === 'p') {
          const t = inline(node).trim();
          if (t) blocks.push(t);
        } else if (tag === 'ul' || tag === 'ol') {
          const lines = list(node, 0);
          if (lines.length) blocks.push(lines.join('\n'));
        } else if (tag === 'table') {
          const lines = table(node);
          if (lines.length) blocks.push(lines.join('\n'));
        } else {
          walk(node);
        }
      }
    };
    walk(doc.body);
    return blocks.join('\n\n').replace(/\n{3,}/g, '\n\n').trim();
  }

  /**
   * Process DOCX files using mammoth.js.
   * mammoth converts to HTML which preserves heading levels (h1–h4) — we extract
   * those before discarding the HTML, giving us the most reliable heading data
   * of all three formats.
   */
  private static async processDocx(file: File): Promise<ProcessedDocument> {
    try {
      const mammoth = await import('mammoth');
      const arrayBuffer = await file.arrayBuffer();

      // convertToHtml preserves heading tags; extractRawText strips them — use HTML
      const result = await mammoth.convertToHtml({ arrayBuffer } as any);

      if (result.messages && result.messages.length > 0) {
        console.warn('Mammoth conversion warnings:', result.messages);
      }

      // Keep Word's structure (headings, lists, bold, tables) as Markdown, so
      // modules read like the original document instead of a wall of text
      const text = this.htmlToMarkdown(result.value);

      if (!text.trim()) {
        throw new Error('No text content found in DOCX. The file might be empty or corrupted.');
      }

      // Extract headings from the HTML before we discard it
      const headings = this.extractHeadingsFromHtml(result.value, text);
      console.log(`📑 DOCX heading detection (html): ${headings.length} headings found`);

      // If no HTML headings found, fall back to heuristic scan of the plain text
      if (headings.length === 0) {
        const { headings: fallbackHeadings, method } = this.extractHeadingsFromText(text);
        console.log(`📑 DOCX fallback heading detection (${method}): ${fallbackHeadings.length} headings found`);
        return { text, headings: fallbackHeadings, detectionMethod: method };
      }

      return { text, headings, detectionMethod: 'html' };
    } catch (error) {
      console.error('DOCX processing error:', error);
      if (error instanceof Error) {
        if (error.message.includes('mammoth')) {
          throw new Error('DOCX processing library not loaded. Please refresh the page and try again.');
        }
        throw new Error(`Failed to process DOCX: ${error.message}`);
      }
      throw new Error('Failed to process DOCX file');
    }
  }
}