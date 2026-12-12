import type { Database } from 'bun:sqlite';
import type { CaptureMetadataRow } from '../types.js';
import { addTagToCapture, createJob, getCaptureTags, removeTagFromCapture, updateCaptureNote } from '../db/index.js';

export function enqueueCapture(db: Database, url: string, force: boolean, idempotencyKey?: string) {
  return createJob(db, 'capture', { url, force }, idempotencyKey);
}

export function setCaptureNote(db: Database, id: number, input: string | null) {
  const note = input?.trim().slice(0, 10_000) || null;
  updateCaptureNote(db, id, note);
  return note;
}

export function changeCaptureTag(db: Database, id: number, tag: string, add: boolean, limit?: number) {
  if (add) addTagToCapture(db, id, tag);
  else removeTagFromCapture(db, id, tag);
  return getCaptureTags(db, id, limit);
}

export function captureFormats(capture: CaptureMetadataRow): string[] {
  if (capture.status !== 'succeeded') return [];
  const formats = capture.body_format ? ['html', 'article-html', 'markdown', 'markdown-zip', 'epub', 'pdf'] : [];
  if (capture.body_format === 'mhtml') formats.unshift('mhtml');
  if (capture.source_pdf_sha256) {
    formats.push('source-pdf');
    if (capture.source_pdf_extraction_status === 'succeeded' || capture.source_pdf_extraction_status === 'image_only') {
      formats.push('source-pdf-text');
    }
  }
  return formats;
}
