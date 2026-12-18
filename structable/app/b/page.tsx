'use client';

import { useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { getSyncClient } from '../../services/syncClient';
import { boardHref, createBoard } from '../../services/boards';
import { LoadingLabel } from '../../components/Spinner';
import { showProblem } from '../../components/problemToast';

/** /b: a new whiteboard (a Board node, queued at once, offline too), then opens it. */
export default function NewBoardPage() {
  const router = useRouter();
  const created = useRef(false);
  useEffect(() => {
    if (created.current) return; // once, also when React runs effects twice in development
    created.current = true;
    getSyncClient()
      .then((api) => router.replace(boardHref(createBoard(api, 'New board'))))
      .catch((error: unknown) => showProblem('Could not make a new whiteboard', error));
  }, [router]);
  return <div className="table-loading-state"><LoadingLabel label="Making a new whiteboard…" /></div>;
}
