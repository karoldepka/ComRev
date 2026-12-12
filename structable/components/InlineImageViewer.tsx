'use client';

import { useState, type MouseEvent, type ReactNode } from 'react';
import Lightbox from 'yet-another-react-lightbox';
import Fullscreen from 'yet-another-react-lightbox/plugins/fullscreen';
import Zoom from 'yet-another-react-lightbox/plugins/zoom';

type ImageSlide = { src: string; alt: string };

export function useInlineImageViewer(hasImages: boolean): {
  onClick: (event: MouseEvent<HTMLSpanElement>) => void;
  lightbox: ReactNode;
} {
  const [image, setImage] = useState<ImageSlide | null>(null);

  const onClick = (event: MouseEvent<HTMLSpanElement>) => {
    if (!hasImages || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    const target = event.target;
    if (!(target instanceof Element)) return;
    const imageElement = target.closest<HTMLImageElement>('img.markdown-image');
    if (!imageElement || !event.currentTarget.contains(imageElement)) return;
    event.preventDefault();
    setImage({ src: imageElement.currentSrc || imageElement.src, alt: imageElement.alt });
  };

  return {
    onClick,
    lightbox: hasImages ? (
      <Lightbox
        open={image !== null}
        close={() => setImage(null)}
        slides={image ? [image] : []}
        plugins={[Zoom, Fullscreen]}
        zoom={{ scrollToZoom: true }}
      />
    ) : null,
  };
}
