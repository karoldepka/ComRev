'use client';

import { Fragment, useEffect, useState } from 'react';
import type { SyncClient } from '../../services/syncClient';
import { classInstanceRows } from '../../services/rowTree';
import type { DataRow } from '../../types/table';
import logger from '../../utils/logger';
import ItemLink from '../ItemLink';
import type { ClassBadge } from './classBadges';
import { rowRichTitle, rowTitle } from './search';

/** Items named per class; the rest are counted. */
const MAX_NAMED = 8;

type Instances = DataRow[] | 'failed';

/**
 * For the confirmation of deleting classes: how many items each class has, and which (as links). They are not
 * deleted with it.
 */
export default function ClassInstancesSummary({ api, classes, badgesOf }: {
  api: SyncClient | null;
  classes: { id: string; title: string }[];
  badgesOf: (row: DataRow) => ClassBadge[];
}) {
  const [found, setFound] = useState<Map<string, Instances> | null>(null);
  const classIdsKey = classes.map((cls) => cls.id).join(' ');

  useEffect(() => {
    if (!api) return;
    let cancelled = false;
    setFound(null);
    const started = performance.now();
    const classIds = classIdsKey.split(' ');
    void Promise.all(classIds.map(async (classId): Promise<[string, Instances]> => {
      try {
        return [classId, await classInstanceRows(api, classId)];
      } catch (error) {
        logger.warn({ error: String(error), classId }, 'delete class: could not count its items');
        return [classId, 'failed'];
      }
    })).then((entries) => {
      if (cancelled) return;
      logger.info({ classes: classIds.length, ms: Math.round(performance.now() - started) }, 'delete class: items counted');
      setFound(new Map(entries));
    });
    return () => { cancelled = true; };
  }, [api, classIdsKey]);

  if (!found) return <p className="dialog-context">Counting the items of {classes.length === 1 ? 'this class' : 'these classes'}…</p>;
  const total = [...found.values()].reduce((sum, rows) => sum + (rows === 'failed' ? 0 : rows.length), 0);
  return (
    <div className="class-instances-summary">
      <p>
        {total === 0
          ? <>No items have {classes.length === 1 ? 'this class' : 'these classes'}.</>
          : <><strong>{total} item{total === 1 ? '' : 's'}</strong> {total === 1 ? 'has' : 'have'} {classes.length === 1 ? 'this class' : 'these classes'}: they are not deleted and keep their values.</>}
      </p>
      {classes.map((cls) => {
        const rows = found.get(cls.id);
        if (!rows || (rows !== 'failed' && rows.length === 0)) return null;
        return (
          <p key={cls.id} className="dialog-context class-instances-line">
            {classes.length > 1 && <>{cls.title} ({rows === 'failed' ? '?' : rows.length}): </>}
            {rows === 'failed'
              ? 'could not count them (offline, and not kept on this device).'
              : (
                <>
                  {rows.slice(0, MAX_NAMED).map((row, index) => (
                    <Fragment key={String(row['id'] ?? '')}>
                      {index > 0 && ', '}
                      <ItemLink tableId={cls.id} rowId={String(row['id'] ?? '')} title={rowTitle(row)} richTitle={rowRichTitle(row)} badges={badgesOf(row)} />
                    </Fragment>
                  ))}
                  {rows.length > MAX_NAMED && <> and {rows.length - MAX_NAMED} more</>}
                </>
              )}
          </p>
        );
      })}
    </div>
  );
}
