// Keeps the League capture filling the canvas. Pure so it can be unit-tested.
//
// In windowed mode the game renders smaller than the canvas (1904x1009 for a
// 1920x1080 window), so at native size it leaves strips uncovered and the
// display capture underneath shows through: another app when alt-tabbed, or a
// second, offset copy of the game when it's focused. So the game item is fitted
// to the canvas, and the display fallback is hidden while the game is hooked:
// any letterbox left over by a different aspect ratio stays black.

export const GAME_INPUT = 'LoL Game';
export const DISPLAY_FALLBACK_INPUT = 'Display Fallback';

/** The SceneItemTransform fields this module reads (OBS WebSocket v5). */
export interface ItemTransform {
  sourceWidth: number;
  sourceHeight: number;
  positionX: number;
  positionY: number;
  alignment: number;
  boundsType: string;
  boundsAlignment: number;
  boundsWidth: number;
  boundsHeight: number;
}

export interface CaptureState {
  game: ItemTransform;
  fallbackEnabled: boolean;
  canvas: { width: number; height: number };
}

export interface CapturePlan {
  /** Transform to apply to the game item, or null if it already fits. */
  gameTransform: Partial<ItemTransform> | null;
  /** New enabled state for the display fallback, or null to leave it. */
  fallbackEnabled: boolean | null;
}

// obs_alignment bits: LEFT=1, TOP=4; 0 is centered.
const TOP_LEFT = 5;
const CENTER = 0;

/** Whether game capture has hooked the game (an unhooked source has no size). */
export function isHooked(game: ItemTransform): boolean {
  return game.sourceWidth > 0 && game.sourceHeight > 0;
}

export function planCaptureSync(s: CaptureState): CapturePlan {
  const fit: Partial<ItemTransform> = {
    positionX: 0,
    positionY: 0,
    alignment: TOP_LEFT,
    boundsType: 'OBS_BOUNDS_SCALE_INNER',
    boundsAlignment: CENTER,
    boundsWidth: s.canvas.width,
    boundsHeight: s.canvas.height,
  };
  const fits = (Object.keys(fit) as (keyof ItemTransform)[]).every((k) => s.game[k] === fit[k]);
  const wantFallback = !isHooked(s.game);
  return {
    gameTransform: fits ? null : fit,
    fallbackEnabled: s.fallbackEnabled === wantFallback ? null : wantFallback,
  };
}
