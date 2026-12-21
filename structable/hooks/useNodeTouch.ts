import { useEffect } from 'react';
import { touchNode } from '../services/nodeTouches';

/** While `rowId` is open here (zoomed into, its properties, its slide, a cell of it in the editor), it was touched. */
export function useNodeTouch(tableId: string, rowId: string | null | undefined): void {
  useEffect(() => {
    if (rowId) touchNode(tableId, rowId);
  }, [tableId, rowId]);
}
