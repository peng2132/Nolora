import LayoutWorker from './relation-layout.worker?worker&inline';
import type { RelationAnswer, RelationJob } from './relation-layout.worker';

type Queued = { id: number; job: RelationJob; resolve(value: never): void; reject(reason: unknown): void; signal?: AbortSignal; abort?: () => void };

const aborted = () => new DOMException('relation job cancelled', 'AbortError');

/**
 * Runs graph layouts on one worker, one job at a time. A job whose signal aborts is dropped from the queue, or, when
 * it is the one running, the worker is stopped and a fresh one takes the next job: a layout is a single synchronous
 * simulation that cannot be interrupted from outside, and a stale one would otherwise hold up the current one.
 */
export function relationJobs() {
  let worker: Worker | null = null;
  let running: Queued | null = null;
  let next = 0;
  const queue: Queued[] = [];

  function settle(job: Queued) {
    if (job.abort) job.signal?.removeEventListener('abort', job.abort);
  }

  function spawn() {
    const created = new LayoutWorker();
    created.onmessage = ({ data }: MessageEvent<RelationAnswer>) => {
      const job = running;
      if (!job || job.id !== data.id) return;
      running = null;
      settle(job);
      if (data.error === undefined) job.resolve(data.result as never);
      else job.reject(new Error(data.error));
      pump();
    };
    created.onerror = event => {
      // Only the job that was running fails; the next one gets a new worker.
      const job = running;
      running = null;
      created.terminate();
      if (worker === created) worker = null;
      if (job) { settle(job); job.reject(event); }
      pump();
    };
    return created;
  }

  function pump() {
    if (running) return;
    const job = queue.shift();
    if (!job) return;
    try {
      worker ??= spawn();
      running = job;
      worker.postMessage({ id: job.id, ...job.job });
    } catch (error) {
      running = null;
      settle(job);
      job.reject(error);
      pump();
    }
  }

  function cancel(job: Queued) {
    settle(job);
    const waiting = queue.indexOf(job);
    if (waiting >= 0) queue.splice(waiting, 1);
    else if (running === job) {
      running = null;
      worker?.terminate();
      worker = null;
    } else return;
    job.reject(aborted());
    pump();
  }

  return {
    run<T>(job: RelationJob, signal?: AbortSignal): Promise<T> {
      return new Promise<T>((resolve, reject) => {
        if (signal?.aborted) { reject(aborted()); return; }
        const entry: Queued = { id: ++next, job, resolve, reject, signal };
        if (signal) {
          entry.abort = () => cancel(entry);
          signal.addEventListener('abort', entry.abort, { once: true });
        }
        queue.push(entry);
        pump();
      });
    },
    dispose() {
      worker?.terminate();
      worker = null;
      const waiting = running ? [running, ...queue] : [...queue];
      running = null;
      queue.length = 0;
      for (const job of waiting) { settle(job); job.reject(new Error('relation worker disposed')); }
    },
  };
}
