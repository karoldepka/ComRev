/** A turning ring in the colour of the text around it, as high as that text. Says nothing to screen readers. */
export function Spinner({ className = '' }: { className?: string }) {
  return <span className={`spinner ${className}`} aria-hidden />;
}

/** Something is on its way: a spinner and what is loading. Fades in, so a quick answer shows no flicker. */
export function LoadingLabel({ label = 'Loading…', className = '' }: { label?: string; className?: string }) {
  return (
    <span className={`loading-label ${className}`} role="status">
      <Spinner />
      {label}
    </span>
  );
}
