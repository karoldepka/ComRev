import type { Metadata, Viewport } from 'next';
import CopilotProvider from '../components/CopilotProvider';
import ServiceWorkerRegistrar from '../components/ServiceWorkerRegistrar';
import AuthGate from '../components/AuthGate';
import VisibleViewportVars from '../components/VisibleViewportVars';
import ImageResizing from '../components/ImageResizing';
import TextStyleMotion from '../components/TextStyleMotion';
import ThemedToaster from '../components/ThemedToaster';
import NewVersionNotice from '../components/NewVersionNotice';
import BoardDialog from '../components/board/BoardDialog';
import { THEME_BOOT_SCRIPT } from '../services/themeBoot';
import 'yet-another-react-lightbox/styles.css';
import './globals.css';
import './cursors.css';

// Android Chrome: the on-screen keyboard shrinks the layout, so bottom bars (outliner toolbar) stay above it.
export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  interactiveWidget: 'resizes-content',
};

export const metadata: Metadata = {
  title: 'Structable Tree Table',
  description: 'Resizable grouped React tree table with multi-cell selection',
  // Search engines stay out (docs/auth.md §3): a public link is for who gets it, not for an index.
  // There is no per-table switch to let them in yet.
  robots: { index: false, follow: false },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    // The script below and services/theme.ts write the theme's colours on <html>: not a mismatch to repair.
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_BOOT_SCRIPT }} />
      </head>
      <body>
        <AuthGate>
          <CopilotProvider>
            {children}
          </CopilotProvider>
        </AuthGate>
        <ThemedToaster />
        <NewVersionNotice />
        <BoardDialog />
        <ServiceWorkerRegistrar />
        <VisibleViewportVars />
        <TextStyleMotion />
        <ImageResizing />
      </body>
    </html>
  );
}
