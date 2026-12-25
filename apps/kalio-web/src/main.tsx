import React from 'react';
import ReactDOM from 'react-dom/client';
import './index.css';
import { App } from './App';
import { applyTheme, readStoredTheme } from './theme/theme';

// Apply the saved theme (dark by default) before the first render.
applyTheme(readStoredTheme());

const root = document.getElementById('root');
if (!root) throw new Error('#root element not found');

ReactDOM.createRoot(root).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
