'use client';

type Props = {
  value: unknown;
  /** How many stars (the column's N; 5 unless set). */
  max?: number;
  readOnly?: boolean;
  onChange?: (value: number | null) => void;
};

export const DEFAULT_RATING_MAX = 5;
export const MAX_RATING_MAX = 20;
/** A rating column with other than 5 stars lists `rating_max_N` among its types. */
const RATING_MAX_TYPE = /^rating_max_(\d+)$/;

export function isRatingColumnType(types?: string[] | null): boolean {
  return types?.includes('rating') ?? false;
}

/** The column's number of stars (N in 0..N). */
export function ratingMaxOf(types?: string[] | null): number {
  for (const type of types ?? []) {
    const match = RATING_MAX_TYPE.exec(type);
    const max = match ? Number(match[1]) : NaN;
    if (Number.isInteger(max) && max >= 1 && max <= MAX_RATING_MAX) return max;
  }
  return DEFAULT_RATING_MAX;
}

/** The types of a rating column with `max` stars. */
export function ratingTypes(max: number): string[] {
  return max === DEFAULT_RATING_MAX ? ['rating'] : ['rating', `rating_max_${max}`];
}

export function isUnsetRatingValue(value: unknown): boolean {
  return value === null || value === undefined || value === '';
}

export function normalizeRating(value: unknown, max = DEFAULT_RATING_MAX): number {
  if (isUnsetRatingValue(value)) return 0;
  const raw = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(raw)) return 0;
  const rounded = Math.round(raw * 2) / 2;
  return Math.min(max, Math.max(0, rounded));
}

export function nextRatingValue(currentValue: unknown, star: number, max = DEFAULT_RATING_MAX): number | null {
  const current = normalizeRating(currentValue, max);
  if (star === 1) {
    if (isUnsetRatingValue(currentValue)) return 0;
    if (current === 0) return 0.5;
    if (current === 0.5) return null;
    return 0;
  }
  return current === star ? star - 0.5 : star;
}

function fillForStar(value: number, star: number): number {
  if (value >= star) return 1;
  if (value === star - 0.5) return 0.5;
  return 0;
}

export default function RatingStars({ value, max = DEFAULT_RATING_MAX, readOnly = false, onChange }: Props) {
  const isUnset = isUnsetRatingValue(value);
  const rating = normalizeRating(value, max);
  const canEdit = !readOnly && !!onChange;
  const stars = Array.from({ length: max }, (_, index) => index + 1);

  return (
    <span
      className={[
        'rating-stars',
        canEdit ? 'rating-stars-editable' : '',
        isUnset ? 'rating-stars-unset' : '',
      ].filter(Boolean).join(' ')}
      role={canEdit ? 'radiogroup' : 'img'}
      aria-label={isUnset ? 'Rating unset' : `Rating ${rating} out of ${max}`}
    >
      {stars.map((star) => {
        const fill = fillForStar(rating, star);
        const next = nextRatingValue(value, star, max);
        const title = next === null ? 'Unset rating' : `${next} / ${max}`;
        const starContent = (
          <span className="rating-star-shell" aria-hidden="true">
            <span className="rating-star-empty">&#9734;</span>
            <span className="rating-star-fill" style={{ width: `${fill * 100}%` }}>&#9733;</span>
          </span>
        );

        if (!canEdit) {
          return (
            <span key={star} className="rating-star">
              {starContent}
            </span>
          );
        }

        return (
          <button
            key={star}
            type="button"
            className="rating-star rating-star-button"
            aria-label={next === null ? 'Unset rating' : `Set rating to ${next} out of ${max}`}
            aria-checked={!isUnset && (star === 1 ? rating === 0 || rating === 0.5 : rating === star || rating === star - 0.5)}
            role="radio"
            title={title}
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              onChange(next);
            }}
            onDoubleClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
            }}
          >
            {starContent}
          </button>
        );
      })}
    </span>
  );
}
