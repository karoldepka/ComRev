'use client';

import { useEffect, useRef } from 'react';
import { getSyncClient } from '../../services/syncClient';
import { boardHref, createBoard } from '../../services/boards';
import { goTo } from '../../services/goTo';
import { LoadingLabel } from '../Spinner';
import { showProblem } from '../problemToast';

/** /b: a new whiteboard (a Board node, queued at once, offline too), then opens it. */
export default function NewBoardPage() {
  const created = useRef(false);
  useEffect(() => {
    if (created.current) return; // once, also when React runs effects twice in development
    created.current = true;
    getSyncClient()
      .then((api) => goTo(boardHref(createBoard(api, 'New board')), { replace: true }))
      .catch((error: unknown) => showProblem('Could not make a new whiteboard', error));
  }, []);
  return <div className="table-loading-state"><LoadingLabel label="Making a new whiteboard…" /></div>;
}
