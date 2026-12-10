/**
 * Small animated meetasco. mark that sits where "Loading…" text used to be.
 * It never covers the page: it takes the same spot in the layout as the text did.
 */
export default function Loader({ label = 'Loading', size = 'md', className = '' }: {
  label?: string; size?: 'sm' | 'md' | 'lg'; className?: string;
}) {
  return (
    <div className={`mloader mloader--${size} ${className}`} role="status" aria-live="polite">
      <span className="mloader-mark" aria-hidden="true">
        <span className="mloader-m">m</span>
        <span className="mloader-dot" />
      </span>
      {size !== 'sm' && <span className="mloader-label">{label}…</span>}
      {size === 'sm' && <span className="sr-only">{label}…</span>}
    </div>
  );
}
