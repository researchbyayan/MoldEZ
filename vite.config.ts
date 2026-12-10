import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
export default defineConfig({ plugins: [react()], define: { 'process.env.NODE_ENV': JSON.stringify('production') }, build: { outDir: 'dist-ui', emptyOutDir: true, lib: { entry: 'src/main.tsx', name: 'MoldEZUI', formats: ['iife'], fileName: () => 'moldez-ui.js' }, cssCodeSplit: false, rollupOptions: { output: { assetFileNames: (a) => a.name?.endsWith('.css') ? 'moldez-ui.css' : '[name][extname]' } } } });
