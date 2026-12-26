/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// test.css: Vitest empties CSS imports by default; tokens.test.ts reads them.
export default defineConfig({ plugins: [react()], server: { host: '0.0.0.0' }, test: { css: true } });
