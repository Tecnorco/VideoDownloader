// Generates authorized test media (synthetic test patterns + tones) and fixture pages for e2e tests.
// Requires the ffmpeg CLI. Output: tests/e2e/fixtures/site (served by tests/e2e/server.mjs).
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';

const site = resolve(import.meta.dirname, '../tests/e2e/fixtures/site');
const media = join(site, 'media');
const ff = (...args) => execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], { stdio: 'inherit' });
const src = (seconds, size = '640x360', freq = 440) => ['-f', 'lavfi', '-i', `testsrc2=size=${size}:rate=25:duration=${seconds}`, '-f', 'lavfi', '-i', `sine=frequency=${freq}:duration=${seconds}`];

mkdirSync(media, { recursive: true });
const stamp = join(media, '.v4');
const gop = ['-g', '50', '-keyint_min', '50', '-sc_threshold', '0'];
if (!existsSync(stamp)) {
  ff(...src(4), '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'veryfast', '-c:a', 'aac', '-shortest', '-movflags', '+faststart', join(media, 'sample.mp4'));
  ff(...src(4, '426x240', 660), '-c:v', 'libvpx', '-b:v', '300k', '-c:a', 'libopus', '-shortest', join(media, 'sample.webm'));
  ff(...src(3, '320x180', 550), '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'veryfast', '-c:a', 'aac', '-shortest', join(media, 'clip-b.mp4'));
  ff(...src(3, '320x180', 770), '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'veryfast', '-c:a', 'aac', '-shortest', join(media, 'clip-c.mov'));
  // Larger file for pause/cancel tests (served throttled).
  ff(...src(20, '1280x720'), '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'ultrafast', '-b:v', '2M', '-c:a', 'aac', '-shortest', join(media, 'large.mp4'));

  // HLS: two VOD renditions (MPEG-TS) + master playlist.
  for (const [h, w, br] of [[360, 640, '600k'], [240, 426, '300k']]) {
    const dir = join(media, 'hls', `${h}p`);
    mkdirSync(dir, { recursive: true });
    ff(...src(6, `${w}x${h}`), '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'veryfast', ...gop, '-b:v', br, '-c:a', 'aac', '-shortest',
      '-f', 'hls', '-hls_time', '2', '-hls_playlist_type', 'vod', '-hls_segment_filename', join(dir, 'seg%03d.ts'), join(dir, 'index.m3u8'));
  }
  writeFileSync(join(media, 'hls', 'master.m3u8'), `#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360,CODECS="avc1.64001e,mp4a.40.2"
360p/index.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=400000,RESOLUTION=426x240,CODECS="avc1.640015,mp4a.40.2"
240p/index.m3u8
`);

  // Encrypted HLS (AES-128) – must be refused.
  const enc = join(media, 'hls-enc');
  mkdirSync(enc, { recursive: true });
  writeFileSync(join(enc, 'enc.key'), Buffer.alloc(16, 7));
  writeFileSync(join(enc, 'keyinfo'), `enc.key\n${join(enc, 'enc.key')}\n`);
  ff(...src(4, '320x180'), '-c:v', 'libx264', '-pix_fmt', 'yuv420p', ...gop, '-c:a', 'aac', '-shortest', '-f', 'hls', '-hls_time', '2', '-hls_playlist_type', 'vod',
    '-hls_key_info_file', join(enc, 'keyinfo'), '-hls_segment_filename', join(enc, 's%02d.ts'), join(enc, 'index.m3u8'));

  // Live HLS (no ENDLIST).
  mkdirSync(join(media, 'hls-live'), { recursive: true });
  writeFileSync(join(media, 'hls-live', 'live.m3u8'), '#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:100\n#EXTINF:2,\n../hls/360p/seg000.ts\n');

  // DASH: separate video + audio adaptation sets, SegmentTemplate.
  const dash = join(media, 'dash');
  mkdirSync(dash, { recursive: true });
  ff(...src(6, '640x360'), '-map', '0:v', '-map', '1:a', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'veryfast', ...gop, '-b:v', '500k', '-c:a', 'aac', '-b:a', '96k', '-shortest',
    '-f', 'dash', '-seg_duration', '2', '-use_template', '1', '-use_timeline', '1', '-adaptation_sets', 'id=0,streams=v id=1,streams=a', join(dash, 'manifest.mpd'));

  ff('-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=25:duration=1', '-frames:v', '1', join(media, 'poster.jpg'));
  writeFileSync(stamp, 'ok');
}

const page = (title, body) => `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head><body><h1>${title}</h1>${body}</body></html>`;
const pages = {
  'direct.html': page('Direct files', `
    <video id="a" src="media/sample.mp4" poster="media/poster.jpg" controls width="640" height="360" title="Test pattern MP4"></video>
    <video id="b" controls width="426" height="240"><source src="media/sample.webm" type="video/webm" label="240p"></video>`),
  'multiple.html': page('Multiple videos', `
    <video src="media/sample.mp4" controls width="320" height="180"></video>
    <video src="media/clip-b.mp4" controls width="320" height="180"></video>
    <video src="media/clip-c.mov" controls width="320" height="180"></video>
    <video src="media/sample.webm" muted loop autoplay width="80" height="45"></video>
    <script>
      setTimeout(() => {
        const v = document.createElement('video');
        v.src = 'media/large.mp4'; v.controls = true; v.width = 320; v.height = 180; v.preload = 'none';
        document.body.appendChild(v);
      }, 1500);
    </script>`),
  'hls.html': page('HLS player', `
    <video id="p" controls width="640" height="360"></video>
    <script>
      // A minimal stand-in for an MSE player: loads the manifest, attaches a MediaSource (blob: URL).
      fetch('media/hls/master.m3u8').then(r => r.text()).then(() => {
        document.getElementById('p').src = URL.createObjectURL(new MediaSource());
      });
    </script>`),
  'dash.html': page('DASH player', `
    <video id="p" controls width="640" height="360"></video>
    <script>
      fetch('media/dash/manifest.mpd').then(r => r.text()).then(() => {
        document.getElementById('p').src = URL.createObjectURL(new MediaSource());
      });
    </script>`),
  'protected.html': page('Protected streams', `
    <video id="p" controls width="640" height="360"></video>
    <script>
      Promise.all([fetch('media/hls-enc/index.m3u8'), fetch('media/hls-live/live.m3u8')]).then(() => {
        document.getElementById('p').src = URL.createObjectURL(new MediaSource());
      });
    </script>`),
  'blob.html': page('Blob-only player', `
    <video id="p" controls width="640" height="360"></video>
    <script>document.getElementById('p').src = URL.createObjectURL(new MediaSource());</script>`),
  'empty.html': page('No video here', '<p>Just text.</p><img src="media/poster.jpg">'),
  'slow.html': page('Slow download', `<video src="slow/large.mp4" preload="none" controls width="640" height="360" title="Slow large file"></video>`),
};
for (const [name, html] of Object.entries(pages)) writeFileSync(join(site, name), html);
console.log('fixtures ready in', site);
