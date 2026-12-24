
import { GITHUB_URL } from '../lib/links';
import { Icon, Logo } from './Icon';

const NAV = [
  { label: 'Wizard', href: '#/wizard', match: '/wizard' },
  { label: 'Studio', href: '#/studio', match: '/studio' },
  { label: 'AI setup', href: '#/agents', match: '/agents' },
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
            Play an instrument or make music with your AI assistant.
          </p>
          <p className="footer-fine">Free and open source · MIT license</p>
        </div>
        <div className="footer-col">
          <h4>Product</h4>
          <a href="#/studio">Studio</a>
          <a href="#/wizard">Song wizard</a>
          <a href="#/agents">AI setup</a>
          <a href="#/docs">Documentation</a>
        </div>
        <div className="footer-col">
          <h4>Project</h4>
          <a href={GITHUB_URL}>GitHub ↗</a>
          <a href={GITHUB_URL + '/issues'}>Report an issue ↗</a>
        </div>
        <div className="footer-col">
          <h4>Install</h4>
          <code className="footer-code">npx instrum skills install</code>
          <a href="#/agents">Set up your agent</a>

        </div>
      </div>
      <div className="container footer-bottom">
        <span>© 2026 Instrum contributors</span>
        <span className="footer-motto">turn a score into sound — no samples harmed</span>
      </div>
    </footer>
  );
}
