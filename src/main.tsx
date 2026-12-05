import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import './index.css';

createRoot(document.getElementById('root')!).render(
  <ErrorBoundary
    contextLabel="NSE V8 & ECMS Research Workstation"
    onRetry={() => window.location.reload()}
  >
    <App />
  </ErrorBoundary>
);
