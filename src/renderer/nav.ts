// The app's sections, in tab order, and stepping between them.

export const VIEWS = ['recordings', 'clips', 'settings', 'log'] as const;
export type View = (typeof VIEWS)[number];

/** The section `dir` steps from `current`, wrapping around at either end. */
export function stepView(current: View, dir: 1 | -1): View {
  const i = VIEWS.indexOf(current);
  return VIEWS[(i + dir + VIEWS.length) % VIEWS.length]!;
}
