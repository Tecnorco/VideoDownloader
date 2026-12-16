import { describe, expect, it, vi } from 'vitest';
import { createRouter, sendMessage } from '../../src/shared/messaging';
import { userError } from '../../src/shared/errors';
import { fromInterruptReason, fromHttpStatus } from '../../src/shared/errors';

describe('typed messaging', () => {
  it('routes requests to handlers and wraps results', async () => {
    const router = createRouter({ GET_JOBS: async () => [] });
    const send = vi.fn();
    const handled = router({ type: 'GET_JOBS' }, {}, send);
    expect(handled).toBe(true);
    await vi.waitFor(() => expect(send).toHaveBeenCalledWith({ ok: true, data: [] }));
  });

  it('converts thrown errors into user-facing error results', async () => {
    const router = createRouter({ CANCEL: async () => { throw userError('NETWORK'); } });
    const send = vi.fn();
    router({ type: 'CANCEL', jobId: 'x' }, {}, send);
    await vi.waitFor(() => expect(send).toHaveBeenCalledWith({ ok: false, error: expect.objectContaining({ code: 'NETWORK' }) }));
    const router2 = createRouter({ CANCEL: async () => { throw new Error('stack trace details'); } });
    const send2 = vi.fn();
    router2({ type: 'CANCEL', jobId: 'x' }, {}, send2);
    await vi.waitFor(() => expect(send2).toHaveBeenCalledWith({ ok: false, error: { code: 'UNKNOWN', message: 'Something went wrong.' } }));
  });

  it('ignores unknown, malformed and foreign-target messages', () => {
    const router = createRouter({ GET_JOBS: async () => [] }, (m) => !('target' in m));
    expect(router({ type: 'NOPE' } as never, {}, vi.fn())).toBe(false);
    expect(router(null as never, {}, vi.fn())).toBe(false);
    expect(router({ type: 'OFFSCREEN_STATUS', target: 'offscreen' }, {}, vi.fn())).toBe(false);
  });

  it('sendMessage unwraps success and throws typed errors', async () => {
    (chrome.runtime.sendMessage as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ ok: true, data: { jobId: 'j' } });
    await expect(sendMessage({ type: 'RETRY', jobId: 'j' })).resolves.toEqual({ jobId: 'j' });
    (chrome.runtime.sendMessage as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ ok: false, error: userError('DRM') });
    await expect(sendMessage({ type: 'RETRY', jobId: 'j' })).rejects.toMatchObject({ code: 'DRM' });
  });
});

describe('error mapping', () => {
  it('maps HTTP statuses and Chrome interrupt reasons', () => {
    expect(fromHttpStatus(403).code).toBe('EXPIRED');
    expect(fromHttpStatus(404).message).toMatch(/404/);
    expect(fromHttpStatus(503).code).toBe('INACCESSIBLE');
    expect(fromInterruptReason('NETWORK_DISCONNECTED').code).toBe('NETWORK');
    expect(fromInterruptReason('FILE_ACCESS_DENIED').code).toBe('PERMISSION_DENIED');
    expect(fromInterruptReason('USER_CANCELED').code).toBe('CANCELLED');
    expect(fromInterruptReason('SOMETHING_NEW').message).toMatch(/something new/);
  });
});
