import { describe, expect, it } from 'vitest';
import { VIEWS, stepView } from '../../src/renderer/nav.js';

describe('stepView', () => {
  it('steps through the sections in tab order', () => {
    expect(stepView('recordings', 1)).toBe('clips');
    expect(stepView('clips', 1)).toBe('settings');
    expect(stepView('settings', -1)).toBe('clips');
  });

  it('wraps around at either end', () => {
    expect(stepView(VIEWS[VIEWS.length - 1]!, 1)).toBe(VIEWS[0]);
    expect(stepView(VIEWS[0], -1)).toBe(VIEWS[VIEWS.length - 1]);
  });
});
