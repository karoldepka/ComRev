'use client';

import { X } from 'lucide-react';

export type ActiveFilter = { key: string; label: string };

/**
 * The filters in force, each with a ✕ to remove it: rows left out by a filter must never look like lost rows.
 */
export default function FilterChips({ filters, onClear, onClearAll }: {
  filters: ActiveFilter[];
  onClear: (key: string) => void;
  /** Removes every filter at once (offered when there are several). */
  onClearAll?: () => void;
}) {
  if (filters.length === 0) return null;
  return (
    <span className="filter-chips" role="group" aria-label="Filters in force">
      {filters.map((filter) => (
        <span key={filter.key} className="filter-chip">
          <span>{filter.label}</span>
          <button type="button" aria-label={`Remove the filter ${filter.label}`} title="Remove this filter" onClick={() => onClear(filter.key)}>
            <X size={12} aria-hidden />
          </button>
        </span>
      ))}
      {onClearAll && filters.length > 1 && (
        <button type="button" className="filter-chips-clear" title="Remove every filter" onClick={onClearAll}>
          Clear all
        </button>
      )}
    </span>
  );
}

/** Words for each filter: `q` is a text search, `<column>_min` a lowest value, any other an exact value. */
/** `valueLabel`: a filter's value as people read it (names of the chosen nodes, not their ids). */
export function activeFilters(
  filters: Record<string, string>,
  columnLabel: (columnId: string) => string,
  valueLabel: (columnId: string, value: string) => string = (_, value) => value,
): ActiveFilter[] {
  return Object.entries(filters)
    .filter(([, value]) => value !== '')
    .map(([key, value]) => {
      if (key === 'q') return { key, label: `Contains “${value}”` };
      if (key.endsWith('_min')) return { key, label: `${columnLabel(key.slice(0, -'_min'.length))} ≥ ${value}` };
      if (key.endsWith('_like')) return { key, label: `${columnLabel(key.slice(0, -'_like'.length))} contains “${value}”` };
      return { key, label: `${columnLabel(key)} = ${valueLabel(key, value)}` };
    });
}
