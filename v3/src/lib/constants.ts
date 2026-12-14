export const SHIFTS = [
  ['C', 'Chiều', '14:00–16:00'],
  ['T1', 'Ca 1 tối', '18:00–20:00'],
  ['T2', 'Ca 2 tối', '20:00–22:00'],
] as const;

export type ShiftCode = (typeof SHIFTS)[number][0];

export const DAY_NAMES = ['Thứ 2', 'Thứ 3', 'Thứ 4', 'Thứ 5', 'Thứ 6'] as const;

export const EMPLOYEE_CODE = /^[A-Z0-9][A-Z0-9_-]{0,23}$/;

export const ADMIN_LOGIN_EMAIL = 'admin@meda.test';

export const FIREBASE_CONFIG = {
  apiKey: 'AIzaSyAa70QjZEBbuZ9NfNr723DtlAfSVCxcLIg',
  authDomain: 'lichlammeda.firebaseapp.com',
  projectId: 'lichlammeda',
  storageBucket: 'lichlammeda.firebasestorage.app',
  messagingSenderId: '768485590081',
  appId: '1:768485590081:web:125b33884b703812a8b2c0',
  measurementId: 'G-KMPZ9HRH4V',
};

export const TIMEZONE = 'Asia/Ho_Chi_Minh';

export const DEFAULT_GAS_RELAY_URL = '';

export const BASE_PATH = process.env.NEXT_PUBLIC_BASE_PATH || '';

export function assetPath(path: string): string {
  const clean = path.startsWith('/') ? path : '/' + path;
  return BASE_PATH ? `${BASE_PATH}${clean}` : clean;
}
