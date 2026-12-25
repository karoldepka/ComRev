'use client';

import { createContext, useContext, type ReactNode } from 'react';
import { allows, type Access, type AccessLevel } from '../services/access';

/** What whoever uses the app may do with what is shown here (undefined: not known, so everything is offered). */
const AccessContext = createContext<Access>(undefined);

/** Everything inside is about something they have this access to: a table, or one node (its menu, its dialog). */
export function AccessScope({ access, children }: { access: Access; children: ReactNode }) {
  return <AccessContext.Provider value={access}>{children}</AccessContext.Provider>;
}

export const useAccess = (): Access => useContext(AccessContext);

/** Whether something may be done here: `may('edit')`. */
export function useMay(): (needed: AccessLevel) => boolean {
  const access = useAccess();
  return (needed) => allows(access, needed);
}

/** Shown only to those who may do it: a menu's entry, a button. */
export function IfMay({ level, children }: { level: AccessLevel; children: ReactNode }) {
  return allows(useAccess(), level) ? <>{children}</> : null;
}
