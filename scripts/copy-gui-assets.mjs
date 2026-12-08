// Copies renderer static assets (html/css) next to compiled output.
import { cp, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
await mkdir(join(root, 'dist', 'src', 'gui', 'renderer'), { recursive: true });
await cp(join(root, 'src', 'gui', 'renderer', 'index.html'), join(root, 'dist', 'src', 'gui', 'renderer', 'index.html'));
await cp(join(root, 'src', 'gui', 'renderer', 'styles.css'), join(root, 'dist', 'src', 'gui', 'renderer', 'styles.css'));
console.log('[gui] assets copied to dist/src/gui/renderer');
