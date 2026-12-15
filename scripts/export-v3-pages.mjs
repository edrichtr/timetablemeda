import { spawnSync } from 'node:child_process';
import { copyFile, cp, readdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { generateSW } from 'workbox-build';

const root = resolve(process.cwd());
const v3Dir = join(root, 'v3');
const v3Out = join(v3Dir, 'out');
const nodeBinDir = dirname(process.execPath);

const env = {
  ...process.env,
  PATH: `${nodeBinDir};${process.env.PATH || ''}`,
  NEXT_GITHUB_PAGES: '1',
};

const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
console.log('1. Đang build bản tĩnh Next.js v3 cho GitHub Pages (/timetablemeda)...');
await rm(join(v3Dir, '.next'), { recursive: true, force: true });
await rm(v3Out, { recursive: true, force: true });
const res = spawnSync(npmCmd, ['--prefix', 'v3', 'run', 'build'], {
  cwd: root,
  env,
  stdio: 'inherit',
  shell: process.platform === 'win32',
});

if (res.status !== 0) {
  process.exit(res.status || 1);
}

console.log('2. Đang tạo Service Worker (Workbox) cho bản tĩnh v3...');
const { count, size, warnings } = await generateSW({
  globDirectory: v3Out,
  globPatterns: ['**/*.{html,js,css,svg,png,jpg,ico,webmanifest,woff2,txt}'],
  globIgnores: ['**/DejaVuSans.ttf', 'sw.js', 'workbox-*.js'],
  modifyURLPrefix: { '': '/timetablemeda/' },
  swDest: join(v3Out, 'sw.js'),
  skipWaiting: true,
  clientsClaim: true,
  cleanupOutdatedCaches: true,
  maximumFileSizeToCacheInBytes: 4 * 1024 * 1024,
  runtimeCaching: [
    {
      urlPattern: /DejaVuSans\.ttf$/i,
      handler: 'CacheFirst',
      options: {
        cacheName: 'meda-fonts',
      },
    },
    {
      urlPattern: /^https:\/\/(?:firestore\.googleapis\.com|identitytoolkit\.googleapis\.com|securetoken\.googleapis\.com|script\.google\.com|bot-api\.zaloplatforms\.com)\//,
      handler: 'NetworkOnly',
    },
  ],
});
for (const warning of warnings) {
  console.warn('[workbox]', warning);
}
console.log(`✓ Workbox precached ${count} files (${(size / 1024).toFixed(1)} KB) -> v3/out/sw.js`);

console.log('3. Đang xuất toàn bộ tệp tĩnh ra thư mục gốc cho GitHub Pages...');
for (const dir of ['_next', 'admin', '404']) {
  await rm(join(root, dir), { recursive: true, force: true });
}
const rootEntries = await readdir(root);
for (const name of rootEntries) {
  if (/^workbox-.*\.js$/.test(name)) {
    await rm(join(root, name), { force: true });
  }
}

const entries = await readdir(v3Out, { withFileTypes: true });
for (const entry of entries) {
  const src = join(v3Out, entry.name);
  const dest = join(root, entry.name);
  if (entry.isDirectory()) {
    await cp(src, dest, { recursive: true });
  } else {
    await copyFile(src, dest);
  }
}

// Required on GitHub Pages so `_next/` directories starting with underscore are served.
await writeFile(join(root, '.nojekyll'), '', 'utf8');
console.log('✓ Đã cập nhật root index.html, index.txt, _next/, admin/, sw.js và .nojekyll sẵn sàng cho GitHub Pages.');
