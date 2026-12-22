import { roundTo } from '../utils/decimal';
import { asTriangular, meanOf, modeOf, triangularLabel } from './tree-table/triangular';

const WIDTH = 30;
const HEIGHT = 12;

/** "2 – 6 – 10" with a small triangle whose peak sits at the most likely value. */
export default function TriangularCell({ value }: { value: unknown }) {
  const t = asTriangular(value);
  if (!t) return null;
  const span = t.max - t.min;
  // Certain (one number typed): no range to draw.
  if (span === 0) return <span className="triangular-cell" title={`Exactly ${t.min}`}>{triangularLabel(t)}</span>;
  const peakX = span > 0 ? ((modeOf(t) - t.min) / span) * WIDTH : WIDTH / 2;
  const mean = roundTo(meanOf(t), 3);
  return (
    <span
      className="triangular-cell"
      title={`Min ${t.min}, most likely ${modeOf(t)}${t.mode === undefined ? ' (half-way)' : ''}, max ${t.max}; mean ${mean}`}
    >
      <svg className="triangular-glyph" width={WIDTH} height={HEIGHT} viewBox={`0 0 ${WIDTH} ${HEIGHT}`} aria-hidden="true">
        <polygon points={`0,${HEIGHT} ${peakX},1 ${WIDTH},${HEIGHT}`} />
      </svg>
      <span>{triangularLabel(t)}</span>
    </span>
  );
}
