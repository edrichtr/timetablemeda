import {
  initializeApp, deleteApp, initializeAuth, browserLocalPersistence, browserSessionPersistence,
  inMemoryPersistence, updateCurrentUser,
  onAuthStateChanged, signInAnonymously, signInWithEmailAndPassword, signOut,
  updatePassword, verifyBeforeUpdateEmail, reauthenticateWithCredential, EmailAuthProvider,
  getFirestore, doc, collection, query, where, getDocs, getDocFromServer, setDoc, deleteDoc,
  onSnapshot, runTransaction, serverTimestamp, changeCycle,
  connectAuthEmulator, connectFirestoreEmulator,
} from './vendor/firebase.js';
import { ADMIN_LOGIN_EMAIL, FIREBASE_CONFIG } from './constants.js';
import { cleanRegistration } from './utils.js';

export const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
const params = new URLSearchParams(location.search);
// Firebase Hosting's local emulator uses port 5000. Plain static servers use the published backend.
export const localTest = loopback && (params.get('emulators') === '1' ||
  (!params.has('emulators') && location.port === '5000'));
export const managerView = params.get('view') === 'admin';
const app = initializeApp(
  localTest ? { ...FIREBASE_CONFIG, projectId: 'demo-meda', apiKey: 'demo-key' } : FIREBASE_CONFIG,
  managerView ? 'meda-manager' : 'meda-employee',
);
const auth = initializeAuth(app, { persistence: managerView ? browserSessionPersistence : browserLocalPersistence });
const db = getFirestore(app);
const authEmulatorUrl = 'http://127.0.0.1:9099';
if (localTest) {
  connectAuthEmulator(auth, authEmulatorUrl, { disableWarnings: true });
  connectFirestoreEmulator(db, '127.0.0.1', 8080);
}

// Use the same atomic week transition in a static client and the scheduled function.
const weekDatabase = {
  doc: path => doc(db, path),
  collection: name => ({ doc: () => doc(collection(db, name)) }),
  runTransaction: apply => runTransaction(db, tx => apply({
    get: ref => tx.get(ref),
    set: (ref, value) => tx.set(ref, value),
    update: (ref, value) => tx.update(ref, value),
    delete: ref => tx.delete(ref),
    // Archive rules only allow creation, so a colliding ID aborts the transaction.
    create: (ref, value) => tx.set(ref, value),
  })),
};

const stateDoc = key => doc(db, 'meda', key);
const regDoc = id => doc(db, 'meda_regs', id);
const byWeek = week => query(collection(db, 'meda_regs'), where('week', '==', week));
const registrations = snap => snap.docs.map(d => cleanRegistration({ ...d.data(), id: d.id }));
function listen(ref, next, error) {
  return onSnapshot(ref, { includeMetadataChanges: true }, snap => {
    // A shared device may have data cached for the previous account.
    if (!snap.metadata.fromCache && !snap.metadata.hasPendingWrites) next(snap);
  }, error);
}

export default {
  onAuth: callback => onAuthStateChanged(auth, callback),
  startEmployee: () => signInAnonymously(auth),
  async nextEmployee() {
    // Switch all employee tabs to one new identity only after signup succeeds.
    const temporary = initializeApp(app.options, 'meda-employee-handoff');
    try {
      const temporaryAuth = initializeAuth(temporary, { persistence: inMemoryPersistence });
      if (localTest) connectAuthEmulator(temporaryAuth, authEmulatorUrl, { disableWarnings: true });
      const { user } = await signInAnonymously(temporaryAuth);
      await updateCurrentUser(auth, user);
    } finally {
      await deleteApp(temporary);
    }
  },
  login(identifier, password) {
    const login = identifier.trim();
    const email = login.toLowerCase() === 'admin' ? ADMIN_LOGIN_EMAIL : login;
    return signInWithEmailAndPassword(auth, email, password);
  },
  logout: () => signOut(auth),
  watchRole: (uid, next, error) => listen(doc(db, 'meda_roles', uid), s => next(s.data() || {}), error),
  async changeAccount(currentPassword, newPassword, email) {
    const user = auth.currentUser;
    await reauthenticateWithCredential(user, EmailAuthProvider.credential(user.email, currentPassword));
    if (newPassword) await updatePassword(user, newPassword);
    if (email && email !== user.email) await verifyBeforeUpdateEmail(user, email);
  },
  watchState: (key, next, error) => listen(stateDoc(key), s => next(s.data() || null), error),
  watchRoster: (week, next, error) => listen(byWeek(week), s => next(registrations(s)), error),
  watchMine: (id, next, error) => listen(regDoc(id), s => next(s.data() || null), error),
  currentWeek: async () => (await getDocFromServer(stateDoc('config'))).data()?.week,
  saveReg: record => runTransaction(db, async tx => {
    const ref = regDoc(record.id);
    const existing = await tx.get(ref);
    tx.set(ref, { ...record, ts: existing.exists() ? existing.get('ts') : serverTimestamp() });
  }),
  deleteReg: id => deleteDoc(regDoc(id)),
  updateWeek: data => changeCycle(weekDatabase, data),
  setSchedule: data => setDoc(stateDoc('schedule'), data),
  clearSchedule: week => runTransaction(db, async tx => {
    const ref = stateDoc('schedule');
    if ((await tx.get(ref)).data()?.week === week) tx.delete(ref);
  }),
  watchArchives: (next, error) => listen(collection(db, 'meda_archive'),
    s => next(s.docs.map(d => ({ ...d.data(), id: d.id }))), error),
  async archiveRegistrations(archive) {
    const week = archive.config.week;
    if (archive.registrationsSource === 'meda_regs') {
      return registrations(await getDocs(byWeek(week)));
    }
    return (archive.registrations || []).filter(r => !r.week || r.week === week);
  },
};
