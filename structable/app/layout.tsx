import type { Metadata, Viewport } from 'next';
import { Toaster } from 'sonner';
import CopilotProvider from '../components/CopilotProvider';
import ServiceWorkerRegistrar from '../components/ServiceWorkerRegistrar';
import AuthGate from '../components/AuthGate';
import VisibleViewportVars from '../components/VisibleViewportVars';
import 'yet-another-react-lightbox/styles.css';
import './globals.css';

// Android Chrome: the on-screen keyboard shrinks the layout, so bottom bars (outliner toolbar) stay above it.
export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  interactiveWidget: 'resizes-content',
};

export const metadata: Metadata = {
  title: 'Structable Tree Table',
  description: 'Resizable grouped React tree table with multi-cell selection',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <AuthGate>
          <CopilotProvider>
            {children}
          </CopilotProvider>
        </AuthGate>
        <Toaster position="bottom-right" theme="dark" richColors />
        <ServiceWorkerRegistrar />
        <VisibleViewportVars />
      </body>
    </html>
  );
}
