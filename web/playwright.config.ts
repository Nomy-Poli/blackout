import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: 'e2e',
  timeout: 90_000,
  // One at a time: timing assertions mean nothing when two browsers share the CPU.
  workers: 1,
  reporter: 'list',
  use: {
    baseURL: 'http://127.0.0.1:4173/blackout/',
    channel: process.env['PW_CHANNEL'] ?? 'msedge',
  },
  webServer: {
    command: 'node ../scripts/serve-site.mjs 4173',
    url: 'http://127.0.0.1:4173/blackout/',
    reuseExistingServer: false,
  },
});
