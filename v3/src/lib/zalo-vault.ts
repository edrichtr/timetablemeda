import { DEFAULT_ZALO_OPERATIONS, ZaloOperationsConfig, normalizeZaloOperations } from './zalo-flow';

// One-way SHA-256('meda-zalo-vault:verify:' + passcode) — never store plaintext passcode in source.
export const INITIAL_ZALO_VERIFY_HASH = '0f12236c5c00b78e62b5a97ad94bf0ec344b5cc36b303a54f5613a283b48bad8';

const DOC_DOMAIN = 'meda-zalo-vault:doc:';
const VERIFY_DOMAIN = 'meda-zalo-vault:verify:';

export async function sha256Hex(text: string): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error('Trình duyệt không hỗ trợ Web Crypto SHA-256 (cần HTTPS hoặc localhost).');
  }
  const encoded = new TextEncoder().encode(String(text));
  const buf = await subtle.digest('SHA-256', encoded);
  return Array.from(new Uint8Array(buf), b => b.toString(16).padStart(2, '0')).join('');
}

export const deriveVaultDocId = (passcode: string) => sha256Hex(DOC_DOMAIN + String(passcode));
export const deriveVerifyHash = (passcode: string) => sha256Hex(VERIFY_DOMAIN + String(passcode));

export function validateNewPasscode(passcode: unknown) {
  const clean = String(passcode == null ? '' : passcode).trim();
  if (!clean) return { valid: false, value: '', error: 'Vui lòng nhập Mã bảo mật mới.' };
  if (/\s/.test(clean)) return { valid: false, value: clean, error: 'Mã bảo mật không được chứa khoảng trắng.' };
  if (clean.length < 8 || clean.length > 64) {
    return { valid: false, value: clean, error: 'Mã bảo mật mới cần dài từ 8 đến 64 ký tự.' };
  }
  return { valid: true, value: clean, error: '' };
}

export interface VaultApi {
  getZaloVault: (docId: string) => Promise<{ exists: boolean; data: Record<string, unknown> | null }>;
  getZaloVaultMeta: () => Promise<{ exists: boolean; data: Record<string, unknown> | null }>;
  initZaloVault: (docId: string, config: ZaloOperationsConfig) => Promise<void>;
  rotateZaloVault: (oldDocId: string, newDocId: string, config: ZaloOperationsConfig) => Promise<void>;
}

export async function unlockZaloVault(api: VaultApi, rawPasscode: string, initialVerifyHash = INITIAL_ZALO_VERIFY_HASH) {
  const passcode = String(rawPasscode == null ? '' : rawPasscode).trim();
  if (!passcode) return { ok: false as const, error: 'Vui lòng nhập Mã bảo mật.' };

  const [docId, verifyHash] = await Promise.all([
    deriveVaultDocId(passcode),
    deriveVerifyHash(passcode),
  ]);
  const snap = await api.getZaloVault(docId);
  if (snap?.exists) {
    return { ok: true as const, docId, ops: normalizeZaloOperations(snap.data), initialized: false };
  }
  const meta = await api.getZaloVaultMeta();
  if (!meta?.exists && verifyHash === initialVerifyHash) {
    const defaults = normalizeZaloOperations(DEFAULT_ZALO_OPERATIONS);
    await api.initZaloVault(docId, defaults);
    return { ok: true as const, docId, ops: defaults, initialized: true };
  }
  return { ok: false as const, error: 'Mã bảo mật không đúng.' };
}

export async function changeZaloVaultPasscode(api: VaultApi, {
  currentPasscode,
  currentDocId,
  newPasscode,
  ops,
}: {
  currentPasscode?: string;
  currentDocId?: string | null;
  newPasscode?: string;
  ops?: unknown;
}) {
  const oldCode = String(currentPasscode == null ? '' : currentPasscode).trim();
  if (!oldCode) return { ok: false as const, error: 'Vui lòng nhập Mã bảo mật hiện tại.' };
  const oldDocId = await deriveVaultDocId(oldCode);
  if (!currentDocId || oldDocId !== currentDocId) {
    return { ok: false as const, error: 'Mã bảo mật hiện tại không đúng.' };
  }
  const check = validateNewPasscode(newPasscode);
  if (!check.valid) return { ok: false as const, error: check.error };
  const newDocId = await deriveVaultDocId(check.value);
  if (newDocId === oldDocId) {
    return { ok: false as const, error: 'Mã bảo mật mới phải khác mã hiện tại.' };
  }
  const payload = normalizeZaloOperations(ops);
  await api.rotateZaloVault(oldDocId, newDocId, payload);
  return { ok: true as const, docId: newDocId, ops: payload };
}
