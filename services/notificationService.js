const { v4: uuidv4 } = require('uuid');
const { getDb, COLLECTIONS, Timestamp } = require('../config/firebase');
const { ROLES } = require('../config/constants');
const notifyUser = async ({ userId, type, message, data = {} }) => {
  if (!userId) return;
  const db = getDb();
  const id = uuidv4();
  await db.collection(COLLECTIONS.NOTIFICATIONS).doc(id).set({ id, userId, type, message, data, isRead: false, createdAt: Timestamp.now() });
};
const notifyAdmins = async ({ type, message, data = {} }) => {
  const db = getDb();
  const snap = await db.collection(COLLECTIONS.USERS).where('role', 'in', [ROLES.ADMIN, ROLES.SUPER_ADMIN]).get();
  await Promise.allSettled(snap.docs.map((d) => notifyUser({ userId: d.id, type, message, data })));
};
const notifyDonors = async ({ campaignId, type, message, data = {} }) => {
  const db = getDb();
  const snap = await db.collection(COLLECTIONS.DONATIONS).where('campaignId', '==', campaignId).where('status', '==', 'success').get();
  const donorIds = [...new Set(snap.docs.map((d) => d.data().donorId).filter(Boolean))];
  await Promise.allSettled(donorIds.map((uid) => notifyUser({ userId: uid, type, message, data })));
};
module.exports = { notifyUser, notifyAdmins, notifyDonors };
