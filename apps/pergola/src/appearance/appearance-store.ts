import { create } from 'zustand';
import { persist } from 'zustand/middleware';

/** The colour of the light over the wisteria; each has its own lit palette in theme.css. */
export type LightTint = 'wisteria' | 'moon' | 'dawn' | 'dusk';
export const lightTints: readonly LightTint[] = ['wisteria', 'moon', 'dawn', 'dusk'];

export type Appearance = {
  light: LightTint;
  /** How strongly the light shows, 0 (an ink draft only) to 100. */
  glow: number;
  /** The light drifts slowly across the art; off, it rests where it starts. */
  drift: boolean;
  /** The still pool of light low on the left. */
  pool: boolean;
  /** How much paper veils the wisteria while there is something to read, 0 to 100. The start page follows in proportion. */
  paper: number;
};

export const defaultAppearance: Appearance = { light: 'wisteria', glow: 100, drift: true, pool: true, paper: 72 };

type AppearanceState = Appearance & {
  set: (change: Partial<Appearance>) => void;
  reset: () => void;
};

const clamp = (value: number) => Math.min(100, Math.max(0, Math.round(value)));

/** The owner's look for this window (WIVYN-52). Renderer preference only: kept in local storage, never sent to the Engine. */
export const useAppearance = create<AppearanceState>()(persist(
  set => ({
    ...defaultAppearance,
    set: change => set(normalize(change)),
    reset: () => set(defaultAppearance),
  }),
  {
    name: 'wivyn.appearance', version: 1,
    partialize: ({ light, glow, drift, pool, paper }) => ({ light, glow, drift, pool, paper }),
    merge: (saved, current) => ({ ...current, ...normalize(saved as Partial<Appearance> | undefined ?? {}) }),
  },
));

/** Drops anything a hand-edited or older store could hold that the page cannot show. */
export function normalize(change: Partial<Appearance>): Partial<Appearance> {
  const next: Partial<Appearance> = {};
  if (change.light !== undefined && lightTints.includes(change.light)) next.light = change.light;
  if (typeof change.glow === 'number' && Number.isFinite(change.glow)) next.glow = clamp(change.glow);
  if (typeof change.paper === 'number' && Number.isFinite(change.paper)) next.paper = clamp(change.paper);
  if (typeof change.drift === 'boolean') next.drift = change.drift;
  if (typeof change.pool === 'boolean') next.pool = change.pool;
  return next;
}

/** The CSS the look becomes on the document root: the light's palette by attribute, strengths as variables. */
export function rootStyle({ light, glow, paper }: Appearance) {
  return { light, vars: { '--vine-glow': String(glow / 100), '--paper-veil': `${paper}%` } };
}

/**
 * Keeps the document root in step with the look. It runs on the store's own change, before React renders, so a
 * backdrop repainting for a new light already reads the new palette.
 */
export function followAppearance(root: HTMLElement) {
  const apply = (look: Appearance) => {
    const { light, vars } = rootStyle(look);
    root.dataset.light = light;
    for (const [name, value] of Object.entries(vars)) root.style.setProperty(name, value);
  };
  apply(useAppearance.getState());
  return useAppearance.subscribe(apply);
}
