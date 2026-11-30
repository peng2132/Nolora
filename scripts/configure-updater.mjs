import { writeFileSync } from 'node:fs';

const output = process.argv[2];
const pubkey = process.env.NOLORA_UPDATER_PUBLIC_KEY?.trim();
if (!output) throw new Error('Pass the path for the Tauri release config.');
if (!pubkey || !process.env.TAURI_SIGNING_PRIVATE_KEY?.trim()) {
  throw new Error('Set NOLORA_UPDATER_PUBLIC_KEY and TAURI_SIGNING_PRIVATE_KEY before building release packages.');
}

writeFileSync(output, JSON.stringify({
  bundle: { createUpdaterArtifacts: true },
  plugins: { updater: { pubkey } },
}));
