import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { copyText } from '../lib/clipboard';

/** Thin inline SVG icon set (stroke-based, 24×24). */
export type IconName =
  | 'play'
  | 'stop'
  | 'download'
  | 'copy'
  | 'check'
  | 'arrow'
  | 'sparkle'
  | 'terminal'
  | 'github'
  | 'refresh'
  | 'chevron'
  | 'wave'
  | 'search'
  | 'external'
  | 'keys'
  | 'strings'
  | 'plucked'
  | 'brass'
  | 'woodwinds'
  | 'percussion'
  | 'electronic'
  | 'voice'
  | 'experimental';

const PATHS: Record<IconName, ReactNode> = {
  play: <path d="M7 4.5v15l12.5-7.5L7 4.5Z" fill="currentColor" stroke="none" />,
  stop: <rect x="6" y="6" width="12" height="12" rx="1.6" fill="currentColor" stroke="none" />,
  download: (
    <>
      <path d="M12 3v12" />
      <path d="m7 10.5 5 5 5-5" />
      <path d="M4 20h16" />
    </>
  ),
  copy: (
    <>
      <rect x="8.5" y="8.5" width="11" height="11" rx="2" />
      <path d="M15.5 8.5V6a1.5 1.5 0 0 0-1.5-1.5H6A1.5 1.5 0 0 0 4.5 6v8A1.5 1.5 0 0 0 6 15.5h2.5" />
    </>
  ),
  check: <path d="m4.5 12.5 5 5 10-11" />,
  arrow: (
    <>
      <path d="M4 12h15" />
      <path d="m13 6 6 6-6 6" />
    </>
  ),
  sparkle: (
    <>
      <path d="M12 3c.5 4.7 2.3 6.5 7 7-4.7.5-6.5 2.3-7 7-.5-4.7-2.3-6.5-7-7 4.7-.5 6.5-2.3 7-7Z" />
      <path d="M19 16c.2 1.8.9 2.5 2.7 2.7-1.8.2-2.5.9-2.7 2.7-.2-1.8-.9-2.5-2.7-2.7 1.8-.2 2.5-.9 2.7-2.7Z" />
    </>
  ),
  terminal: (
    <>
      <rect x="2.8" y="4.5" width="18.4" height="15" rx="2.5" />
      <path d="m7 9.5 3.2 2.7L7 15" />
      <path d="M12.5 15h4.5" />
    </>
  ),
  github: (
    <path
      d="M12 2.2a10 10 0 0 0-3.16 19.49c.5.09.68-.22.68-.48v-1.7c-2.78.6-3.37-1.18-3.37-1.18-.45-1.16-1.11-1.47-1.11-1.47-.91-.62.07-.6.07-.6 1 .07 1.53 1.03 1.53 1.03.9 1.52 2.34 1.08 2.91.83.09-.65.35-1.09.63-1.34-2.22-.25-4.55-1.11-4.55-4.94 0-1.09.39-1.98 1.03-2.68-.1-.25-.45-1.27.1-2.65 0 0 .84-.27 2.75 1.02a9.56 9.56 0 0 1 5 0c1.91-1.29 2.75-1.02 2.75-1.02.55 1.38.2 2.4.1 2.65.64.7 1.03 1.59 1.03 2.68 0 3.84-2.34 4.68-4.57 4.93.36.31.68.92.68 1.85v2.75c0 .27.18.58.69.48A10 10 0 0 0 12 2.2Z"
      fill="currentColor"
      stroke="none"
    />
  ),
  refresh: (
    <>
      <path d="M20 11a8 8 0 0 0-14.5-4.2L4 8.5" />
      <path d="M4 4v4.5h4.5" />
      <path d="M4 13a8 8 0 0 0 14.5 4.2L20 15.5" />
      <path d="M20 20v-4.5h-4.5" />
    </>
  ),
  chevron: <path d="m8 5 7 7-7 7" />,
  wave: (
    <>
      <path d="M3 12h2.5l1.8-6 2.5 12 2.6-10 2 8 1.6-4H21" />
    </>
  ),
  search: (
    <>
      <circle cx="11" cy="11" r="6.5" />
      <path d="m16 16 4.5 4.5" />
    </>
  ),
  external: (
    <>
      <path d="M14 4h6v6" />
      <path d="M20 4 10 14" />
      <path d="M18 14.5V18a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h3.5" />
    </>
  ),
  keys: (
    <>
      <rect x="3.5" y="5" width="17" height="14" rx="2" />
      <path d="M8.5 5v14M15.5 5v14" />
      <path d="M6.5 5v6M12 5v6M17.5 5v6" strokeWidth="2.6" />
    </>
  ),
  strings: (
    <>
      <path d="M4 19C8.5 15 10 8 20 5" />
      <path d="M7 4v16M12 4v16" />
      <path d="M5 8h4M5 16h4" />
    </>
  ),
  plucked: (
    <>
      <path d="M12 3c4.5 2.3 7.5 6.3 7.5 10.3 0 3.8-2.8 6.7-7.5 7.7-4.7-1-7.5-3.9-7.5-7.7C4.5 9.3 7.5 5.3 12 3Z" />
      <path d="M12 8v5" />
    </>
  ),
  brass: (
    <>
      <path d="M3 10.5h9.5l2.5-4v11l-2.5-4H3z" />
      <path d="M15 8.5c2.6 0 4.4-.6 6-2v11c-1.6-1.4-3.4-2-6-2" />
      <path d="M7 10.5V7M10.5 10.5V7" />
    </>
  ),
  woodwinds: (
    <>
      <path d="M4 6.5h16" />
      <path d="M7 6.5 5 20h4l1.2-13.5" />
      <circle cx="12" cy="12" r="1" fill="currentColor" stroke="none" />
      <circle cx="15.8" cy="12" r="1" fill="currentColor" stroke="none" />
      <circle cx="13.9" cy="16" r="1" fill="currentColor" stroke="none" />
      <path d="M16.5 6.5h2" />
    </>
  ),
  percussion: (
    <>
      <ellipse cx="12" cy="8" rx="8" ry="3.2" />
      <path d="M4 8v8c0 1.8 3.6 3.2 8 3.2s8-1.4 8-3.2V8" />
      <path d="m7 3 4.5 5M17 3l-4.5 5" />
    </>
  ),
  electronic: (
    <>
      <path d="M3 12h3l2-7 4 14 3-10 2 5 1.5-2H21" />
    </>
  ),
  voice: (
    <>
      <rect x="9" y="3" width="6" height="11" rx="3" />
      <path d="M5.5 11a6.5 6.5 0 0 0 13 0" />
      <path d="M12 17.5V21M8.5 21h7" />
    </>
  ),
  experimental: (
    <>
      <path d="M12 3v18M3 12h18M5.6 5.6l12.8 12.8M18.4 5.6 5.6 18.4" />
      <circle cx="12" cy="12" r="3.2" fill="var(--bg, #0b0d0c)" />
    </>
  ),
};

export function Icon({
  name,
  size = 18,
  className,
  strokeWidth = 1.8,
}: {
  name: IconName;
  size?: number;
  className?: string;
  strokeWidth?: number;
}) {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {PATHS[name]}
    </svg>
  );
}

export function Logo({ compact = false }: { compact?: boolean }) {
  return (
    <span className="logo">
      <svg className="logo-mark" viewBox="0 0 64 64" aria-hidden="true">
        <rect width="64" height="64" rx="15" fill="var(--bg-elevated)" />
        <path
          d="M9 33h7l4.5-15 6.5 29 6.5-23 5 17 4-8H55"
          fill="none"
          stroke="var(--accent)"
          strokeWidth="4.2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
      {!compact && <span className="logo-word">instrum</span>}
    </span>
  );
}

/** Copy-to-clipboard button with a transient "Copied" state. */
export function CopyButton({
  text,
  label = 'Copy',
  copiedLabel = 'Copied',
  className = '',
  iconOnly = false,
}: {
  text: string;
  label?: string;
  copiedLabel?: string;
  className?: string;
  iconOnly?: boolean;
}) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | null>(null);
  useEffect(() => {
    return () => {
      if (timer.current) window.clearTimeout(timer.current);
    };
  }, []);
  const handle = useCallback(() => {
    void copyText(text).then((ok) => {
      if (!ok) return;
      setCopied(true);
      if (timer.current) window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setCopied(false), 1800);
    });
  }, [text]);
  return (
    <button
      type="button"
      className={`copy-btn ${copied ? 'is-copied' : ''} ${className}`}
      onClick={handle}
      aria-label={copied ? copiedLabel : label}
      title={copied ? copiedLabel : label}
    >
      <Icon name={copied ? 'check' : 'copy'} size={15} />
      {!iconOnly && <span>{copied ? copiedLabel : label}</span>}
    </button>
  );
}
