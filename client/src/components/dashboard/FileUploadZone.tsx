import { useCallback, useRef, useState } from 'react';
import { FileText, Image as ImageIcon, Upload, X } from 'lucide-react';
import { isImageFile } from '@/utils/pageExtractor';
import { Button } from '@/components/ui/button';

export const ACCEPTED_EXTENSIONS = ['.pdf', '.docx', '.txt', '.md', '.jpg', '.jpeg', '.png', '.webp'];
const MAX_BYTES = 20 * 1024 * 1024; // 20 MB

interface FileUploadZoneProps {
  file: File | null;
  /** Allow picking several files; onFileSelect runs once per file */
  multiple?: boolean;
  onFileSelect: (file: File) => void;
  onClear: () => void;
  onInvalidFile: (message: string) => void;
  onPreview?: () => void;
  disabled?: boolean;
}

/** Why a file can't be used, or null when it can */
export function validateUpload(file: File): string | null {
  const name = file.name.toLowerCase();
  if (name.endsWith('.doc')) {
    return 'Old Word (.doc) files aren\'t supported. Save it as .docx or PDF and try again.';
  }
  if (!ACCEPTED_EXTENSIONS.some((ext) => name.endsWith(ext))) {
    return 'That file type isn\'t supported. Use a PDF, DOCX, TXT or Markdown file, or a photo (JPG, PNG).';
  }
  if (file.size > MAX_BYTES) {
    return 'That file is over 20 MB. Try splitting it into smaller documents.';
  }
  if (file.size === 0) {
    return 'That file is empty.';
  }
  return null;
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function FileUploadZone({ multiple, file, onFileSelect, onClear, onInvalidFile, onPreview, disabled }: FileUploadZoneProps) {
  const [isDragging, setIsDragging] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const accept = useCallback(
    (list: FileList) => {
      for (const picked of Array.from(list).slice(0, multiple ? undefined : 1)) {
        const problem = validateUpload(picked);
        if (problem) onInvalidFile(`${picked.name}: ${problem}`);
        else onFileSelect(picked);
      }
    },
    [multiple, onFileSelect, onInvalidFile]
  );

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    if (!disabled) accept(e.dataTransfer.files);
  };

  const hiddenInput = (
    <input
      ref={inputRef}
      type="file"
      multiple={multiple}
      accept={ACCEPTED_EXTENSIONS.join(',')}
      onChange={(e) => {
        if (e.target.files) accept(e.target.files);
        e.target.value = ''; // allow re-picking the same file
      }}
      disabled={disabled}
      className="sr-only"
      id="file-upload"
    />
  );

  if (file) {
    return (
      <div className="flex flex-col gap-3 rounded-xl border border-studywise-gray-200 bg-white p-4 sm:flex-row sm:items-center">
        {hiddenInput}
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <div className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-lg bg-primary/10">
            {isImageFile(file) ? (
              <ImageIcon className="h-5 w-5 text-primary" aria-hidden="true" />
            ) : (
              <FileText className="h-5 w-5 text-primary" aria-hidden="true" />
            )}
          </div>
          <div className="min-w-0 flex-1">
            <p className="truncate font-medium text-studywise-gray-900">{file.name}</p>
            <p className="text-sm text-studywise-gray-500">{formatSize(file.size)}</p>
          </div>
        </div>
        <div className="flex items-center justify-end gap-1 sm:flex-shrink-0">
          {onPreview && (
            <Button variant="ghost" size="sm" onClick={onPreview} disabled={disabled}>
              Preview
            </Button>
          )}
          <Button variant="ghost" size="sm" onClick={() => inputRef.current?.click()} disabled={disabled}>
            Change
          </Button>
          <Button
            variant="ghost"
            size="icon"
            onClick={onClear}
            disabled={disabled}
            aria-label="Remove file"
            className="h-9 w-9 text-studywise-gray-500"
          >
            <X className="h-4 w-4" />
          </Button>
        </div>
      </div>
    );
  }

  return (
    <label
      htmlFor="file-upload"
      onDrop={handleDrop}
      onDragOver={(e) => {
        e.preventDefault();
        if (!disabled) setIsDragging(true);
      }}
      onDragLeave={() => setIsDragging(false)}
      className={`flex flex-col items-center gap-3 rounded-xl border-2 border-dashed px-6 py-10 text-center transition-colors focus-within:ring-2 focus-within:ring-primary/40 ${
        isDragging ? 'border-primary bg-primary/5' : 'border-studywise-gray-300 bg-white'
      } ${disabled ? 'cursor-not-allowed opacity-50' : 'cursor-pointer hover:border-primary hover:bg-primary/[0.02]'}`}
    >
      {hiddenInput}
      <div className="flex h-12 w-12 items-center justify-center rounded-full bg-primary/10">
        <Upload className="h-6 w-6 text-primary" aria-hidden="true" />
      </div>
      <div>
        <p className="font-medium text-studywise-gray-900">
          Drop your handouts here, or <span className="text-primary underline underline-offset-2">browse</span>
        </p>
        <p className="mt-1 text-sm text-studywise-gray-500">PDF, DOCX, TXT, Markdown or a photo · up to 20 MB</p>
        <p className="mt-0.5 text-xs text-studywise-gray-400">Scanned handouts and handwritten notes work too (up to 50 pages)</p>
      </div>
    </label>
  );
}
