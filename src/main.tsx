import { StrictMode, Suspense, lazy } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import App from './App';
import { I18nProvider } from './i18n/translations';
import { installFastTooltips } from './utils/fastTooltip';

const PetApp = lazy(() => import('./PetApp'));

const isPetMode =
  typeof window !== 'undefined' &&
  new URLSearchParams(window.location.search).get('mode') === 'pet';

if (typeof document !== 'undefined') {
  if (isPetMode) {
    document.documentElement.classList.add('pet-transparent-mode');
    document.body.classList.add('pet-transparent-mode');
  }
  installFastTooltips(document);
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <I18nProvider>
      {isPetMode ? (
        <Suspense fallback={null}>
          <PetApp />
        </Suspense>
      ) : (
        <App />
      )}
    </I18nProvider>
  </StrictMode>
);
