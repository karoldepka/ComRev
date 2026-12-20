'use client';

import { useCallback, useEffect } from 'react';
import { createPortal } from 'react-dom';
import dynamic from 'next/dynamic';
import { useBehaviorSubject } from '../../hooks/useBehaviorSubject';
import { closeBoardDialog, openedBoard$ } from '../../services/boardCells';
import { redrawBoardPicture } from './boardPictures';
import { LoadingLabel } from '../Spinner';

// Loaded when a drawing is first opened: the drawing library is large, and most pages never need it.
const BoardPage = dynamic(() => import('./BoardPage'), {
  ssr: false,
  loading: () => <div className="table-loading-state"><LoadingLabel /></div>,
});

/** Whether Escape belongs to what is being typed or drawn (text on the board, a field) rather than to the dialog. */
const escapeIsTaken = (event: KeyboardEvent): boolean =>
  event.defaultPrevented || (event.target instanceof HTMLElement && (event.target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(event.target.tagName)));

/**
 * A drawing from a cell (DrawingCell), opened over the page to draw on: the whole board, live, as on its own page.
 * Closed with ✕, Escape or a click beside it; the cell then shows what was drawn.
 */
export default function BoardDialog() {
  const boardId = useBehaviorSubject(openedBoard$, null);
  const close = useCallback(() => {
    if (boardId) redrawBoardPicture(boardId);
    closeBoardDialog();
  }, [boardId]);

  useEffect(() => {
    if (!boardId) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !escapeIsTaken(event)) close();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [boardId, close]);

  if (!boardId) return null;
  return createPortal(
    <div className="dialog-backdrop board-dialog-backdrop" onMouseDown={close}>
      <div className="board-dialog" role="dialog" aria-modal="true" aria-label="Drawing" onMouseDown={(event) => event.stopPropagation()}>
        <BoardPage boardId={boardId} onClose={close} />
      </div>
    </div>,
    document.body,
  );
}
