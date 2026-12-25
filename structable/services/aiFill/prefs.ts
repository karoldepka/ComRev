/** The AI fill's choices, remembered on the device (services/settings.ts). */

export const DEFAULT_OLLAMA_ENDPOINT = 'http://localhost:11434';
/**
 * Qwen3 8B: about 5 GB at 4 bits, so it fits with its context in 8 GB of graphics memory, and among the small
 * open models one of the best at using tools (searching, reading pages) and answering in a given JSON shape.
 */
export const RECOMMENDED_MODEL = 'qwen3:8b';
/** Its download (`ollama pull qwen3:8b`). */
export const RECOMMENDED_MODEL_SIZE = '5.2 GB';

export type AiFillPrefs = {
  /** Where Ollama answers. */
  endpoint: string;
  model: string;
  /** Let the model search the web and read pages (through Structable's server). */
  webSearch: boolean;
  /** Let a model that can reason before answering do so: better answers, slower. */
  think: boolean;
  fillCells: boolean;
  addColumns: boolean;
  addRows: boolean;
  newColumns: number;
  newRows: number;
  onlyEmpty: boolean;
};

export const DEFAULT_AI_FILL_PREFS: AiFillPrefs = {
  endpoint: DEFAULT_OLLAMA_ENDPOINT,
  model: RECOMMENDED_MODEL,
  webSearch: true,
  think: false,
  fillCells: true,
  addColumns: false,
  addRows: false,
  newColumns: 3,
  newRows: 5,
  onlyEmpty: true,
};
