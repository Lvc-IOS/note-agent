import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import './styles/tokens.css';
import './styles/components.css';
import './styles/screens.css';
import './styles/composer.css';

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error('Elemento #root non trovato');
}

createRoot(rootElement).render(
  <StrictMode>
    <App />
  </StrictMode>
);
