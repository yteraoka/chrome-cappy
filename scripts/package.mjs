// Builds dist/chrome-cappy-<version>.zip for the Chrome Web Store or for sharing (needs `zip`).
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const { version } = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8'));
const zip = join(root, 'dist', `chrome-cappy-${version}.zip`);
mkdirSync(join(root, 'dist'), { recursive: true });
rmSync(zip, { force: true });
execFileSync('zip', ['-r', '-X', zip, 'manifest.json', 'LICENSE', 'icons', 'src', '-x', '*.DS_Store'], { cwd: root, stdio: 'inherit' });
console.log(zip);
