/**
 * Single-concurrency PDF render queue with in-flight deduplication and bounded backlog.
 * Prevents multiple simultaneous @react-pdf/renderer jobs from saturating RAM / disk I/O
 * on shared production servers.
 */

export class PdfQueueFullError extends Error {
  readonly retryAfterSeconds = 5;

  constructor(message = 'PDF generator is busy right now. Please retry in a few seconds.') {
    super(message);
    this.name = 'PdfQueueFullError';
  }
}

interface QueueEntry {
  key: string;
  task: () => Promise<Buffer>;
  resolve: (buf: Buffer) => void;
  reject: (err: unknown) => void;
}

interface PdfQueueState {
  activeCount: number;
  queue: QueueEntry[];
  inFlight: Map<string, Promise<Buffer>>;
}

const MAX_CONCURRENCY = Math.max(1, parseInt(process.env.PDF_MAX_CONCURRENCY || '1', 10) || 1);
const MAX_QUEUE_SIZE = Math.max(1, parseInt(process.env.PDF_MAX_QUEUE_SIZE || '15', 10) || 15);

const globalForPdfQueue = globalThis as unknown as {
  __mpcgPdfQueueState?: PdfQueueState;
};

function getQueueState(): PdfQueueState {
  if (!globalForPdfQueue.__mpcgPdfQueueState) {
    globalForPdfQueue.__mpcgPdfQueueState = {
      activeCount: 0,
      queue: [],
      inFlight: new Map<string, Promise<Buffer>>(),
    };
  }
  return globalForPdfQueue.__mpcgPdfQueueState;
}

function drainQueue(state: PdfQueueState): void {
  while (state.activeCount < MAX_CONCURRENCY && state.queue.length > 0) {
    const entry = state.queue.shift()!;
    state.activeCount += 1;

    Promise.resolve()
      .then(() => entry.task())
      .then(
        (buf) => entry.resolve(buf),
        (err) => entry.reject(err)
      )
      .finally(() => {
        state.activeCount = Math.max(0, state.activeCount - 1);
        state.inFlight.delete(entry.key);
        drainQueue(state);
      });
  }
}

/**
 * Enqueue a PDF render job under a deduplication key.
 * - Duplicate concurrent requests for the same key share the same promise (rendered once).
 * - Only MAX_CONCURRENCY (default 1) render runs at a time across downloads, emails, and previews.
 * - Rejects immediately with PdfQueueFullError when the queue reaches MAX_QUEUE_SIZE (default 15).
 */
export function enqueuePdfRender(
  key: string,
  renderFn: () => Promise<Buffer | Uint8Array>
): Promise<Buffer> {
  const state = getQueueState();

  const existing = state.inFlight.get(key);
  if (existing) {
    return existing;
  }

  if (state.activeCount >= MAX_CONCURRENCY && state.queue.length >= MAX_QUEUE_SIZE) {
    return Promise.reject(new PdfQueueFullError());
  }

  const promise = new Promise<Buffer>((resolve, reject) => {
    state.queue.push({
      key,
      task: async () => {
        const result = await renderFn();
        return Buffer.isBuffer(result) ? result : Buffer.from(result);
      },
      resolve,
      reject,
    });
  });

  state.inFlight.set(key, promise);
  drainQueue(state);
  return promise;
}

export function getPdfQueueStats() {
  const state = getQueueState();
  return {
    activeCount: state.activeCount,
    queuedCount: state.queue.length,
    inFlightCount: state.inFlight.size,
    maxConcurrency: MAX_CONCURRENCY,
    maxQueueSize: MAX_QUEUE_SIZE,
  };
}
