import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import '@fontsource-variable/geist'
import './styles/app.css'
import './styles/theme.css'
import './styles/shell.css'
import './styles/party.css'
import './styles/gear.css'

createRoot(document.getElementById('root') as HTMLElement).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
