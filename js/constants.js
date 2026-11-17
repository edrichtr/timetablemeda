/* ========================================
 * Mê Đá Schedule - Constants & Configuration
 * ======================================== */

/** Shift definitions: [code, label, timeRange] */
export const SHIFTS = [
  ['C',  'Chiều',     '14:00–16:00'],
  ['T1', 'Ca 1 tối',  '18:00–20:00'],
  ['T2', 'Ca 2 tối',  '20:00–22:00'],
];

/** Day names (Monday = index 0) */
export const DAY_NAMES = ['Thứ 2', 'Thứ 3', 'Thứ 4', 'Thứ 5', 'Thứ 6', 'Thứ 7', 'Chủ nhật'];

/** Firebase configuration */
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

/** Vietnam timezone for weekly reset */
export const TIMEZONE = 'Asia/Ho_Chi_Minh';
