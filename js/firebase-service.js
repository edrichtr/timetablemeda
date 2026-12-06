import {
  initializeApp, deleteApp, initializeAuth, browserLocalPersistence, browserSessionPersistence,
  inMemoryPersistence, updateCurrentUser,
  onAuthStateChanged, signInAnonymously, signInWithEmailAndPassword, signOut,
  updatePassword, verifyBeforeUpdateEmail, reauthenticateWithCredential, EmailAuthProvider,
  getFirestore, doc, collection, query, where, orderBy, limit, startAfter, getDocs, getDocsFromServer, getDocFromServer, deleteDoc,
  onSnapshot, runTransaction, serverTimestamp, changeCycle, registrationSettings,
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

// Share the archival transaction with the Apps Script worker.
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
const publicationDoc = week => doc(db, 'meda_publications', week);
const staffDoc = code => doc(db, 'meda_staff', code);
const byWeeks = (name, start, end) => query(collection(db, name), where('week', '>=', start), where('week', '<', end));
const vietnamMidnight = date => Date.parse(date + 'T00:00:00+07:00');
const responsesPerPage = 20;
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
  currentWeek: async () => registrationSettings((await getDocFromServer(stateDoc('config'))).data())?.week,
  saveReg: record => runTransaction(db, async tx => {
    const ref = regDoc(record.id);
    const existing = await tx.get(ref);
    tx.set(ref, { ...record, ts: existing.exists() ? existing.get('ts') : serverTimestamp(),
      updatedAt: serverTimestamp() });
  }),
  deleteReg: id => deleteDoc(regDoc(id)),
  updateWeek: data => changeCycle(weekDatabase, data),
  setSchedule: (data, assignments) => runTransaction(db, async tx => {
    tx.set(stateDoc('schedule'), data);
    tx.set(publicationDoc(data.week), { week: data.week, at: data.at, assignments });
  }),
  clearSchedule: week => runTransaction(db, async tx => {
    const ref = stateDoc('schedule');
    if ((await tx.get(ref)).data()?.week === week) {
      tx.delete(ref);
      tx.delete(publicationDoc(week));
    }
  }),
  watchStaff: (next, error) => listen(collection(db, 'meda_staff'),
    snap => next(snap.docs.map(row => ({ ...row.data(), code: row.id }))), error),
  saveStaff: (code, name, active, adding) => runTransaction(db, async tx => {
    const ref = staffDoc(code);
    const record = (await tx.get(ref)).data();
    if (adding && record) throw new Error('Mã nhân viên này đã có trong danh sách.');
    if (!adding && !record) throw new Error('Không tìm thấy mã nhân viên.');
    const activeSince = !record || (active && !record.active) ? serverTimestamp() : record.activeSince;
    tx.set(ref, { name, active, activeSince });
  }),
  watchChecklistConnection: (next, error) => listen(doc(db, 'meda_operations', 'checklist'),
    snapshot => next(snapshot.data() || null), error),
  checklistForm: async () => (await getDocFromServer(stateDoc('checklistForm'))).data(),
  async checklistResponses({ firstDay, nextMonth }, cursor) {
    const filters = [where('submittedAt', '>=', vietnamMidnight(firstDay)),
      where('submittedAt', '<', vietnamMidnight(nextMonth)), orderBy('submittedAt', 'desc'), limit(responsesPerPage)];
    if (cursor) filters.push(startAfter(cursor));
    const snapshot = await getDocsFromServer(query(collection(db, 'meda_checklist_submissions'), ...filters));
    return {
      responses: snapshot.docs.map(row => row.data()),
      next: snapshot.size === responsesPerPage ? snapshot.docs[responsesPerPage - 1] : null,
    };
  },
  async performance({ firstWeek, firstDay, nextMonth }) {
    const [checklists, registrations] = await Promise.all([
      getDocs(byWeeks('meda_checklist_weeks', firstWeek, nextMonth)),
      getDocs(byWeeks('meda_registration_weeks', firstDay, nextMonth)),
    ]);
    return {
      checklists: checklists.docs.map(snapshot => snapshot.data()),
      registrations: registrations.docs.map(snapshot => snapshot.data()),
    };
  },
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
