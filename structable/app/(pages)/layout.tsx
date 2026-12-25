import type { ReactNode } from 'react';
import PageAtAddress from '../../components/PageAtAddress';

/** The app's own pages: one that shows what its address says, so that going from one to another loads nothing. */
export default function Layout({ children }: { children: ReactNode }) {
  return (
    <>
      <PageAtAddress />
      {children}
    </>
  );
}
