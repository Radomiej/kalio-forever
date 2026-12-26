import { AxiosError, type AxiosResponse } from 'axios';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { followRequest } from './followRequest';

const dropped = () => new AxiosError('Network Error', 'ERR_NETWORK');
const answered = (status: number) => new AxiosError('refused', 'ERR', undefined, undefined, { status } as AxiosResponse);

describe('followRequest', () => {
  beforeEach(() => { vi.spyOn(console, 'warn').mockImplementation(() => undefined); });

  it('asks again after a dropped request and after a gateway error', async () => {
    const request = vi.fn().mockRejectedValueOnce(dropped()).mockRejectedValueOnce(answered(503)).mockResolvedValue('running');
    await expect(followRequest(request, undefined, 1)).resolves.toBe('running');
    expect(request).toHaveBeenCalledTimes(3);
  });
  it('passes on a real answer from the backend', async () => {
    const request = vi.fn().mockRejectedValue(answered(404));
    await expect(followRequest(request, undefined, 1)).rejects.toMatchObject({ response: { status: 404 } });
    expect(request).toHaveBeenCalledTimes(1);
  });
  it('gives up when nobody watches any more', async () => {
    const request = vi.fn().mockRejectedValue(dropped());
    let watched = 2;
    await expect(followRequest(request, () => watched-- > 0, 1)).rejects.toThrow('Network Error');
    expect(request).toHaveBeenCalledTimes(3);
  });
});
