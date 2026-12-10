// Builds the static part of the Vercel deployment in frontend/vercel-out:
//   the landing site at / (as delivered, the same files FastAPI serves locally) and
//   the product UI (vite build in dist/) with its index.html renamed app.html, which
//   vercel.json serves for every product route (/login, /home, /fraud/..., /admin/...).
// Landing files win over UI files of the same name, as in backend/app/main.py.
import { cpSync, existsSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'vercel-out');
const dist = join(root, 'dist');
const landing = join(root, 'landing');
const skip = new Set(['README.md', 'vercel.json', '.gitignore']);

if (!existsSync(join(dist, 'index.html'))) throw new Error('Run "npm run build" first: frontend/dist/index.html is missing');
rmSync(out, { recursive: true, force: true });
cpSync(dist, out, { recursive: true });
renameSync(join(out, 'index.html'), join(out, 'app.html'));
if (existsSync(join(landing, 'index.html'))) {
    cpSync(landing, out, { recursive: true, filter: (src) => !skip.has(src.split(/[\\/]/).pop()) });
} else {
    cpSync(join(out, 'app.html'), join(out, 'index.html'));      // no landing site: / is the product
}
// The CDD workbench (frontend/cdd as delivered, built with base /cdd-app/) is served at /cdd-app/;
// its /api/* calls go to api/cdd.mjs (vercel.json). Its own top-level images (it asks for
// /logo-purple-fabric.png) are also placed at / when the product has no file of that name.
const cdd = join(root, 'cdd', 'dist');
if (!existsSync(join(cdd, 'index.html'))) throw new Error('Run "npm run build -- --base=/cdd-app/" in frontend/cdd first: frontend/cdd/dist/index.html is missing');
cpSync(cdd, join(out, 'cdd-app'), { recursive: true });
const cddPage = join(out, 'cdd-app', 'index.html');
const backLink = readFileSync(join(root, 'scripts', 'cdd-back-link.html'), 'utf8');
writeFileSync(cddPage, readFileSync(cddPage, 'utf8').replace('</body>', `${backLink}</body>`));
for (const name of readdirSync(join(root, 'cdd', 'public'))) {
    if (!existsSync(join(out, name))) cpSync(join(root, 'cdd', 'public', name), join(out, name), { recursive: true });
}
console.log('vercel-out ready');
