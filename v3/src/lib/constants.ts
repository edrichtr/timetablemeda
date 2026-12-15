export {
  SHIFTS,
  DAY_NAMES,
  EMPLOYEE_CODE,
  TIMEZONE,
  type ShiftCode,
} from '../../../packages/core/index.mjs';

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

export const DEFAULT_GAS_RELAY_URL = '';

export const BASE_PATH = process.env.NEXT_PUBLIC_BASE_PATH || '';

export function assetPath(path: string): string {
  const clean = path.startsWith('/') ? path : '/' + path;
  return BASE_PATH ? `${BASE_PATH}${clean}` : clean;
}
