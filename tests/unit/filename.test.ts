import { describe, expect, it } from 'vitest';
import { buildFilename, sanitizeSegment, sanitizeSubfolder, titleFromUrl } from '../../src/shared/filename';

describe('filename safety', () => {
  it('strips illegal and control characters', () => {
    expect(sanitizeSegment('a<b>c:d"e/f\\g|h?i*j\u0000k')).toBe('a b c d e f g h i j k');
  });
  it('blocks traversal and hidden names', () => {
    expect(sanitizeSegment('../../etc/passwd')).toBe('etc passwd');
    expect(sanitizeSegment('...')).toBe('video');
    expect(sanitizeSegment('.bashrc')).toBe('bashrc');
  });
  it('avoids reserved Windows names', () => {
    expect(sanitizeSegment('CON')).toBe('_CON');
    expect(sanitizeSegment('lpt1.txt')).toBe('_lpt1.txt');
  });
  it('removes bidi override characters (extension spoofing)', () => {
    expect(sanitizeSegment('clip\u202Egpj.exe')).not.toContain('\u202E');
  });
  it('limits length', () => {
    expect(sanitizeSegment('x'.repeat(500)).length).toBeLessThanOrEqual(120);
  });
  it('sanitises sub-folders and never escapes Downloads', () => {
    expect(sanitizeSubfolder('/abs/../Videos//Clips/')).toBe('abs/Videos/Clips');
    expect(sanitizeSubfolder('..')).toBe('');
    expect(sanitizeSubfolder('C:\\Users\\me')).toBe('C/Users/me');
  });
  it('builds names with quality and extension', () => {
    expect(buildFilename({ title: 'My Clip.mp4', qualityLabel: '1080p Full HD', extension: 'mp4' })).toBe('My Clip (1080p).mp4');
    expect(buildFilename({ title: 'Talk', extension: '.WEBM', subfolder: 'Framedrop' })).toBe('Framedrop/Talk.webm');
    expect(buildFilename({ title: '', extension: 'mp4' })).toBe('video.mp4');
  });
  it('derives titles from URLs', () => {
    expect(titleFromUrl('https://x.com/media/My%20Trip.mp4?x=1')).toBe('My Trip');
    expect(titleFromUrl('https://x.com/')).toBe('video');
  });
});
