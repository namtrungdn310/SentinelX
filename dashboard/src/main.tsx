import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'

import './console.css'
import './operations.css'

try {
  if (localStorage.getItem('sentinelx-theme') === 'dark') document.documentElement.dataset.theme = 'dark'
} catch { /* Storage may be blocked */ }

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
