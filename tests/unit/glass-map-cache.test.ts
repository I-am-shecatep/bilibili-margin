import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { koraGlassCanvas, materialCanvas } from '../../src/content/ui/material-maps';

vi.mock('../../src/content/ui/material-maps', () => ({ koraGlassCanvas: vi.fn(), materialCanvas: vi.fn() }));
beforeEach(() => { vi.resetModules(); vi.clearAllMocks(); });
afterEach(() => { vi.restoreAllMocks(); });

it('shares pending encodes and warm URLs, evicting unused shapes while keeping both active consumers valid', async () => {
  const { acquireGlassMap, releaseGlassMap } = await import('../../src/content/ui/glass-map-cache');
  let finish!: BlobCallback;
  const canvas = { toBlob: (done: BlobCallback) => { finish = done; } } as HTMLCanvasElement;
  vi.mocked(koraGlassCanvas).mockReturnValue(canvas);
  vi.mocked(materialCanvas).mockReturnValue(canvas);
  let seq = 0;
  vi.spyOn(URL, 'createObjectURL').mockImplementation(() => `blob:${++seq}`);
  const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  const first = acquireGlassMap(40, 20, 5, 4, false);
  const second = acquireGlassMap(40, 20, 5, 4, false);
  expect(koraGlassCanvas).toHaveBeenCalledTimes(1);
  finish(new Blob());
  expect(await first.ready).toBe(await second.ready);
  releaseGlassMap(first);
  for (let w = 40; w < 90; w++) {
    const map = acquireGlassMap(w, 20, 5, 4, true);
    finish(new Blob());
    await map.ready;
    releaseGlassMap(map);
  }
  expect(revoke).toHaveBeenCalledTimes(seq - 24);
  expect(revoke).not.toHaveBeenCalledWith(await second.ready);
  releaseGlassMap(second);
  const again = acquireGlassMap(40, 20, 5, 4, false);
  expect(await again.ready).toBe('blob:1');
  releaseGlassMap(again);
});

it('retries a failed PNG encoding with the same geometry', async () => {
  const { acquireGlassMap, releaseGlassMap } = await import('../../src/content/ui/glass-map-cache');
  const encode = vi.fn().mockImplementationOnce((done: BlobCallback) => done(null))
    .mockImplementationOnce((done: BlobCallback) => done(new Blob()));
  vi.mocked(koraGlassCanvas).mockReturnValue({ toBlob: encode } as unknown as HTMLCanvasElement);
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:retry');
  const failed = acquireGlassMap(70, 30, 5, 4, false);
  expect(await failed.ready).toBeNull();
  releaseGlassMap(failed);
  const next = acquireGlassMap(70, 30, 5, 4, false);
  expect(await next.ready).toBe('blob:retry');
  releaseGlassMap(next);
});
