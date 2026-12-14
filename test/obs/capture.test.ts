import { describe, expect, it } from 'vitest';
import { planCaptureSync, type ItemTransform } from '../../src/obs/capture.js';

const canvas = { width: 1920, height: 1080 };

const nativeAt00 = (w: number, h: number): ItemTransform => ({
  sourceWidth: w,
  sourceHeight: h,
  positionX: 0,
  positionY: 0,
  alignment: 5,
  boundsType: 'OBS_BOUNDS_NONE',
  boundsAlignment: 0,
  boundsWidth: 0,
  boundsHeight: 0,
});

const fitted = (w: number, h: number): ItemTransform => ({
  ...nativeAt00(w, h),
  boundsType: 'OBS_BOUNDS_SCALE_INNER',
  boundsWidth: 1920,
  boundsHeight: 1080,
});

describe('planCaptureSync', () => {
  it('fits a windowed game (smaller than the canvas) and hides the fallback', () => {
    const plan = planCaptureSync({ game: nativeAt00(1904, 1009), fallbackEnabled: true, canvas });
    expect(plan.gameTransform).toMatchObject({
      boundsType: 'OBS_BOUNDS_SCALE_INNER',
      boundsWidth: 1920,
      boundsHeight: 1080,
      boundsAlignment: 0,
      positionX: 0,
      positionY: 0,
    });
    expect(plan.fallbackEnabled).toBe(false);
  });

  it('shows the fallback again when the game is not hooked', () => {
    const plan = planCaptureSync({ game: fitted(0, 0), fallbackEnabled: false, canvas });
    expect(plan.gameTransform).toBeNull();
    expect(plan.fallbackEnabled).toBe(true);
  });

  it('changes nothing once in step', () => {
    expect(planCaptureSync({ game: fitted(1904, 1009), fallbackEnabled: false, canvas })).toEqual({
      gameTransform: null,
      fallbackEnabled: null,
    });
    expect(planCaptureSync({ game: fitted(0, 0), fallbackEnabled: true, canvas })).toEqual({
      gameTransform: null,
      fallbackEnabled: null,
    });
  });

  it('refits when the canvas size changes', () => {
    const plan = planCaptureSync({ game: fitted(2560, 1440), fallbackEnabled: false, canvas: { width: 2560, height: 1440 } });
    expect(plan.gameTransform).toMatchObject({ boundsWidth: 2560, boundsHeight: 1440 });
  });
});
