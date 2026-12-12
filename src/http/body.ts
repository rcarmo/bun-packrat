export class BodyError extends Error {
  constructor(message: string, readonly status: 400 | 413) {
    super(message);
  }
}

/** Bound the bytes read, not just the caller's Content-Length. */
export async function readBoundedText(req: Request, limit: number): Promise<string> {
  const length = req.headers.get('content-length');
  if (length !== null) {
    if (!/^\d+$/.test(length)) throw new BodyError('Invalid Content-Length', 400);
    if (Number(length) > limit) throw new BodyError('Request body is too large', 413);
  }
  if (!req.body) return '';
  const reader = req.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let bytes = 0;
  let text = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return text + decoder.decode();
      bytes += value.byteLength;
      if (bytes > limit) throw new BodyError('Request body is too large', 413);
      text += decoder.decode(value, { stream: true });
    }
  } catch (error) {
    void reader.cancel().catch(() => {});
    if (error instanceof BodyError) throw error;
    throw new BodyError('Invalid request body', 400);
  } finally {
    reader.releaseLock();
  }
}
