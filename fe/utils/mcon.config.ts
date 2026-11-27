export type MantraText = string | readonly string[];

/** TODO: later unify with journal metrics and user-wide / app-wide categories in DB */
export const CATEGORIES_HARDCODED = {
  motivation: {},
  efficiency: {},
  inspiration: {},
};

export type CategoryKeyHardcoded = keyof Partial<typeof CATEGORIES_HARDCODED>; // make the fields

export type CategoryInclusionHardcoded = {
  intensityPercent?: number;
};

/** Visual configuration applied when /mcon opens — edit here to change the mantra slideshow style. */
export const MCON_VISUAL_PARAMS: Record<string, unknown> = {
  size: 2.5,
  height: 0.5,
  curveSegments: 128,
  bevelEnabled: true,
  bevelThickness: 0.12,
  bevelSize: 0.06,
  bevelOffset: 0,
  bevelSegments: 5,
  color: 0xff6600,
  metalness: 0.85,
  roughness: 0.25,
  envMapIntensity: 1.5,
  equalizeLineWidths: false,
  equalizationMethod: 'fontSize',
  targetWidth: 20,
  lineSpacing: 1.0,
  perspective: 1.0,
  capitalizeText: true,
  sequenceLineDurationMs: 3000,
};

export type MantraEntry = {
  text?: MantraText;
  examples?: string;
  author?: string;
  sentiment?:
    'loving' | 'growth' | 'hardcore' | 'dreaming' | 'calm' | 'focus' | string;
  emotion?: string;
  style?: string;
  /** Free-form category names: mcon's are edited as text in Structable (see slides/mcon-rows.ts). */
  categories?: { [category: string]: CategoryInclusionHardcoded | undefined };
};
