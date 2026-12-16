/**
 * Local media processing with FFmpeg compiled to WebAssembly.
 * FFmpeg runs inside a dedicated Web Worker (created by @ffmpeg/ffmpeg) so the page/offscreen
 * document stays responsive. The core (~31 MB) ships inside the extension – nothing is fetched
 * from the network and no media leaves the computer.
 */
import { FFmpeg } from '@ffmpeg/ffmpeg';
import { LIMITS } from '../shared/constants';
import { userError } from '../shared/errors';

export interface ProcessInput {
  name: string;
  data: Uint8Array;
}

export interface ProcessOptions {
  inputs: ProcessInput[];
  args: string[];
  output: string;
  onProgress?(ratio: number): void;
  onLog?(line: string): void;
  signal?: AbortSignal;
}

export function coreUrls(): { coreURL: string; wasmURL: string } {
  const base = typeof chrome !== 'undefined' && chrome.runtime?.getURL ? chrome.runtime.getURL('ffmpeg/') : '/ffmpeg/';
  return { coreURL: `${base}ffmpeg-core.js`, wasmURL: `${base}ffmpeg-core.wasm` };
}

export class MediaProcessor {
  private ffmpeg?: FFmpeg;
  private loading?: Promise<FFmpeg>;
  private chain: Promise<unknown> = Promise.resolve();
  private progressCb?: (ratio: number) => void;
  private logCb?: (line: string) => void;

  /** Load FFmpeg (once). Throws a user-facing error if the core is missing or WASM is blocked. */
  load(): Promise<FFmpeg> {
    if (this.ffmpeg?.loaded) return Promise.resolve(this.ffmpeg);
    this.loading ??= (async () => {
      const ff = new FFmpeg();
      ff.on('progress', ({ progress }) => {
        if (Number.isFinite(progress) && progress >= 0 && progress <= 1) this.progressCb?.(progress);
      });
      ff.on('log', ({ message }) => this.logCb?.(message));
      try {
        await ff.load(coreUrls());
      } catch (e) {
        this.loading = undefined;
        throw userError('PROCESSING_FAILED', `The local media engine could not start (${(e as Error)?.message ?? e}).`);
      }
      this.ffmpeg = ff;
      return ff;
    })();
    return this.loading;
  }

  /** Run one FFmpeg command. Commands are serialised – FFmpeg WASM is single-threaded. */
  run(opts: ProcessOptions): Promise<Uint8Array> {
    const job = this.chain.then(() => this.runNow(opts));
    this.chain = job.catch(() => undefined);
    return job;
  }

  private async runNow({ inputs, args, output, onProgress, onLog, signal }: ProcessOptions): Promise<Uint8Array> {
    const total = inputs.reduce((s, i) => s + i.data.byteLength, 0);
    if (total > LIMITS.maxProcessingBytes) {
      throw userError('TOO_LARGE', `This file (${Math.round(total / 1048576)} MB) is too large to process in the browser. The limit is about ${Math.round(LIMITS.maxProcessingBytes / 1048576)} MB.`);
    }
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const ff = await this.load();
    this.progressCb = onProgress;
    this.logCb = onLog;
    const onAbort = () => this.terminate();
    signal?.addEventListener('abort', onAbort, { once: true });
    const written: string[] = [];
    try {
      for (const input of inputs) {
        await ff.writeFile(input.name, input.data);
        written.push(input.name);
      }
      const code = await ff.exec(args);
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      if (code !== 0) throw userError('PROCESSING_FAILED', `Processing failed (FFmpeg exit code ${code}). The file may use a codec this format can't hold.`);
      const data = await ff.readFile(output);
      if (!(data instanceof Uint8Array) || data.byteLength === 0) throw userError('PROCESSING_FAILED', 'Processing produced an empty file.');
      written.push(output);
      return data;
    } catch (e) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      if ((e as { code?: string })?.code) throw e;
      // Out-of-memory in WASM surfaces as a RuntimeError; reset the instance.
      this.terminate();
      throw userError('PROCESSING_FAILED', /memory|bounds/i.test(String(e)) ? 'Ran out of memory while processing. Try a smaller file.' : `Processing failed (${(e as Error)?.message ?? e}).`);
    } finally {
      signal?.removeEventListener('abort', onAbort);
      this.progressCb = undefined;
      this.logCb = undefined;
      if (this.ffmpeg?.loaded) {
        for (const f of written) await this.ffmpeg.deleteFile(f).catch(() => undefined);
      }
    }
  }

  terminate(): void {
    try {
      this.ffmpeg?.terminate();
    } catch {
      // already gone
    }
    this.ffmpeg = undefined;
    this.loading = undefined;
  }
}

/** Process-wide shared instance (one per document). */
export const mediaProcessor = new MediaProcessor();

export async function blobToBytes(blob: Blob): Promise<Uint8Array> {
  if (blob.size > LIMITS.maxProcessingBytes) {
    throw userError('TOO_LARGE', `This file (${Math.round(blob.size / 1048576)} MB) is too large to process in the browser.`);
  }
  return new Uint8Array(await blob.arrayBuffer());
}
