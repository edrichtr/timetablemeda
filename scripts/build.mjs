import { build } from 'esbuild';
import { copyFile, mkdir } from 'node:fs/promises';

const out = 'js/vendor';
await mkdir(out, { recursive: true });
async function bundle(name, contents) {
  await build({
    stdin: { contents, resolveDir: process.cwd() }, outfile: out + '/' + name + '.js',
    bundle: true, minify: true, format: 'esm', platform: 'browser', target: 'es2020',
    legalComments: 'eof',
  });
}
await bundle('firebase', `
  export { initializeApp, deleteApp } from 'firebase/app';
  export { initializeAuth, browserLocalPersistence, browserSessionPersistence, onAuthStateChanged,
    inMemoryPersistence, updateCurrentUser, signInAnonymously, signInWithEmailAndPassword, signOut, updatePassword,
    verifyBeforeUpdateEmail, reauthenticateWithCredential, EmailAuthProvider, connectAuthEmulator } from 'firebase/auth';
  export { getFirestore, doc, collection, query, where, getDocs, getDocFromServer, setDoc, onSnapshot,
    deleteDoc, runTransaction, serverTimestamp, connectFirestoreEmulator } from 'firebase/firestore';
  export { getFunctions, httpsCallable, connectFunctionsEmulator } from 'firebase/functions';
`);
await bundle('pdf', "export { jsPDF } from 'jspdf'; export { autoTable } from 'jspdf-autotable';");
await copyFile('node_modules/dejavu-fonts-ttf/ttf/DejaVuSans.ttf', out + '/DejaVuSans.ttf');
await copyFile('node_modules/dejavu-fonts-ttf/LICENSE', out + '/DejaVu-LICENSE.txt');
