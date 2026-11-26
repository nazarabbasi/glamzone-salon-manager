import React from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import { initSplash } from './lib/splash'
import './styles/global.css'

initSplash()

createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
)
