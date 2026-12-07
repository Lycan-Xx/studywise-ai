// Type definitions for pdfjs-dist
declare module 'pdfjs-dist' {
  export interface GlobalWorkerOptions {
    workerSrc: string;
  }

  export const GlobalWorkerOptions: GlobalWorkerOptions;
  export const version: string;

  export interface PDFDocumentLoadingTask {
    promise: Promise<PDFDocumentProxy>;
  }

  export interface PDFDocumentProxy {
    numPages: number;
    getPage(pageNumber: number): Promise<PDFPageProxy>;
    destroy(): Promise<void>;
  }

  export interface RenderTask {
    promise: Promise<void>;
    cancel(): void;
  }

  export interface PDFPageProxy {
    getTextContent(): Promise<TextContent>;
    getViewport(params: { scale: number; rotation?: number }): PageViewport;
    render(params: {
      canvasContext: CanvasRenderingContext2D;
      viewport: PageViewport;
      canvas?: HTMLCanvasElement | null;
    }): RenderTask;
    /** Free the page's resources once it has been read/rendered */
    cleanup(): boolean;
  }

  export interface PageViewport {
    width: number;
    height: number;
  }

  export interface TextContent {
    items: Array<TextItem>;
  }

  export interface TextItem {
    str: string;
    dir: string;
    width: number;
    height: number;
    transform: number[];
    fontName: string;
    /** True when a line break follows this item */
    hasEOL?: boolean;
  }

  export interface DocumentInitParameters {
    data?: ArrayBuffer | Uint8Array;
    url?: string;
    httpHeaders?: Record<string, string>;
    withCredentials?: boolean;
    password?: string;
    length?: number;
    range?: { begin: number; end: number };
  }

  export function getDocument(src: DocumentInitParameters): PDFDocumentLoadingTask;
}