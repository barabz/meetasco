/** meetasco. wordmark — orange word, ink dot (dot follows the text colour so it flips in dark mode). */
export default function Logo({ variant = 'full', className = '' }: { variant?: 'full' | 'mark'; className?: string }) {
  return (
    <span className={`brand-logo brand-logo--${variant} ${className}`} aria-label="meetasco">
      <span className="brand-word" aria-hidden="true">{variant === 'mark' ? 'm' : 'meetasco'}</span>
      <span className="brand-dot" aria-hidden="true" />
    </span>
  );
}
