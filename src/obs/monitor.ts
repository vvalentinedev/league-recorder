// Display-fallback monitor selection. Pure so it can be unit-tested.
//
// OBS's monitor_capture source identifies monitors by a per-machine device id
// (`monitor_id`, e.g. "\\?\DISPLAY#...#{...}"). The valid ids for *this* machine
// come from GetInputPropertiesListPropertyItems(propertyName: 'monitor_id'),
// the same list OBS shows in its own dropdown. Item names look like
// "Display 1: 2560x1440 @ 0,0 (Primary Monitor)".

export interface MonitorItem {
  itemName: string;
  itemValue: string;
  itemEnabled?: boolean;
}

/**
 * Pick the monitor to capture.
 * - requested >= 0: that position in the list (falls back to primary if out of range)
 * - requested < 0 (auto): the primary monitor, else the one at origin 0,0, else the first
 * Returns null when there is nothing usable.
 */
export function pickMonitor(items: MonitorItem[], requested: number): MonitorItem | null {
  const usable = items.filter((i) => i.itemEnabled !== false && typeof i.itemValue === 'string' && i.itemValue);
  if (!usable.length) return null;
  if (requested >= 0 && requested < usable.length) return usable[requested]!;
  return (
    usable.find((i) => /primary/i.test(i.itemName)) ??
    usable.find((i) => /@\s*0\s*,\s*0\b/.test(i.itemName)) ??
    usable[0]!
  );
}
