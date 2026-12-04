import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './components/App';
import { ErrorBoundary } from './components/ErrorBoundary';
import { DiagramWindow } from './components/DiagramWindow';
import './styles.css';
import './motion.css';

const diagramWindow = new URLSearchParams(window.location.search).get('window') === 'diagram';
createRoot(document.getElementById('root')!).render(
  diagramWindow ? <ErrorBoundary><DiagramWindow /></ErrorBoundary> : <StrictMode><ErrorBoundary><App /></ErrorBoundary></StrictMode>,
);
