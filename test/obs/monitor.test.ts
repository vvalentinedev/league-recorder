import { describe, expect, it } from 'vitest';
import { pickMonitor, type MonitorItem } from '../../src/obs/monitor.js';

const m = (itemName: string, itemValue: string, itemEnabled = true): MonitorItem => ({ itemName, itemValue, itemEnabled });

const secondaryFirst = [
  m('Display 2: 1920x1080 @ -1920,0', 'id-left'),
  m('Display 1: 2560x1440 @ 0,0 (Primary Monitor)', 'id-primary'),
  m('Display 3: 1920x1080 @ 2560,0', 'id-right'),
];

describe('pickMonitor', () => {
  it('auto (-1) picks the monitor OBS labels as primary', () => {
    expect(pickMonitor(secondaryFirst, -1)?.itemValue).toBe('id-primary');
  });

  it('auto falls back to the monitor at origin 0,0 when no primary label', () => {
    const items = [m('Display 2: 1920x1080 @ 1920,0', 'b'), m('Display 1: 1920x1080 @ 0,0', 'a')];
    expect(pickMonitor(items, -1)?.itemValue).toBe('a');
  });

  it('auto falls back to the first usable monitor', () => {
    expect(pickMonitor([m('Weird name', 'x'), m('Other', 'y')], -1)?.itemValue).toBe('x');
  });

  it('honours an explicit index', () => {
    expect(pickMonitor(secondaryFirst, 2)?.itemValue).toBe('id-right');
  });

  it('out-of-range index falls back to primary', () => {
    expect(pickMonitor(secondaryFirst, 9)?.itemValue).toBe('id-primary');
  });

  it('skips disabled and empty entries', () => {
    const items = [m('Display 1 (Primary Monitor)', 'p', false), m('', ''), m('Display 2', 'ok')];
    expect(pickMonitor(items, -1)?.itemValue).toBe('ok');
  });

  it('returns null when nothing is usable', () => {
    expect(pickMonitor([], -1)).toBeNull();
    expect(pickMonitor([m('x', '', true)], 0)).toBeNull();
  });
});
