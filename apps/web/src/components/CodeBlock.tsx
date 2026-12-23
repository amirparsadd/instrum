import type { ReactNode } from 'react';
import { CopyButton } from './Icon';

export function CodeBlock({
  code,
  title,
  actions,
  className = '',
  scroll = true,
  plain = false,
  wrap = false,
}: {
  code: string;
  title?: ReactNode;
  actions?: ReactNode;
  className?: string;
  scroll?: boolean;
  plain?: boolean;
  wrap?: boolean;
}) {
  return (
    <div className={`codeblock ${plain ? 'codeblock-plain' : ''} ${wrap ? 'codeblock-wrap' : ''} ${className}`}>
      {(title || !plain) && (
        <div className="codeblock-head">
          <span className="codeblock-title">{title ?? 'code'}</span>
          <div className="codeblock-actions">
            {actions}
            <CopyButton text={code} className="copy-btn-ghost" />
          </div>
        </div>
      )}
      <pre className={`codeblock-pre ${scroll ? 'is-scroll' : ''}`}>
        <code>{code}</code>
      </pre>
    </div>
  );
}

/** A compact install/command line with a copy button. */
export function CommandBox({
  command,
  label,
  className = '',
  tone = 'lime',
}: {
  command: string;
  label?: string;
  className?: string;
  tone?: 'lime' | 'plain';
}) {
  return (
    <div className={`command-box command-${tone} ${className}`}>
      <div className="command-row">
        <span className="command-prompt" aria-hidden="true">
          $
        </span>
        <code className="command-text">{command}</code>
        <CopyButton text={command} iconOnly className="copy-btn-ghost command-copy" />
      </div>
      {label && <span className="command-label">{label}</span>}
    </div>
  );
}
