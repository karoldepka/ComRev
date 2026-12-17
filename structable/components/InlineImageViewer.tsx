'use client';

import { useState, type MouseEvent, type ReactNode } from 'react';
import Lightbox from 'yet-another-react-lightbox';
import Fullscreen from 'yet-another-react-lightbox/plugins/fullscreen';
import Zoom from 'yet-another-react-lightbox/plugins/zoom';

type ImageSlide = { src: string; alt: string };
type ImageViewerState = { slides: ImageSlide[]; index: number };

/**
 * How many screen pixels one pixel of a picture may cover. The viewer's own limit is 1: a picture that fits the screen
 * at its own size could not be zoomed at all.
 */
const MAX_ZOOM_PIXEL_RATIO = 8;

export function useInlineImageViewer(hasImages: boolean): {
  onClick: (event: MouseEvent<HTMLElement>) => void;
  lightbox: ReactNode;
} {
  const [viewer, setViewer] = useState<ImageViewerState | null>(null);

  const onClick = (event: MouseEvent<HTMLElement>) => {
    if (!hasImages || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    const target = event.target;
    if (!(target instanceof Element)) return;
    const imageElement = target.closest<HTMLImageElement>('img.media-preview-image, img.markdown-image')
      ?? target.closest<HTMLAnchorElement>('a.markdown-image-link')?.querySelector<HTMLImageElement>('img.media-preview-image, img.markdown-image');
    if (!imageElement || !event.currentTarget.contains(imageElement)) return;
    const images = Array.from(event.currentTarget.querySelectorAll<HTMLImageElement>('img.media-preview-image, img.markdown-image'));
    const index = images.indexOf(imageElement);
    if (index < 0) return;
    event.preventDefault();
    setViewer({
      slides: images.map((image) => ({ src: image.currentSrc || image.src, alt: image.alt })),
      index,
    });
  };

  return {
    onClick,
    lightbox: hasImages ? (
      <Lightbox
        open={viewer !== null}
        close={() => setViewer(null)}
        slides={viewer?.slides ?? []}
        index={viewer?.index ?? 0}
        carousel={{ finite: false }}
        render={viewer?.slides.length === 1 ? { buttonPrev: () => null, buttonNext: () => null } : undefined}
        plugins={[Zoom, Fullscreen]}
        zoom={{ scrollToZoom: true, maxZoomPixelRatio: MAX_ZOOM_PIXEL_RATIO }}
      />
    ) : null,
  };
}
