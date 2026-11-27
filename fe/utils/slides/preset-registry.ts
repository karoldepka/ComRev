import type { SoundscapeConfig } from '@/store/soundscape-store';
import type { EffectInstance, EffectType } from '@/utils/config-store';
import i18n from '@/utils/i18n';
import type { MantraEntry, MantraText } from '@/utils/mcon.config';
import type { MusicKind } from '@/utils/music-tracks';
import { MUSIC_SOURCES } from '@/utils/music-tracks';
import { estimateReadingTimeMs, TITLE_SLIDE_DURATION_MS_RANGE } from '@/utils/reading-time';
import { stripBoldTags, wrapRichTextWords } from '@/utils/rich-text';
import { nanoid } from 'nanoid/non-secure';
import { getMconMantras, loadMconMantras } from './mcon-content';
import { MANTRAS as MOTIVATION_MANTRAS } from './motivation.data';
import { MANTRAS as PRINCIPLES_MANTRAS } from './principles.data';
import { MANTRAS as QUOTES_MANTRAS } from './quotes.data';
import { VIDEO_CATEGORIES } from './videos.data';

export type { SoundscapeConfig };

export interface SlideEntry {
  id: string;
  name: string;
  text: string;
  author?: string;
  /** Short explanatory caption, rendered smaller than the main slide text. */
  examples?: string;
  /** Fixed display duration for this slide, bypassing the usual word-count estimate (e.g. a title card). */
  durationMsOverride?: number;
  /** Overrides the preset-level soundscape for this specific slide. */
  soundscape?: SoundscapeConfig;
  /** Overrides the full effect pipeline for this specific slide. Off by default (null/undefined = use global). */
  configOverride?: { effectInstances?: EffectInstance[] };
}

export interface PresetDefinition {
  label: string;
  soundscape?: SoundscapeConfig;
  /** Background music (from assets/music) to start playing when this preset loads. */
  music?: MusicKind;
  /** Minimum time each slide stays on screen; overrides the app-wide default for this preset. */
  sequenceLineDurationMs?: number;
  /** 3D scene background color as a hex number (e.g. 0xffffff for white); overrides the default black. Useful for A/B-testing preset variants. */
  background?: number;
  /** Persistent animated background visual (e.g. mandala) applied for the whole preset, in addition to the mainText instance — see utils/three-text-pipes. */
  backgroundPipe?: { type: EffectType; params?: Record<string, unknown> };
  /** Fetches content that lives outside the bundle (e.g. mcon's Structable table); awaited before generateSlides. Must not reject. */
  loadContent?: () => Promise<void>;
  generateSlides: (
    lang?: string,
    categories?: readonly string[],
  ) => SlideEntry[];
}

export function parseCategoriesParam(value?: string | string[]): string[] {
  const raw = Array.isArray(value) ? value.join(',') : value;
  return [
    ...new Set(
      raw
        ?.split(',')
        .map((category) => category.trim())
        .filter(Boolean) ?? [],
    ),
  ];
}

// ── mcon helpers ──────────────────────────────────────────────────────────────

function normalizeMantraText(mantra: MantraText): string {
  return typeof mantra === 'string' ? mantra : mantra.join('\n');
}

function wrapMantraText(text: string, maxChars = 12): string {
  if (text.includes('\n')) return text;
  return wrapRichTextWords(text, maxChars);
}

/**
 * Set by the recording harness (see app/preset/[id]/full-window.tsx) to learn
 * about a translation key that i18n silently fell back to English for —
 * "silently" being the problem: without this, a video recorded for language X
 * can end up showing English content with no indication anything went wrong.
 */
type MissingTranslationListener = (key: string, lang: string) => void;
let missingTranslationListener: MissingTranslationListener | null = null;
export function setMissingTranslationListener(listener: MissingTranslationListener | null): void {
  missingTranslationListener = listener;
}

function reportIfMissing(key: string, lang: string | undefined): void {
  if (!lang || lang === 'en' || !missingTranslationListener) return;
  if (i18n.exists(key, { ns: 'mantras', lng: lang, keySeparator: false })) return;
  missingTranslationListener(key, lang);
}

/**
 * Set by the recording harness (see app/preset/[id]/full-window.tsx) to learn
 * which background-music track a preset wants — the site no longer plays it
 * live (see the TRANSITION_SOUND_VARIANTS comment in three-d.tsx for why),
 * so the recorder needs this reported out-of-band to mix it into the video
 * during post-processing instead.
 */
type AudioConfigListener = (music: MusicKind | undefined) => void;
let audioConfigListener: AudioConfigListener | null = null;
export function setAudioConfigListener(listener: AudioConfigListener | null): void {
  audioConfigListener = listener;
}
export function reportAudioConfig(music: MusicKind | undefined): void {
  audioConfigListener?.(music);
}

function getMantraSlideText(
  title: string,
  entry: MantraEntry,
  lang?: string,
): string {
  const fallback =
    entry.text === undefined ? title : normalizeMantraText(entry.text);
  reportIfMissing(title, lang);
  const raw = lang
    ? i18n.t(title, {
        ns: 'mantras',
        lng: lang,
        keySeparator: false,
        defaultValue: fallback,
      })
    : fallback;
  return wrapMantraText(raw);
}

/** Translated caption ("examples"), looked up under `${title}__examples` — a separate key from the title itself so both can be translated independently. */
function getMantraExamples(
  title: string,
  entry: MantraEntry,
  lang?: string,
): string | undefined {
  if (entry.examples === undefined) return undefined;
  if (!lang) return entry.examples;
  reportIfMissing(`${title}__examples`, lang);
  return i18n.t(`${title}__examples`, {
    ns: 'mantras',
    lng: lang,
    keySeparator: false,
    defaultValue: entry.examples,
  });
}

// ── Registry ──────────────────────────────────────────────────────────────────

function makeSlides(
  prefix: string,
  mantras: Record<string, MantraEntry>,
  lang?: string,
  categories: readonly string[] = [],
): SlideEntry[] {
  return Object.entries(mantras)
    .filter(([, entry]) =>
      categories.length === 0
        ? true
        : categories.some((category) => category in (entry.categories ?? {})),
    )
    .map(([title, entry]) => ({
      id: `${prefix}-${nanoid()}`,
      name: stripBoldTags(title),
      text: getMantraSlideText(title, entry, lang),
      author: entry.author,
      examples: getMantraExamples(title, entry, lang),
    }));
}

/** Like makeSlides, but for an explicit ordered subset of keys (e.g. a curated video) rather than the whole map. Unknown keys are skipped. */
function makeSlidesFromKeys(
  prefix: string,
  mantras: Record<string, MantraEntry>,
  keys: readonly string[],
  lang?: string,
): SlideEntry[] {
  return keys
    .filter((title) => title in mantras)
    .map((title) => {
      const entry = mantras[title];
      return {
        id: `${prefix}-${nanoid()}`,
        name: stripBoldTags(title),
        text: getMantraSlideText(title, entry, lang),
        author: entry.author,
        examples: getMantraExamples(title, entry, lang),
      };
    });
}

function makeTitleSlide(id: string, title: string, lang?: string): SlideEntry {
  reportIfMissing(title, lang);
  const raw = lang
    ? i18n.t(title, {
        ns: 'mantras',
        lng: lang,
        keySeparator: false,
        defaultValue: title,
      })
    : title;
  const text = wrapMantraText(raw);
  return {
    id,
    name: 'Title',
    text,
    // Reading-speed formula, not a fixed guess — see estimateReadingTimeMs —
    // clamped to TITLE_SLIDE_DURATION_MS_RANGE rather than scaled down by
    // SEQUENCE_DURATION_SCALE like a 2-3 word content slide: it's a whole
    // video title, so it needs its own floor to stay readable and its own
    // ceiling so it doesn't drag. No CAPTION_REVEAL_DELAY_MS floor here:
    // title-only slides have no caption, so there's nothing to wait for a reveal.
    durationMsOverride: Math.min(
      TITLE_SLIDE_DURATION_MS_RANGE.max,
      Math.max(TITLE_SLIDE_DURATION_MS_RANGE.min, Math.round(estimateReadingTimeMs(text))),
    ),
  };
}

const PRINCIPLES_TITLE = '7 psychological principles to make you smarter';

function getPrinciplesTitleSlide(lang?: string): SlideEntry {
  return makeTitleSlide('principles-title', PRINCIPLES_TITLE, lang);
}

// Shared by `principles` and its A/B-test variants below — only visual
// styling (e.g. background) should differ between them, so the content and
// pacing config lives in one place.
const principlesBase: Omit<PresetDefinition, 'label' | 'background'> = {
  soundscape: { beatHz: 10, carrier: 200, volume: 0.35 }, // alpha — relaxed focus
  music: 'oceanking-patents',
  backgroundPipe: { type: 'mandala', params: { complexity: 3 } },
  // No fixed floor here: estimateSequenceDurationMs already guarantees each
  // slide stays up for CAPTION_REVEAL_DELAY_MS + however long its own caption
  // takes to read (see app/(tabs)/three-d.tsx), which scales with content
  // instead of forcing every slide — even a one-word caption — to a flat 10s.
  // At the "7 slides" a Short typically shows, that flat floor alone pushed a
  // ~48s video (in the ideal 30-60s Shorts retention window) to ~72s.
  generateSlides: (lang?: string, categories?: readonly string[]) => [
    getPrinciplesTitleSlide(lang),
    ...makeSlides('principles', PRINCIPLES_MANTRAS, lang, categories),
  ],
};

// Auto-generated from videos.data.tsx: one recordable preset per declared
// video, e.g. `preset/video-smarter-7/full-window`. All current videos draw
// their principles from principles.data.tsx, so they reuse principlesBase's
// soundscape/music rather than repeating it per video.
// Cycled per video (see backgroundPipe below) — kept small and distinct
// rather than every MandalaPipe-family type, so each is clearly recognizable
// rather than a wash of near-identical radial patterns. See utils/three-text-pipes.
const BACKGROUND_PIPE_TYPES: EffectType[] = ['mandala', 'starburstRays', 'concentricRipples', 'auroraGlow'];

// Mandala's own complexity range (see MandalaPipeParams.complexity): 1 is the
// original simple single-ring pattern, 6 is a dense, layered, intricate one.
// Cycled independently across just the videos that land on 'mandala' below,
// so that family alone still spans "subtle circular" to "intricate detailed"
// rather than every mandala video looking identical.
const MANDALA_COMPLEXITY_RANGE = [1, 2, 3, 4, 5, 6];

const videoPresetEntries: Record<string, PresetDefinition> = {};
let videoIndex = 0;
let mandalaIndex = 0;
for (const category of VIDEO_CATEGORIES) {
  for (const video of category.videos) {
    const presetId = `video-${video.id}`;
    // Each video gets its own track, cycling through MUSIC_SOURCES by
    // declaration order — deterministic (same video always gets the same
    // track) rather than random, so re-recording doesn't shuffle music.
    const music = MUSIC_SOURCES[videoIndex % MUSIC_SOURCES.length].kind;
    // Same idea for the animated background pattern — a different one per
    // video for visual variety across a batch, always the same one for a
    // given video across re-recordings.
    const backgroundPipeType = BACKGROUND_PIPE_TYPES[videoIndex % BACKGROUND_PIPE_TYPES.length];
    const backgroundPipeParams =
      backgroundPipeType === 'mandala'
        ? { complexity: MANDALA_COMPLEXITY_RANGE[mandalaIndex++ % MANDALA_COMPLEXITY_RANGE.length] }
        : undefined;
    videoIndex++;
    const [sourceMantras, sourceKeys] =
      video.source === 'quotes'
        ? [QUOTES_MANTRAS, Object.keys(video.quotes)]
        : [PRINCIPLES_MANTRAS, Object.keys(video.principles)];
    videoPresetEntries[presetId] = {
      label: `${category.label}: ${video.title}`,
      soundscape: principlesBase.soundscape,
      music,
      backgroundPipe: { type: backgroundPipeType, params: backgroundPipeParams },
      generateSlides: (lang?: string) => [
        makeTitleSlide(`${presetId}-title`, video.title, lang),
        ...makeSlidesFromKeys(presetId, sourceMantras, sourceKeys, lang),
      ],
    };
  }
}

export const PRESET_REGISTRY: Record<string, PresetDefinition> = {
  mcon: {
    label: 'Mantras',
    soundscape: { beatHz: 10, carrier: 200, volume: 0.35 }, // alpha — relaxed focus
    loadContent: loadMconMantras,
    generateSlides: (lang?: string, categories?: readonly string[]) =>
      makeSlides('mcon', getMconMantras(), lang, categories),
  },
  motivation: {
    label: 'Motivation',
    soundscape: { beatHz: 40, carrier: 200, volume: 0.3 }, // gamma — peak performance
    generateSlides: (lang?: string, categories?: readonly string[]) =>
      makeSlides('motivation', MOTIVATION_MANTRAS, lang, categories),
  },
  quotes: {
    label: 'Quotes',
    soundscape: { beatHz: 10, carrier: 200, volume: 0.35 }, // alpha — relaxed focus
    generateSlides: (lang?: string, categories?: readonly string[]) =>
      makeSlides('quotes', QUOTES_MANTRAS, lang, categories),
  },
  principles: {
    label: 'Principles',
    ...principlesBase,
  },
  // A/B-test variant: identical content and pacing, white background instead
  // of the default black — record both and compare retention/CTR.
  'principles-white': {
    label: 'Principles (White BG)',
    ...principlesBase,
    background: 0xffffff,
  },
  ...videoPresetEntries,
};
