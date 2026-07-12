const admin = require('firebase-admin');
const logger = require('../utils/logger');
let db, storage, auth;
const initFirebase = () => {
  if (admin.apps.length > 0) return;
  try {
    admin.initializeApp({
      credential: admin.credential.cert({
        type: 'service_account',
        project_id: process.env.FIREBASE_PROJECT_ID,
        client_email: process.env.FIREBASE_CLIENT_EMAIL,
        private_key: process.env.FIREBASE_PRIVATE_KEY?.replace(/\\n/g, '\n'),
      }),
      storageBucket: process.env.FIREBASE_STORAGE_BUCKET,
      databaseURL: process.env.FIREBASE_DATABASE_URL,
    });
    db = admin.firestore();
    db.settings({ ignoreUndefinedProperties: true });
    storage = admin.storage();
    auth = admin.auth();
    logger.info('✅ Firebase Admin SDK initialized');
  } catch (err) {
    logger.error('❌ Firebase initialization failed:', err.message);
    process.exit(1);
  }
};
const getDb = () => { if (!db) initFirebase(); return db; };
const getStorage = () => { if (!storage) initFirebase(); return storage; };
const getAuth = () => { if (!auth) initFirebase(); return auth; };
const COLLECTIONS = {
  USERS: 'users', CAMPAIGNS: 'campaigns', DONATIONS: 'donations', WITHDRAWALS: 'withdrawals',
  TRANSACTIONS: 'transactions', NOTIFICATIONS: 'notifications', AUDIT_LOGS: 'audit_logs',
  KYC: 'kyc_documents', CAMPAIGN_UPDATES: 'campaign_updates', CAMPAIGN_COMMENTS: 'campaign_comments',
  SETTINGS: 'settings', REPORTS: 'reports', PAYMENT_REFS: 'payment_references',
};
const FieldValue = admin.firestore.FieldValue;
const Timestamp = admin.firestore.Timestamp;
module.exports = { initFirebase, getDb, getStorage, getAuth, COLLECTIONS, FieldValue, Timestamp, admin };
