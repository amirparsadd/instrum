import { GITHUB_URL } from '../lib/links';
import { Icon, Logo } from './Icon';

const NAV = [
  { label: 'Studio', href: '#/studio', match: '/studio' },
  { label: 'Agent kit', href: '#/agents', match: '/agents' },
  { label: 'Docs', href: '#/docs', match: '/docs' },
];

export function Header({ path }: { path: string }) {
  return (
    <header className="site-header">
      <div className="container header-inner">
        <a href="#/" className="brand" aria-label="Instrum home">
          <Logo />
        </a>
        <nav className="nav" aria-label="Primary">
          {NAV.map((item) => (
            <a
              key={item.href}
              href={item.href}
              className={`nav-link ${path === item.match ? 'is-active' : ''}`}
              aria-current={path === item.match ? 'page' : undefined}
            >
              {item.label}
            </a>
          ))}
        </nav>
        <div className="header-actions">
          <a
            className="icon-link"
            href={GITHUB_URL}
            target="_blank"
            rel="noreferrer"
            aria-label="Instrum on GitHub"
            title="GitHub"
          >
            <Icon name="github" size={19} />
          </a>
          <a href="#/studio" className="btn btn-primary btn-sm header-cta">
            Open the studio
            <Icon name="arrow" size={15} />
          </a>
        </div>
      </div>
    </header>
  );
}

export function Footer() {
  return (
    <footer className="site-footer">
      <div className="container footer-grid">
        <div className="footer-brand">
          <Logo />
          <p>
            Every instrument. Every movement. Every variable that moves the air. A sample-free music engine for
            humans and the agents who work with them.
          </p>
          <p className="footer-fine">0 samples · 100% TypeScript · MIT licensed</p>
        </div>
        <div className="footer-col">
          <h4>Product</h4>
          <a href="#/studio">Studio</a>
          <a href="#/">Instruments &amp; families</a>
          <a href="#/agents">Agent kit</a>
          <a href="#/docs">Documentation</a>
        </div>
        <div className="footer-col">
          <h4>Packages</h4>
          <a href="#/docs">@instrum/core</a>
          <a href="#/docs">@instrum/instruments</a>
          <a href="#/docs">instrum (CLI)</a>
          <code className="footer-code">npx -y instrum</code>
        </div>
        <div className="footer-col">
          <h4>Install</h4>
          <code className="footer-code">npx -y instrum skills install</code>
          <a href="#/agents">Set up your agent</a>
          <a href={GITHUB_URL} target="_blank" rel="noreferrer">
            GitHub &amp; releases <Icon name="external" size={12} />
          </a>
        </div>
      </div>
      <div className="container footer-bottom">
        <span>© 2026 Instrum contributors</span>
        <span className="footer-motto">turn a score into sound — no samples harmed</span>
      </div>
    </footer>
  );
}
