import { useRef, useState } from 'react';
import { FileText, Upload, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import type { DetectedImportFormat } from '@/lib/transfer';
import { cn } from '@/lib/cn';

const FORMAT_LABEL: Record<DetectedImportFormat, string> = {
  json: 'JSON',
  html: 'HTML',
  markdown: 'Markdown',
  freetext: '文本',
};

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function ExternalInputArea({
  rawText,
  fileMeta,
  detectedFormat,
  disabled,
  errorMsg,
  onTextChange,
  onFileLoaded,
  onClear,
}: {
  rawText: string;
  fileMeta: { name: string; size: number } | null;
  detectedFormat: DetectedImportFormat | null;
  disabled: boolean;
  errorMsg: string;
  onTextChange: (val: string) => void;
  onFileLoaded: (content: string, meta: { name: string; size: number }) => void;
  onClear: () => void;
}) {
  const [dragging, setDragging] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const readFile = (file: File | undefined) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      onFileLoaded(String(reader.result || ''), { name: file.name, size: file.size });
    };
    reader.readAsText(file, 'utf-8');
  };

  return (
    <div
      className="h-full flex flex-col p-5 gap-3"
      onDragOver={(e) => {
        e.preventDefault();
        if (!dragging) setDragging(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragging(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setDragging(false);
        readFile(e.dataTransfer.files?.[0]);
      }}
    >
      <input
        ref={fileRef}
        type="file"
        accept=".json,.html,.htm,.md,.txt,application/json,text/html,text/markdown,text/plain"
        className="hidden"
        onChange={(e) => {
          readFile(e.target.files?.[0]);
          e.target.value = '';
        }}
      />

      {fileMeta ? (
        <div
          className={cn(
            'flex-1 flex flex-col items-center justify-center border bg-background p-8 gap-4 transition-colors',
            dragging ? 'border-accent-line bg-accent-soft' : 'border-line2',
          )}
        >
          <div className="flex items-center gap-3 px-4 py-3 border border-line bg-surface max-w-[440px] w-full">
            <FileText className="w-5 h-5 text-ink2 shrink-0" />
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <span className="text-[13px] font-medium text-ink truncate">{fileMeta.name}</span>
                {detectedFormat && <Badge variant="muted">{FORMAT_LABEL[detectedFormat]}</Badge>}
              </div>
              <div className="text-xs text-ink3 mt-0.5">{formatFileSize(fileMeta.size)}</div>
            </div>
            <button
              type="button"
              title="移除文件"
              aria-label="移除文件"
              disabled={disabled}
              onClick={onClear}
              className="inline-flex items-center justify-center w-7 h-7 text-ink3 hover:bg-hover hover:text-ink cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          <Button variant="outline" size="sm" disabled={disabled} onClick={() => fileRef.current?.click()}>
            <Upload className="w-3.5 h-3.5" />
            更换其他文件
          </Button>
        </div>
      ) : (
        <div
          className={cn(
            'flex-1 flex flex-col border bg-background transition-colors',
            dragging
              ? 'border-accent-line bg-accent-soft'
              : 'border-line2 focus-within:bg-surface focus-within:border-accent-line',
          )}
        >
          <textarea
            value={rawText}
            disabled={disabled}
            onChange={(e) => onTextChange(e.target.value)}
            spellCheck={false}
            placeholder="粘贴任意含链接的文本（笔记、聊天记录、Markdown、JSON 等），或将书签文件直接拖到这里…"
            className="flex-1 w-full p-4 bg-transparent border-0 text-[13px] leading-relaxed text-ink placeholder:text-ink3 resize-none focus:outline-none"
          />
          <div className="flex items-center justify-between gap-3 px-4 py-2.5 border-t border-line">
            <div className="flex items-center gap-2 text-xs text-ink3">
              <span>支持 JSON · HTML · Markdown · 自由文本</span>
              {detectedFormat && rawText.trim() && (
                <Badge variant="muted">{FORMAT_LABEL[detectedFormat]}</Badge>
              )}
            </div>
            <Button variant="outline" size="xs" disabled={disabled} onClick={() => fileRef.current?.click()}>
              <Upload className="w-3.5 h-3.5" />
              选择文件
            </Button>
          </div>
        </div>
      )}

      {errorMsg && <div className="text-xs text-danger">{errorMsg}</div>}
    </div>
  );
}
