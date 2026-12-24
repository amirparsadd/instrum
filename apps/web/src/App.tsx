import { useEffect } from 'react';
import { Footer, Header } from './components/Layout';
import { useHashRoute } from './hooks/useHashRoute';
import { AgentsPage } from './pages/AgentsPage';
import { DocsPage } from './pages/DocsPage';
import { LandingPage } from './pages/LandingPage';
import { StudioPage } from './pages/StudioPage';

const TITLES: Record<string, string> = {
  '/': 'Instrum — give your AI agent the power to generate music',
  '/studio': 'Studio — Instrum',
  '/agents': 'AI setup — Instrum',
  '/docs': 'Docs — Instrum',
};

export default function App() {
  const route = useHashRoute();
  const path = route.path;

  useEffect(() => {
    if (path === '/wizard') document.getElementById('wizard')?.scrollIntoView();
    else window.scrollTo(0, 0);
    document.title = TITLES[path] ?? TITLES['/']!;
  }, [route]);

  let page;
  switch (path) {
    case '/studio':
      page = <StudioPage key={route.query.toString()} query={route.query} />;
      break;
    case '/agents':
      page = <AgentsPage />;
      break;
    case '/docs':
      page = <DocsPage />;
      break;
    default:
      page = <LandingPage query={route.query} />;
  }

  return (
    <div className="app">
      <Header path={path} />
      {page}
      <Footer />
    </div>
  );
}
