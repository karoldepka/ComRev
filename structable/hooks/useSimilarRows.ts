import { useEffect, useState } from 'react';
import { FULL_NAME_COL_ID } from '../components/tree-table/columns';
import { rowTitle } from '../components/tree-table/search';
import type { SyncClient } from '../services/syncClient';
import type { DataRow } from '../types/table';
import logger from '../utils/logger';
import { useDebouncedValue } from './useDebouncedValue';

const DEBOUNCE_MS = 300;
/** Server matches to rank; the best MAX_SIMILAR are shown. */
const CANDIDATE_COUNT = 30;
const MAX_SIMILAR = 5;
/** Shorter words ("a", "of", "JS") match too much to signal a duplicate. */
const MIN_WORD_LENGTH = 3;
/** Share of the typed name's words a row's name must contain. */
const MIN_SIMILARITY = 0.5;

const significantWords = (text: string) =>
  text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((word) => word.length >= MIN_WORD_LENGTH);

/** 0..1: 1 when one name contains the other, else the share of the typed name's words found in the existing one. */
export function nameSimilarity(typed: string, existing: string): number {
  const typedName = typed.trim().toLowerCase();
  const existingName = existing.trim().toLowerCase();
  if (!typedName || !existingName) return 0;
  if (typedName.includes(existingName) || existingName.includes(typedName)) return 1;
  const words = significantWords(typedName);
  return words.length === 0 ? 0 : words.filter((word) => existingName.includes(word)).length / words.length;
}

export type SimilarRow = { row: DataRow; title: string; sameName: boolean };

/**
 * Rows anywhere in the table (not just the loaded page) whose Full Name resembles `name`, best
 * first: the server matches any of its words, then they're ranked here. Offline it searches the
 * cached/bundled copy (see offlineReads.ts).
 */
export function useSimilarRows(api: SyncClient | null, tableId: string, name: string): SimilarRow[] {
  const term = useDebouncedValue(name.trim(), DEBOUNCE_MS);
  const [similar, setSimilar] = useState<SimilarRow[]>([]);

  useEffect(() => {
    if (!api || term.length === 0) {
      setSimilar([]);
      return;
    }
    // Backend `_like` patterns are comma-separated (OR); the whole term stands in for names without long words.
    const words = significantWords(term);
    const patterns = words.length > 0 ? words : [term.replace(/,/g, ' ')];
    const params = new URLSearchParams({ page: '1', per_page: String(CANDIDATE_COUNT) });
    params.set(`${FULL_NAME_COL_ID}_like`, patterns.join(','));

    let active = true;
    api.fetchDataRows(tableId, params)
      .then((payload) => {
        if (!active) return;
        setSimilar(payload.data
          .map((row) => ({ row, title: rowTitle(row), score: nameSimilarity(term, rowTitle(row)) }))
          .filter(({ score }) => score >= MIN_SIMILARITY)
          .sort((a, b) => b.score - a.score)
          .slice(0, MAX_SIMILAR)
          .map(({ row, title }) => ({ row, title, sameName: title.trim().toLowerCase() === term.toLowerCase() })));
      })
      .catch((error: unknown) => {
        if (!active) return;
        logger.warn({ tableId, term, error: String(error) }, 'similar-row search failed');
        setSimilar([]); // results for an older name would mislead
      });
    return () => {
      active = false;
    };
  }, [api, tableId, term]);

  return similar;
}
