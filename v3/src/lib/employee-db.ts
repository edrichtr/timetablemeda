import Dexie, { type EntityTable } from 'dexie';
import type { ChecklistSubmission } from './workforce-report';

export interface OfflineHistoryItem extends ChecklistSubmission {
  localId?: number;
  profileKey: string;
  uid?: string;
  syncStatus: 'synced' | 'pending';
}

export interface OfflineOutboxItem {
  localId?: number;
  uid: string;
  profileKey: string;
  payload: Record<string, unknown>;
  templateTitle: string;
  notifyZalo: boolean;
  createdAt: number;
  status: 'pending' | 'failed';
  lastError?: string;
}

export interface ChecklistDraftItem {
  draftKey: string;
  templateId: string;
  date: string;
  shift: string;
  employeeName: string;
  employeeCode: string;
  values: Record<string, unknown>;
  generalNote: string;
  updatedAt: number;
}

type MedaOfflineDb = Dexie & {
  history: EntityTable<OfflineHistoryItem, 'localId'>;
  outbox: EntityTable<OfflineOutboxItem, 'localId'>;
  drafts: EntityTable<ChecklistDraftItem, 'draftKey'>;
};

let dbInstance: MedaOfflineDb | null = null;
let dbUnavailable = false;

function getEmployeeDb(): MedaOfflineDb | null {
  if (dbUnavailable || typeof window === 'undefined' || typeof indexedDB === 'undefined') {
    return null;
  }
  if (dbInstance) return dbInstance;
  try {
    const db = new Dexie('meda_v3_offline_db') as MedaOfflineDb;
    db.version(1).stores({
      history: '++localId, id, profileKey, uid, date, submittedAt, syncStatus',
      outbox: '++localId, createdAt, status, uid',
    });
    db.version(2).stores({
      history: '++localId, id, profileKey, uid, date, submittedAt, syncStatus',
      outbox: '++localId, createdAt, status, uid',
      drafts: 'draftKey, updatedAt',
    });
    dbInstance = db;
    return db;
  } catch {
    dbUnavailable = true;
    return null;
  }
}

export function getProfileKey(name: string, code?: string | null): string {
  const cleanCode = String(code || '').trim().toUpperCase();
  if (cleanCode) return `code:${cleanCode}`;
  const cleanName = String(name || '')
    .trim()
    .normalize('NFC')
    .replace(/\p{Diacritic}/gu, '')
    .replace(/[đĐ]/g, 'd')
    .replace(/\s+/g, ' ')
    .toLowerCase();
  return cleanName ? `name:${cleanName}` : 'anonymous';
}

export function makeDraftKey(templateId: string, date: string, shift: string): string {
  return `${templateId || 'dau_ca'}|${date || ''}|${shift || 'C'}`;
}

export async function loadChecklistDraft(draftKey: string): Promise<ChecklistDraftItem | null> {
  const db = getEmployeeDb();
  if (!db || !draftKey) return null;
  try {
    return (await db.drafts.get(draftKey)) || null;
  } catch {
    return null;
  }
}

export async function saveChecklistDraft(draft: ChecklistDraftItem): Promise<void> {
  const db = getEmployeeDb();
  if (!db || !draft.draftKey) return;
  try {
    await db.drafts.put(draft);
  } catch {
    // Ignore storage errors so UI stays responsive
  }
}

export async function deleteChecklistDraft(draftKey: string): Promise<void> {
  const db = getEmployeeDb();
  if (!db || !draftKey) return;
  try {
    await db.drafts.delete(draftKey);
  } catch {
    // Ignore storage errors so UI stays responsive
  }
}

export async function saveLocalHistory(item: Omit<OfflineHistoryItem, 'localId'>): Promise<number | null> {
  const db = getEmployeeDb();
  if (!db) return null;
  try {
    if (item.id) {
      const existing = await db.history.where('id').equals(item.id).first();
      if (existing?.localId !== undefined) {
        await db.history.put({ ...existing, ...item, localId: existing.localId });
        return existing.localId;
      }
    }
    const id = await db.history.add(item as OfflineHistoryItem);
    return typeof id === 'number' ? id : null;
  } catch {
    return null;
  }
}

export async function listLocalHistory(profileKey?: string, maxItems = 50): Promise<OfflineHistoryItem[]> {
  const db = getEmployeeDb();
  if (!db) return [];
  try {
    const rows = profileKey
      ? await db.history.where('profileKey').equals(profileKey).toArray()
      : await db.history.toArray();
    return rows
      .sort((a, b) => (b.submittedAt || 0) - (a.submittedAt || 0))
      .slice(0, maxItems);
  } catch {
    return [];
  }
}

export async function enqueueOfflineChecklist(
  item: Omit<OfflineOutboxItem, 'localId' | 'createdAt' | 'status'> & {
    createdAt?: number;
    status?: 'pending' | 'failed';
  },
): Promise<number | null> {
  const db = getEmployeeDb();
  if (!db) return null;
  try {
    const record: OfflineOutboxItem = {
      ...item,
      createdAt: item.createdAt ?? Date.now(),
      status: item.status ?? 'pending',
    };
    const id = await db.outbox.add(record);
    return typeof id === 'number' ? id : null;
  } catch {
    return null;
  }
}

export async function listPendingOutbox(uid?: string): Promise<OfflineOutboxItem[]> {
  const db = getEmployeeDb();
  if (!db) return [];
  try {
    const rows = uid
      ? await db.outbox.where('uid').equals(uid).toArray()
      : await db.outbox.toArray();
    return rows.sort((a, b) => a.createdAt - b.createdAt);
  } catch {
    return [];
  }
}

export async function deleteOutboxItem(localId: number): Promise<void> {
  const db = getEmployeeDb();
  if (!db) return;
  try {
    await db.outbox.delete(localId);
  } catch {
    // Ignore storage errors so UI stays responsive
  }
}

export async function markOutboxError(localId: number, lastError: string): Promise<void> {
  const db = getEmployeeDb();
  if (!db) return;
  try {
    await db.outbox.update(localId, {
      status: 'failed',
      lastError: String(lastError || 'Lỗi đồng bộ').slice(0, 300),
    });
  } catch {
    // Ignore storage errors so UI stays responsive
  }
}
