import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

process.chdir(fileURLToPath(new URL('..', import.meta.url)));
process.env.PATH = dirname(process.execPath) + delimiter + process.env.PATH;
process.env.FUNCTIONS_DISCOVERY_TIMEOUT ??= '90';
if (existsSync('.tools/emulators')) {
  process.env.FIREBASE_EMULATORS_PATH ??= resolve('.tools/emulators');
}

// Keep Auth credentials and Firestore exports outside either web server's public directory.
const privateDir = join(homedir(), '.meda-schedule');
mkdirSync(privateDir, { recursive: true });
// Firebase replaces its export directory. Preserve the last complete export
// even if Windows interrupts that replacement during shutdown.
const snapshots = ['demo-meda', 'demo-meda-previous'].map(name => join(privateDir, name));
const manifest = dir => join(dir, 'firebase-export-metadata.json');
const latest = snapshots.filter(dir => existsSync(manifest(dir)))
  .sort((a, b) => statSync(manifest(b)).mtimeMs - statSync(manifest(a)).mtimeMs)[0];
const target = snapshots.find(dir => dir !== latest);
const args = ['emulators:start', '--config', resolve('firebase.json'), '--project', 'demo-meda', '--only', 'auth,firestore,functions,hosting',
  '--export-on-exit=' + target];
const source = latest || resolve('.tools/local-login-data');
if (existsSync(manifest(source))) args.push('--import=' + source);
console.log('Trang nhân viên dùng dữ liệu trên máy: http://127.0.0.1:5500/index.html?emulators=1');
console.log('Trang quản lý dùng dữ liệu trên máy: http://127.0.0.1:5500/index.html?emulators=1&view=admin');

const suite = spawn(process.execPath, [resolve('node_modules/firebase-tools/lib/bin/firebase.js'), ...args], {
  cwd: privateDir, stdio: 'inherit',
});
let staticServer;
suite.on('exit', code => {
  staticServer?.kill();
  process.exitCode = code ?? 1;
});
// The Firebase CLI receives the terminal's Ctrl+C and finishes its export before exiting.
process.on('SIGINT', () => {});
try {
  await fetch('http://127.0.0.1:5500/index.html', { method: 'HEAD', signal: AbortSignal.timeout(1500) });
} catch {
  if (suite.exitCode === null) {
    staticServer = spawn(process.execPath, ['node_modules/serve/build/main.js', '.', '-l',
      'tcp://127.0.0.1:5500', '--no-clipboard', '--no-port-switching'], { stdio: 'inherit' });
  }
}
