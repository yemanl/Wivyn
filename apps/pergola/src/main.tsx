import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './app/App';
import { Providers } from './app/providers';
import { followAppearance } from './appearance/appearance-store';
import './theme.css';

followAppearance(document.documentElement);
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Providers><App /></Providers>
  </StrictMode>,
);
