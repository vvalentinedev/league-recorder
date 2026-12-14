import { comboKeys } from '../../shortcuts.js';

/** A shortcut's keys, e.g. [Ctrl] [←]. Nothing when it's unbound. */
export function Kbd({ combo }: { combo: string }) {
  const keys = comboKeys(combo);
  if (keys.length === 0) return null;
  return (
    <span className="kbd-combo">
      {keys.map((k, i) => (
        <kbd key={i}>{k}</kbd>
      ))}
    </span>
  );
}
