import { initializeApp, getApps, deleteApp, FirebaseApp } from 'firebase/app';
import {
  getAuth,
  initializeAuth,
  browserLocalPersistence,
  browserSessionPersistence,
  inMemoryPersistence,
  onAuthStateChanged,
  signInAnonymously,
  signInWithEmailAndPassword,
  signOut,
  updateCurrentUser,
  updatePassword,
  verifyBeforeUpdateEmail,
  reauthenticateWithCredential,
  EmailAuthProvider,
  User,
  connectAuthEmulator,
} from 'firebase/auth';
import {
  getFirestore,
  initializeFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
  connectFirestoreEmulator,
  doc,
  collection,
  query,
  where,
  orderBy,
  limit,
  startAfter,
  getDocs,
  getDocFromServer,
  setDoc,
  updateDoc,
  deleteDoc,
  onSnapshot,
  runTransaction,
  serverTimestamp,
  DocumentData,
  DocumentReference,
  DocumentSnapshot,
  Firestore,
  Query,
  Transaction,
} from 'firebase/firestore';
import { getStorage, ref, uploadBytes, getDownloadURL } from 'firebase/storage';
import { ADMIN_LOGIN_EMAIL, FIREBASE_CONFIG } from './constants';
import {
  AutoSchedule,
  WeekConfig,
  activeMonday,
  defaultSettings,
  normalizeAutoSchedule,
  upcomingCycle,
  validateAutoSchedule,
  validateWeekSettings,
  windowForWeek,
  registrationSettings,
} from './cycle';
import { ChecklistTemplate } from './checklist-templates';
import { cleanRegistration, RegistrationRecord, ScheduleAssignment } from './scheduling';
import { ChecklistSubmission, LeaderEvaluationInput, StaffMember } from './workforce-report';
import type { LeaderEvaluationEntry } from './leader-evaluation';
import { ZaloOperationsConfig, ZaloPublicConfig, ZaloQueueEntry } from './zalo-flow';

export type AppMode = 'employee' | 'admin';

export interface PublicStaffMember {
  code: string;
  name: string;
}

export interface SheetsConfig {
  sheetId?: string;
  leaderSheetId?: string;
  leaderSheetTitle?: string;
  autoSync?: boolean;
  sheetTitle?: string;
  lastSyncedAt?: number;
  lastSyncedCount?: number;
  lastSyncError?: string;
  updatedAt?: number;
}

const appCache = new Map<AppMode, { app: FirebaseApp; auth: ReturnType<typeof getAuth>; db: Firestore }>();

export function isLocalEmulatorMode(): boolean {
  if (typeof window === 'undefined') return false;
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname);
  if (!loopback) return false;
  const params = new URLSearchParams(window.location.search);
  return params.get('emulators') === '1' || (!params.has('emulators') && window.location.port === '5000');
}

function getAppContext(mode: AppMode) {
  if (typeof window === 'undefined') {
    throw new Error('Firebase client chỉ chạy trên trình duyệt.');
  }
  const cached = appCache.get(mode);
  if (cached) return cached;

  const localTest = isLocalEmulatorMode();
  const appName = mode === 'admin' ? 'meda-v3-manager' : 'meda-v3-employee';
  const existing = getApps().find(a => a.name === appName);
  const firebaseCfg = localTest ? { ...FIREBASE_CONFIG, projectId: 'demo-meda', apiKey: 'demo-key' } : FIREBASE_CONFIG;
  const app = existing || initializeApp(firebaseCfg, appName);
  let auth: ReturnType<typeof getAuth>;
  let db: Firestore;
  if (existing) {
    auth = getAuth(app);
    db = getFirestore(app);
  } else {
    auth = initializeAuth(app, {
      persistence: mode === 'admin' ? browserSessionPersistence : browserLocalPersistence,
    });
    if (localTest) {
      db = getFirestore(app);
      connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
      connectFirestoreEmulator(db, '127.0.0.1', 8080);
    } else {
      try {
        db = initializeFirestore(app, {
          localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }),
        });
      } catch {
        db = getFirestore(app);
      }
    }
  }
  const ctx = { app, auth, db };
  appCache.set(mode, ctx);
  return ctx;
}

function listen<T>(
  target: DocumentReference<DocumentData> | Query<DocumentData>,
  next: (snap: T) => void,
  error?: (err: Error) => void,
  { allowCache = false }: { allowCache?: boolean } = {},
) {
  return onSnapshot(
    target as unknown as DocumentReference<DocumentData>,
    { includeMetadataChanges: true },
    snap => {
      if (allowCache || (!snap.metadata.fromCache && !snap.metadata.hasPendingWrites)) {
        next(snap as unknown as T);
      }
    },
    error,
  );
}

const vietnamMidnight = (date: string) => Date.parse(date + 'T00:00:00+07:00');
const vaultPayload = (config: Partial<ZaloOperationsConfig>, updatedAt = Date.now()) => ({
  apiType: config?.apiType || 'zalo-bot',
  botToken: config?.botToken || '',
  apiEndpoint: config?.apiEndpoint || '',
  deliveryMode: config?.deliveryMode || 'direct-with-queue',
  webhookUrl: config?.webhookUrl || '',
  webhookSecret: config?.webhookSecret || '',
  adminChatId: config?.adminChatId || '',
  groupChatId: config?.groupChatId || '',
  lastTestedAt: typeof config?.lastTestedAt === 'number' && Number.isFinite(config.lastTestedAt) ? config.lastTestedAt : null,
  lastTestError: config?.lastTestError || '',
  version: 1,
  updatedAt,
});

async function archiveOutgoingPublishedWeek(db: Firestore, tx: Transaction, scheduleRef: DocumentReference, week: string, now: number) {
  const schedule = (await tx.get(scheduleRef)).data() as { week?: string } | undefined;
  if (!schedule || schedule.week === week) return schedule || null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(schedule.week || ''))) {
    throw new Error('Kiểm tra tuần của lịch đã công bố.');
  }
  tx.set(doc(collection(db, 'meda_archive')), {
    config: { week: schedule.week },
    schedule,
    registrationsSource: 'meda_regs',
    archivedAt: now,
    status: 'completed',
  });
  tx.delete(scheduleRef);
  return null;
}

function needsCyclePreparation(config: WeekConfig) {
  const expectedNext = upcomingCycle(config);
  return !Number.isFinite(config.deadlineMs) ||
    !config.autoSchedule ||
    JSON.stringify(config.nextCycle ?? null) !== JSON.stringify(expectedNext);
}

async function runChangeCycle(db: Firestore, {
  instant = new Date(),
  settings,
  expectedWeek,
  lock,
  prepare = false,
  autoSchedule,
  applyToCurrent = false,
}: {
  instant?: Date | number;
  settings?: { week: string; per: number; deadlineMs: number; opensAtMs?: number | null; autoSchedule?: AutoSchedule };
  expectedWeek?: string | null;
  lock?: boolean;
  prepare?: boolean;
  autoSchedule?: AutoSchedule;
  applyToCurrent?: boolean;
} = {}) {
  const now = new Date(instant).getTime();
  const configRef = doc(db, 'meda', 'config');
  const scheduleRef = doc(db, 'meda', 'schedule');

  return runTransaction(db, async tx => {
    const snap = await tx.get(configRef);
    const old = snap.data() as WeekConfig | undefined;
    const current = old?.week || null;

    if (expectedWeek !== undefined && expectedWeek !== current) {
      throw new Error('Tuần đã thay đổi. Vui lòng kiểm tra lại cài đặt.');
    }

    if (old && prepare) {
      await archiveOutgoingPublishedWeek(db, tx, scheduleRef, current!, now);
      if (needsCyclePreparation(old)) {
        const deadlineMs = Number.isFinite(old.deadlineMs) ? old.deadlineMs : Date.parse(old.deadline);
        const normalizedAuto = normalizeAutoSchedule(old.autoSchedule);
        const prepared = { ...old, deadlineMs, autoSchedule: normalizedAuto };
        tx.update(configRef, { deadlineMs, autoSchedule: normalizedAuto, nextCycle: upcomingCycle(prepared) });
      }
      return current;
    }

    if (autoSchedule !== undefined && !settings && lock === undefined) {
      const validAuto = validateAutoSchedule(autoSchedule);
      if (!old) {
        const initial = defaultSettings(activeMonday(instant, validAuto), 2, validAuto);
        initial.nextCycle = upcomingCycle(initial);
        tx.set(configRef, initial);
        tx.set(doc(db, 'meda', 'cycle'), { week: initial.week, createdAt: now });
        tx.set(doc(db, 'meda', 'lastReset'), { previousWeek: null, newWeek: initial.week, performedAt: now, type: 'administrator' });
        return initial.week;
      }
      const patch: Record<string, unknown> = { autoSchedule: validAuto };
      if (applyToCurrent && current) {
        const win = windowForWeek(current, validAuto);
        patch.opensAtMs = win.opensAtMs;
        patch.deadlineMs = win.deadlineMs;
        patch.deadline = win.deadline;
        patch.locked = false;
        patch.forceOpen = false;
      }
      patch.nextCycle = upcomingCycle({ ...old, ...patch });
      tx.update(configRef, patch);
      return current;
    }

    if (lock !== undefined) {
      if (!current || typeof lock !== 'boolean') throw new Error('Chưa có tuần làm việc.');
      const normalizedAuto = normalizeAutoSchedule(old!.autoSchedule);
      const deadlineMs = Number.isFinite(old!.deadlineMs) ? old!.deadlineMs : Date.parse(old!.deadline);
      const beforeOpen = Number.isFinite(old!.opensAtMs) && now < (old!.opensAtMs ?? 0);
      tx.update(configRef, {
        locked: lock,
        forceOpen: !lock && (deadlineMs <= now || beforeOpen),
        deadlineMs,
        autoSchedule: normalizedAuto,
        nextCycle: upcomingCycle({ ...old, autoSchedule: normalizedAuto }),
      });
      return current;
    }

    const existingAuto = normalizeAutoSchedule(old?.autoSchedule);
    const next = settings
      ? (validateWeekSettings(settings) as unknown as WeekConfig)
      : defaultSettings(activeMonday(instant, existingAuto), old?.per, existingAuto);
    const nextAuto = next.autoSchedule ?? existingAuto;

    if (current && current >= next.week) {
      if (!settings) return current;
      if (current > next.week) throw new Error('Chỉ có thể chuyển sang tuần sau.');
      const merged: WeekConfig = {
        ...next,
        autoSchedule: nextAuto,
        forceOpen: old!.deadlineMs === next.deadlineMs && old!.forceOpen === true,
      };
      merged.nextCycle = upcomingCycle({ ...old, ...merged });
      tx.update(configRef, merged as unknown as Record<string, unknown>);
      return current;
    }

    if (current) {
      const archiveRef = doc(db, 'meda_archive', current);
      const existingArchive = (await tx.get(archiveRef)).data();
      const targetArchive = existingArchive ? doc(db, 'meda_archive', `${current}~${next.week}`) : archiveRef;
      const schedule = await archiveOutgoingPublishedWeek(db, tx, scheduleRef, current, now);
      tx.set(targetArchive, { config: old, schedule, registrationsSource: 'meda_regs', archivedAt: now, status: 'completed' });
      if (schedule) tx.delete(scheduleRef);
    } else {
      await archiveOutgoingPublishedWeek(db, tx, scheduleRef, next.week, now);
    }

    const created: WeekConfig = { ...next, autoSchedule: nextAuto, locked: false, forceOpen: false };
    created.nextCycle = upcomingCycle(created);
    tx.set(configRef, created);
    tx.set(doc(db, 'meda', 'cycle'), { week: next.week, createdAt: now });
    tx.set(doc(db, 'meda', 'lastReset'), { previousWeek: current, newWeek: next.week, performedAt: now, type: settings ? 'administrator' : 'server' });
    return next.week;
  });
}

export function createFirebaseClient(mode: AppMode) {
  const { app, auth, db } = getAppContext(mode);
  const stateDoc = (key: string) => doc(db, 'meda', key);
  const regDoc = (id: string) => doc(db, 'meda_regs', id);
  const byWeek = (week: string) => query(collection(db, 'meda_regs'), where('week', '==', week));
  const metaDoc = () => doc(db, 'meda_operations', 'zaloVaultMeta');
  const vaultDoc = (docId: string) => doc(db, 'zalo_vault', docId);
  const byWeeks = (name: string, start: string, end: string) =>
    query(collection(db, name), where('week', '>=', start), where('week', '<', end));

  return {
    getCurrentUid: () => auth.currentUser?.uid || null,
    getCurrentEmail: () => auth.currentUser?.email || '',
    onAuth: (callback: (user: User | null) => void) => onAuthStateChanged(auth, callback),
    startEmployee: () => signInAnonymously(auth),
    async nextEmployee() {
      const temporary = initializeApp(app.options, 'meda-v3-employee-handoff-' + Date.now());
      try {
        const tempAuth = initializeAuth(temporary, { persistence: inMemoryPersistence });
        if (isLocalEmulatorMode()) {
          connectAuthEmulator(tempAuth, 'http://127.0.0.1:9099', { disableWarnings: true });
        }
        const { user } = await signInAnonymously(tempAuth);
        await updateCurrentUser(auth, user);
      } finally {
        await deleteApp(temporary);
      }
    },
    login(identifier: string, password: string) {
      const login = identifier.trim();
      const email = login.toLowerCase() === 'admin' ? ADMIN_LOGIN_EMAIL : login;
      return signInWithEmailAndPassword(auth, email, password);
    },
    logout: () => signOut(auth),
    async changeAccount(currentPassword: string, newPassword?: string, email?: string) {
      const user = auth.currentUser;
      if (!user?.email) throw new Error('Chưa đăng nhập.');
      await reauthenticateWithCredential(user, EmailAuthProvider.credential(user.email, currentPassword));
      if (newPassword) await updatePassword(user, newPassword);
      if (email && email !== user.email) await verifyBeforeUpdateEmail(user, email);
    },
    watchRole: (uid: string, next: (data: { role?: string; legacyRegistrationId?: string }) => void, error?: (err: Error) => void) =>
      listen<DocumentSnapshot>(doc(db, 'meda_roles', uid), s => next((s.data() as { role?: string; legacyRegistrationId?: string }) || {}), error),
    watchState: <T = Record<string, unknown>>(key: string, next: (data: T | null) => void, error?: (err: Error) => void) =>
      listen<DocumentSnapshot>(stateDoc(key), s => next((s.data() as T) || null), error, { allowCache: true }),
    watchRoster: (week: string, next: (list: RegistrationRecord[]) => void, error?: (err: Error) => void) =>
      listen<{ docs: DocumentSnapshot[] }>(byWeek(week), s => next(s.docs.map(d => cleanRegistration({ ...d.data(), id: d.id }))), error),
    watchMine: (id: string, next: (data: Record<string, unknown> | null) => void, error?: (err: Error) => void) =>
      listen<DocumentSnapshot>(regDoc(id), s => next((s.data() as Record<string, unknown>) || null), error),
    currentWeek: async () => registrationSettings((await getDocFromServer(stateDoc('config'))).data() as WeekConfig | undefined ?? null)?.week,
    saveReg: (record: {
      id: string;
      name: string;
      week: string;
      owner: string;
      slots: Record<string, boolean>;
      employeeCode?: string;
    }) =>
      runTransaction(db, async tx => {
        const ref = regDoc(record.id);
        const existing = await tx.get(ref);
        const clean: Record<string, unknown> = {
          id: record.id,
          name: record.name,
          week: record.week,
          owner: record.owner,
          slots: record.slots,
          ts: existing.exists() ? existing.get('ts') : serverTimestamp(),
          updatedAt: serverTimestamp(),
        };
        if (record.employeeCode) clean.employeeCode = record.employeeCode;
        tx.set(ref, clean);
      }),
    deleteReg: (id: string) => deleteDoc(regDoc(id)),
    updateWeek: (data: Parameters<typeof runChangeCycle>[1]) => runChangeCycle(db, data),
    setSchedule: (
      schedDoc: { week: string; cells: Record<string, string[]>; at: number; by?: string },
      assignments: Record<string, ScheduleAssignment[]>,
    ) =>
      runTransaction(db, async tx => {
        tx.set(stateDoc('schedule'), schedDoc);
        tx.set(doc(db, 'meda_publications', schedDoc.week), { week: schedDoc.week, at: schedDoc.at, assignments });
      }),
    clearSchedule: (week: string) =>
      runTransaction(db, async tx => {
        const ref = stateDoc('schedule');
        if ((await tx.get(ref)).data()?.week === week) {
          tx.delete(ref);
          tx.delete(doc(db, 'meda_publications', week));
        }
      }),
    watchStaff: (next: (list: StaffMember[]) => void, error?: (err: Error) => void) =>
      listen<{ docs: DocumentSnapshot[] }>(collection(db, 'meda_staff'), snap =>
        next(snap.docs.map(row => ({ ...(row.data() as Omit<StaffMember, 'code'>), code: row.id }))), error),
    watchStaffPublic: (next: (list: PublicStaffMember[]) => void, error?: (err: Error) => void) =>
      listen<DocumentSnapshot>(
        stateDoc('staffPublic'),
        snap => {
          const list = snap.data()?.staff;
          next(Array.isArray(list) ? (list as PublicStaffMember[]) : []);
        },
        error,
        { allowCache: true },
      ),
    saveStaffPublic: (staff: PublicStaffMember[]) =>
      setDoc(stateDoc('staffPublic'), { staff: staff.slice(0, 200), updatedAt: Date.now() }),
    saveStaff: (code: string, name: string, active: boolean, adding: boolean) =>
      runTransaction(db, async tx => {
        const ref = doc(db, 'meda_staff', code);
        const record = (await tx.get(ref)).data();
        if (adding && record) throw new Error('Mã nhân viên này đã có trong danh sách.');
        if (!adding && !record) throw new Error('Không tìm thấy mã nhân viên.');
        const activeSince = !record || (active && !record.active) ? serverTimestamp() : record.activeSince;
        tx.set(ref, { name, active, activeSince });
      }),
    watchChecklistConnection: (next: (data: Record<string, unknown> | null) => void, error?: (err: Error) => void) =>
      listen<DocumentSnapshot>(doc(db, 'meda_operations', 'checklist'), snap => next((snap.data() as Record<string, unknown>) || null), error),
    watchChecklistTemplates: (next: (templates: ChecklistTemplate[] | null) => void, error?: (err: Error) => void) =>
      listen<DocumentSnapshot>(stateDoc('checklistTemplates'), s => next((s.data()?.templates as ChecklistTemplate[]) || null), error, { allowCache: true }),
    saveChecklistTemplates: (templates: ChecklistTemplate[]) =>
      setDoc(stateDoc('checklistTemplates'), { templates, updatedAt: Date.now() }),
    async submitWebChecklist(payload: Record<string, unknown>) {
      const ref = doc(collection(db, 'meda_checklist_submissions'));
      await setDoc(ref, payload);
      return ref.id;
    },
    watchMyChecklists: (uid: string, next: (list: ChecklistSubmission[]) => void, error?: (err: Error) => void) =>
      listen<{ docs: DocumentSnapshot[] }>(
        query(collection(db, 'meda_checklist_submissions'), where('owner', '==', uid), limit(60)),
        snap =>
          next(
            snap.docs
              .map(d => ({ ...(d.data() as ChecklistSubmission), id: d.id }))
              .sort((a, b) => (b.submittedAt || 0) - (a.submittedAt || 0))
              .slice(0, 30),
          ),
        error,
      ),
    async uploadChecklistPhoto(uid: string, blob: Blob, ext = 'webp'): Promise<string | null> {
      if (isLocalEmulatorMode() || !uid) return null;
      const cleanExt = ext.replace(/[^a-z0-9]/gi, '').toLowerCase() || 'webp';
      const randomPart = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID().slice(0, 8)
        : Math.random().toString(36).slice(2, 10);
      const fileName = `${Date.now()}-${randomPart}.${cleanExt}`;
      const contentType = blob.type && blob.type.startsWith('image/')
        ? blob.type
        : `image/${cleanExt === 'jpg' ? 'jpeg' : cleanExt}`;
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const storage = getStorage(app);
        const storageRef = ref(storage, `checklists/${uid}/${fileName}`);
        const uploadPromise = uploadBytes(storageRef, blob, { contentType })
          .then(snap => getDownloadURL(snap.ref))
          .catch(() => null);
        const timeoutPromise = new Promise<null>(resolve => {
          timer = setTimeout(() => resolve(null), 8000);
        });
        return await Promise.race([uploadPromise, timeoutPromise]);
      } catch {
        return null;
      } finally {
        if (timer !== undefined) clearTimeout(timer);
      }
    },
    watchRecentChecklists: (next: (list: ChecklistSubmission[]) => void, error?: (err: Error) => void) =>
      listen<{ docs: DocumentSnapshot[] }>(
        query(collection(db, 'meda_checklist_submissions'), orderBy('submittedAt', 'desc'), limit(120)),
        snap => next(snap.docs.map(d => ({ ...(d.data() as ChecklistSubmission), id: d.id }))),
        error,
      ),
    async checklistResponses({ firstDay, nextMonth }: { firstDay: string; nextMonth: string }, cursor?: DocumentSnapshot | null) {
      const filters = [
        where('submittedAt', '>=', vietnamMidnight(firstDay)),
        where('submittedAt', '<', vietnamMidnight(nextMonth)),
        orderBy('submittedAt', 'desc'),
        limit(20),
      ];
      if (cursor) filters.push(startAfter(cursor) as unknown as ReturnType<typeof where>);
      const snapshot = await getDocs(query(collection(db, 'meda_checklist_submissions'), ...filters));
      return {
        responses: snapshot.docs.map(row => ({ ...(row.data() as ChecklistSubmission), id: row.id })),
        next: snapshot.size === 20 ? snapshot.docs[19] : null,
      };
    },
    async performance({ firstWeek, firstDay, nextMonth }: { firstWeek: string; firstDay: string; nextMonth: string }) {
      const [checklists, registrations, submissionsSnap, leaderSnap] = await Promise.all([
        getDocs(byWeeks('meda_checklist_weeks', firstWeek, nextMonth)),
        getDocs(byWeeks('meda_registration_weeks', firstDay, nextMonth)),
        getDocs(query(
          collection(db, 'meda_checklist_submissions'),
          where('submittedAt', '>=', vietnamMidnight(firstDay)),
          where('submittedAt', '<', vietnamMidnight(nextMonth)),
          orderBy('submittedAt', 'desc'),
          limit(400),
        )).catch(() => ({ docs: [] as DocumentSnapshot[] })),
        getDocs(query(
          collection(db, 'meda_leader_evaluations'),
          where('date', '>=', firstDay),
          where('date', '<', nextMonth),
          limit(400),
        )).catch(() => ({ docs: [] as DocumentSnapshot[] })),
      ]);
      return {
        checklists: checklists.docs.map(s => s.data() as { items?: Record<string, Record<string, unknown>> }),
        registrations: registrations.docs.map(s => s.data() as { employees?: Array<{ code: string; name: string; registered: boolean }> }),
        submissions: submissionsSnap.docs.map(s => ({ ...(s.data() as ChecklistSubmission), id: s.id })),
        leaderEvaluations: leaderSnap.docs.map(s => ({ ...(s.data() as LeaderEvaluationInput), id: s.id })),
      };
    },
    watchArchives: (next: (list: Array<Record<string, unknown> & { id: string }>) => void, error?: (err: Error) => void) =>
      listen<{ docs: DocumentSnapshot[] }>(collection(db, 'meda_archive'), s => next(s.docs.map(d => ({ ...d.data(), id: d.id }))), error),
    async archiveRegistrations(archive: { config: { week: string }; registrationsSource?: string; registrations?: RawRegistration[] }) {
      const w = archive.config.week;
      if (archive.registrationsSource === 'meda_regs') {
        const snap = await getDocs(byWeek(w));
        return snap.docs.map(d => cleanRegistration({ ...d.data(), id: d.id }));
      }
      return (archive.registrations || []).map(r => cleanRegistration(r)).filter(r => !r.week || r.week === w);
    },
    watchSheetsConfig: (next: (data: SheetsConfig | null) => void, error?: (err: Error) => void) =>
      listen<DocumentSnapshot>(doc(db, 'meda_operations', 'sheets'), s => next((s.data() as SheetsConfig) || null), error),
    saveSheetsConfig: (config: SheetsConfig) =>
      setDoc(doc(db, 'meda_operations', 'sheets'), { ...config, updatedAt: Date.now() }),
    watchLeaderEvaluations: (next: (items: LeaderEvaluationEntry[]) => void, error?: (err: Error) => void) =>
      listen<{ docs: DocumentSnapshot[] }>(
        query(collection(db, 'meda_leader_evaluations'), limit(300)),
        snap =>
          next(
            snap.docs
              .map(d => ({ ...(d.data() as Omit<LeaderEvaluationEntry, 'id'>), id: d.id }))
              .sort((a, b) => {
                const byDate = String(b.date || '').localeCompare(String(a.date || ''));
                if (byDate !== 0) return byDate;
                return (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0);
              }),
          ),
        error,
      ),
    async saveLeaderEvaluation(entry: Omit<LeaderEvaluationEntry, 'id'>, existingId?: string) {
      const now = Date.now();
      const targetRef = existingId
        ? doc(db, 'meda_leader_evaluations', existingId)
        : doc(collection(db, 'meda_leader_evaluations'));
      await setDoc(targetRef, {
        ...entry,
        createdAt: typeof entry.createdAt === 'number' && Number.isFinite(entry.createdAt) ? entry.createdAt : now,
        updatedAt: now,
      });
      return targetRef.id;
    },
    deleteLeaderEvaluation: (id: string) => deleteDoc(doc(db, 'meda_leader_evaluations', id)),
    watchZaloPublic: (next: (data: Partial<ZaloPublicConfig> | null) => void, error?: (err: Error) => void) =>
      listen<DocumentSnapshot>(stateDoc('zaloPublic'), s => next((s.data() as Partial<ZaloPublicConfig>) || null), error, { allowCache: true }),
    saveZaloPublic: (config: ZaloPublicConfig) =>
      setDoc(stateDoc('zaloPublic'), {
        enabled: config.enabled !== false,
        botName: config.botName || 'Mê Đá Bot',
        siteUrl: config.siteUrl || '',
        relayUrl: config.relayUrl || '',
        events: config.events || {},
        updatedAt: Date.now(),
      }),
    async getZaloVault(docId: string) {
      const snap = await getDocFromServer(vaultDoc(docId));
      return { exists: snap.exists(), data: snap.exists() ? snap.data() : null };
    },
    async getZaloVaultMeta() {
      const snap = await getDocFromServer(metaDoc());
      return { exists: snap.exists(), data: snap.exists() ? snap.data() : null };
    },
    initZaloVault: (docId: string, config: ZaloOperationsConfig) =>
      runTransaction(db, async tx => {
        const meta = await tx.get(metaDoc());
        if (meta.exists()) throw new Error('Khu vực Zalo đã được khởi tạo bằng mã bảo mật khác.');
        const now = Date.now();
        tx.set(vaultDoc(docId), vaultPayload(config, now));
        tx.set(metaDoc(), { initialized: true, updatedAt: now });
      }),
    saveZaloVault: (docId: string, config: ZaloOperationsConfig) => setDoc(vaultDoc(docId), vaultPayload(config)),
    rotateZaloVault: (oldDocId: string, newDocId: string, config: ZaloOperationsConfig) =>
      runTransaction(db, async tx => {
        const oldRef = vaultDoc(oldDocId);
        const oldSnap = await tx.get(oldRef);
        if (!oldSnap.exists()) throw new Error('Không tìm thấy dữ liệu Vault với mã bảo mật cũ.');
        const now = Date.now();
        tx.set(vaultDoc(newDocId), vaultPayload(config, now));
        tx.delete(oldRef);
        tx.set(metaDoc(), { initialized: true, updatedAt: now });
      }),
    watchZaloQueue: (next: (items: ZaloQueueEntry[]) => void, error?: (err: Error) => void) =>
      listen<{ docs: DocumentSnapshot[] }>(
        query(collection(db, 'meda_zalo_queue'), limit(50)),
        snap => next(
          snap.docs
            .map(d => ({ ...(d.data() as Omit<ZaloQueueEntry, 'id'>), id: d.id }))
            .sort((a, b) => (b.createdAt || b.sentAt || b.nextAttemptAt || 0) - (a.createdAt || a.sentAt || a.nextAttemptAt || 0)),
        ),
        error,
      ),
    async enqueueZaloMessage(entry: Omit<ZaloQueueEntry, 'id'>, dedupId?: string) {
      const ref = dedupId ? doc(db, 'meda_zalo_queue', dedupId) : doc(collection(db, 'meda_zalo_queue'));
      await setDoc(ref, entry);
      return ref.id;
    },
    updateZaloQueueItem: (id: string, patch: Record<string, unknown>) => updateDoc(doc(db, 'meda_zalo_queue', id), patch),
    deleteZaloQueueItem: (id: string) => deleteDoc(doc(db, 'meda_zalo_queue', id)),
  };
}

type RawRegistration = Parameters<typeof cleanRegistration>[0];
export type FirebaseApi = ReturnType<typeof createFirebaseClient>;
