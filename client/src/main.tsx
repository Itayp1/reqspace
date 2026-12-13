import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '@fontsource-variable/inter'
import '@fontsource-variable/jetbrains-mono'
import './index.css'
import App from './App.tsx'
import { ErrorBoundary } from './components/common/ErrorBoundary.tsx'
import { installGlobalErrorHandlers } from './utils/errorReporter'
import { installNoAutofill } from './utils/noAutofill'

installGlobalErrorHandlers()
installNoAutofill()

// A focused number field changes its value when the mouse wheel turns over it, so scrolling a form silently
// edits ports and limits. Dropping the focus first lets the wheel scroll the page instead.
document.addEventListener('wheel', () => {
  const el = document.activeElement;
  if (el instanceof HTMLInputElement && el.type === 'number') el.blur();
}, { passive: true, capture: true });

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
)
