'use client';

import { useEffect, useRef } from 'react';
import { boardCellElement, fillBoardPictures } from '../utils/boardCellElements';

/** A drawing in plain cell text (DrawingCell): the same element as in formatted text, made in its place. */
export default function BoardCell({ name, boardId, interactive }: { name: string; boardId: string; interactive: boolean }) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const holder = ref.current;
    if (!holder) return;
    holder.replaceChildren(boardCellElement(name, boardId, interactive));
    fillBoardPictures(holder);
  }, [name, boardId, interactive]);
  return <span ref={ref} className="board-cell-holder" />;
}
