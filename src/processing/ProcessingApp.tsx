/**
 * Local file processing page: the user picks a file they are allowed to process; FFmpeg
 * (WebAssembly, in a worker) converts it or extracts audio. Nothing is uploaded.
 */
import { useEffect, useRef, useState } from 'react';
import type { AudioFormat, VideoTargetFormat } from '../shared/types';
import { LIMITS } from '../shared/constants';
import { formatBytes } from '../shared/utilities';
import { buildFilename } from '../shared/filename';
import { isUserError } from '../shared/errors';
import { getSettings } from '../shared/storage';
import { Logo, IconFile, IconMusic, IconFilm, IconWand, IconCheck, IconAlert } from '../ui/Icons';
import { mediaProcessor, blobToBytes } from './media-processor';
import { AUDIO_FORMATS, audioArgs, clampBitrate } from './audio-extractor';
import { VIDEO_QUALITY, convertArgs, remuxArgs, type QualityPreset } from './format-converter';

type Op = 'audio' | 'convert' | 'remux';
type Status = { kind: 'idle' } | { kind: 'loading' } | { kind: 'running'; progress?: number; label: string } | { kind: 'done'; url: string; name: string; size: number } | { kind: 'error'; message: string };

export function ProcessingApp() {
  const [file, setFile] = useState<File>();
  const [op, setOp] = useState<Op>('audio');
  const [audioFormat, setAudioFormat] = useState<AudioFormat>('mp3');
  const [bitrate, setBitrate] = useState(192);
  const [target, setTarget] = useState<VideoTargetFormat>('mp4');
  const [quality, setQuality] = useState<QualityPreset>('medium');
  const [maxHeight, setMaxHeight] = useState<number>(0);
  const [status, setStatus] = useState<Status>({ kind: 'idle' });
  const [log, setLog] = useState<string[]>([]);
  const [showLog, setShowLog] = useState(false);
  const [dragging, setDragging] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => () => {
    if (status.kind === 'done') URL.revokeObjectURL(status.url);
  }, [status]);

  const pick = (f: File | undefined) => {
    if (!f) return;
    setFile(f);
    setStatus({ kind: 'idle' });
    setLog([]);
  };

  const run = async () => {
    if (!file) return;
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setLog([]);
    setStatus({ kind: 'loading' });
    const inExt = (file.name.split('.').pop() ?? 'mp4').toLowerCase().replace(/[^a-z0-9]/g, '') || 'mp4';
    const input = `input.${inExt}`;
    let outExt: string;
    let args: string[];
    let label: string;
    if (op === 'audio') {
      outExt = AUDIO_FORMATS[audioFormat].ext;
      args = audioArgs(input, `output.${outExt}`, audioFormat, clampBitrate(audioFormat, bitrate));
      label = 'Extracting audio';
    } else if (op === 'convert') {
      outExt = target;
      args = convertArgs(input, `output.${outExt}`, target, quality, maxHeight || undefined);
      label = `Converting to ${target.toUpperCase()}`;
    } else {
      outExt = 'mp4';
      args = remuxArgs(input, 'output.mp4');
      label = 'Repackaging to MP4';
    }
    try {
      const data = await blobToBytes(file);
      await mediaProcessor.load();
      setStatus({ kind: 'running', label });
      const out = await mediaProcessor.run({
        inputs: [{ name: input, data }],
        args,
        output: `output.${outExt}`,
        signal: ctrl.signal,
        onProgress: (p) => setStatus({ kind: 'running', label, progress: p }),
        onLog: (line) => setLog((l) => (l.length > 400 ? [...l.slice(-300), line] : [...l, line])),
      });
      const blob = new Blob([out as BlobPart], { type: op === 'audio' ? 'audio/*' : `video/${outExt}` });
      const name = buildFilename({ title: file.name, extension: outExt });
      setStatus({ kind: 'done', url: URL.createObjectURL(blob), name, size: blob.size });
    } catch (e) {
      if (ctrl.signal.aborted) setStatus({ kind: 'idle' });
      else setStatus({ kind: 'error', message: isUserError(e) ? e.message : 'Processing failed.' });
    } finally {
      abortRef.current = null;
    }
  };

  const save = async () => {
    if (status.kind !== 'done') return;
    const s = await getSettings();
    await chrome.downloads.download({ url: status.url, filename: buildFilename({ title: status.name, extension: status.name.split('.').pop()!, subfolder: s.downloadSubfolder }), saveAs: s.askWhereToSave, conflictAction: s.conflictAction });
  };

  const busy = status.kind === 'loading' || status.kind === 'running';
  const large = file && file.size > LIMITS.warnProcessingBytes;
  const tooLarge = file && file.size > LIMITS.maxProcessingBytes;

  return (
    <div className="page">
      <header className="page-header">
        <Logo size={30} />
        <div>
          <h1>Convert a file</h1>
          <p className="muted">Extract audio or change format – processed on this computer, nothing is uploaded.</p>
        </div>
      </header>

      <section className="panel">
        <label
          className={`dropzone ${dragging ? 'drag' : ''}`}
          onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => { e.preventDefault(); setDragging(false); pick(e.dataTransfer.files[0]); }}
        >
          <input type="file" accept="video/*,audio/*,.mkv,.ts,.m4v,.mov" onChange={(e) => pick(e.target.files?.[0])} data-testid="file-input" disabled={busy} />
          <IconFile size={26} />
          {file ? (
            <span><strong>{file.name}</strong> · {formatBytes(file.size)}</span>
          ) : (
            <span><strong>Choose a video or audio file</strong> or drop it here</span>
          )}
        </label>
        {tooLarge && <p className="error-text">This file is larger than {formatBytes(LIMITS.maxProcessingBytes)} – too large to process in the browser.</p>}
        {large && !tooLarge && <p className="warn-text">Large file: processing needs a lot of memory and may take several minutes.</p>}
      </section>

      <section className="panel">
        <h2>What do you want to do?</h2>
        <div className="ops" role="radiogroup">
          <button role="radio" aria-checked={op === 'audio'} className={`op ${op === 'audio' ? 'on' : ''}`} onClick={() => setOp('audio')} disabled={busy}>
            <IconMusic size={20} /><strong>Extract audio</strong><span>MP3, M4A, Opus or WAV</span>
          </button>
          <button role="radio" aria-checked={op === 'convert'} className={`op ${op === 'convert' ? 'on' : ''}`} onClick={() => setOp('convert')} disabled={busy}>
            <IconFilm size={20} /><strong>Convert video</strong><span>Re-encode to MP4 or WebM (slow)</span>
          </button>
          <button role="radio" aria-checked={op === 'remux'} className={`op ${op === 'remux' ? 'on' : ''}`} onClick={() => setOp('remux')} disabled={busy}>
            <IconWand size={20} /><strong>Repackage as MP4</strong><span>Fast, no quality loss (e.g. .ts → .mp4)</span>
          </button>
        </div>

        {op === 'audio' && (
          <div className="opts">
            <label>Format
              <select className="select" value={audioFormat} onChange={(e) => { const f = e.target.value as AudioFormat; setAudioFormat(f); setBitrate(clampBitrate(f, bitrate) || bitrate); }} disabled={busy}>
                {(Object.keys(AUDIO_FORMATS) as AudioFormat[]).map((f) => <option key={f} value={f}>{AUDIO_FORMATS[f].label}</option>)}
              </select>
            </label>
            {!AUDIO_FORMATS[audioFormat].lossless && (
              <label>Quality
                <select className="select" value={bitrate} onChange={(e) => setBitrate(Number(e.target.value))} disabled={busy}>
                  {AUDIO_FORMATS[audioFormat].bitrates.map((b) => <option key={b} value={b}>{b} kbps</option>)}
                </select>
              </label>
            )}
          </div>
        )}
        {op === 'convert' && (
          <div className="opts">
            <label>Format
              <select className="select" value={target} onChange={(e) => setTarget(e.target.value as VideoTargetFormat)} disabled={busy}>
                <option value="mp4">MP4 (H.264 + AAC)</option>
                <option value="webm">WebM (VP8 + Opus)</option>
              </select>
            </label>
            <label>Quality
              <select className="select" value={quality} onChange={(e) => setQuality(e.target.value as QualityPreset)} disabled={busy}>
                {(Object.keys(VIDEO_QUALITY) as QualityPreset[]).map((q) => <option key={q} value={q}>{VIDEO_QUALITY[q].label}</option>)}
              </select>
            </label>
            <label>Max resolution
              <select className="select" value={maxHeight} onChange={(e) => setMaxHeight(Number(e.target.value))} disabled={busy}>
                <option value={0}>Keep original</option>
                {[1080, 720, 480, 360].map((h) => <option key={h} value={h}>{h}p</option>)}
              </select>
            </label>
          </div>
        )}
        {op === 'convert' && <p className="muted small">Re-encoding runs in WebAssembly on one CPU core – expect roughly real-time or slower for HD video.</p>}

        <div className="run-row">
          {busy ? (
            <button className="btn" onClick={() => abortRef.current?.abort()}>Cancel</button>
          ) : (
            <button className="btn btn-primary" onClick={() => void run()} disabled={!file || !!tooLarge} data-testid="run">Start</button>
          )}
          {status.kind === 'loading' && <span className="muted">Starting the media engine…</span>}
          {status.kind === 'running' && (
            <div className="run-progress">
              <span>{status.label}{status.progress !== undefined ? ` · ${Math.round(status.progress * 100)}%` : '…'}</span>
              <div className="progress"><div className="progress-bar" style={{ width: `${Math.round((status.progress ?? 0) * 100)}%` }} /></div>
            </div>
          )}
        </div>
        {status.kind === 'done' && (
          <div className="result ok" data-testid="result">
            <IconCheck size={16} />
            <span><strong>{status.name}</strong> · {formatBytes(status.size)}</span>
            <button className="btn btn-primary" onClick={() => void save()}>Save file</button>
          </div>
        )}
        {status.kind === 'error' && (
          <div className="result bad" role="alert"><IconAlert size={16} /><span>{status.message}</span></div>
        )}
        {log.length > 0 && (
          <details className="log" open={showLog} onToggle={(e) => setShowLog((e.target as HTMLDetailsElement).open)}>
            <summary>Technical log</summary>
            <pre>{log.slice(-120).join('\n')}</pre>
          </details>
        )}
      </section>
      <p className="muted small">Only process files you own or have permission to use.</p>
    </div>
  );
}
