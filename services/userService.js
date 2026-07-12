const { getDb, COLLECTIONS, Timestamp } = require('../config/firebase');
const { ROLES, KYC_STATUS, AUDIT_ACTIONS, NOTIFICATION_TYPES } = require('../config/constants');
const { sanitizeUser } = require('../utils/helpers');
const storageService = require('./storageService');
const notificationService = require('./notificationService');
const auditService = require('./auditService');

const getUser = async (userId, includePrivate = false) => {
  const db = getDb();
  const doc = await db.collection(COLLECTIONS.USERS).doc(userId).get();
  if (!doc.exists) throw Object.assign(new Error('User not found'), { code: 404 });
  return includePrivate ? doc.data() : sanitizeUser(doc.data());
};

const updateProfile = async ({ userId, updates }) => {
  const db = getDb();
  const allowed = ['firstName', 'lastName', 'phone', 'bio', 'isAnonymous', 'notificationPreferences'];
  const filtered = Object.fromEntries(Object.entries(updates).filter(([k]) => allowed.includes(k)));
  if (filtered.firstName || filtered.lastName) {
    const doc = await db.collection(COLLECTIONS.USERS).doc(userId).get();
    const user = doc.data();
    filtered.fullName = `${filtered.firstName || user.firstName} ${filtered.lastName || user.lastName}`;
  }
  filtered.updatedAt = Timestamp.now();
  await db.collection(COLLECTIONS.USERS).doc(userId).update(filtered);
  await auditService.log({ action: AUDIT_ACTIONS.USER_UPDATED, userId, details: { fields: Object.keys(filtered) } });
  return getUser(userId);
};

const uploadProfileImage = async ({ userId, file }) => {
  const db = getDb();
  const imageUrl = await storageService.uploadImage(file, `users/${userId}/avatar`);
  await db.collection(COLLECTIONS.USERS).doc(userId).update({ profileImage: imageUrl, updatedAt: Timestamp.now() });
  return imageUrl;
};

const submitKyc = async ({ userId, idType, idNumber, idFrontFile, idBackFile, selfieFile }) => {
  const db = getDb();
  const user = await getUser(userId, true);
  if ([KYC_STATUS.APPROVED, KYC_STATUS.PENDING].includes(user.kycStatus)) throw Object.assign(new Error('KYC already submitted or approved'), { code: 400 });
  const [idFrontUrl, idBackUrl, selfieUrl] = await Promise.all([
    storageService.uploadImage(idFrontFile, `kyc/${userId}/id_front`),
    idBackFile ? storageService.uploadImage(idBackFile, `kyc/${userId}/id_back`) : Promise.resolve(null),
    storageService.uploadImage(selfieFile, `kyc/${userId}/selfie`),
  ]);
  const kycId = `kyc_${userId}`;
  const kycData = { id: kycId, userId, userEmail: user.email, userName: user.fullName, idType, idNumber, idFrontUrl, idBackUrl, selfieUrl, status: KYC_STATUS.PENDING, submittedAt: Timestamp.now(), reviewedAt: null, reviewedBy: null, rejectionReason: null, createdAt: Timestamp.now(), updatedAt: Timestamp.now() };
  await db.collection(COLLECTIONS.KYC).doc(kycId).set(kycData);
  await db.collection(COLLECTIONS.USERS).doc(userId).update({ kycStatus: KYC_STATUS.PENDING, updatedAt: Timestamp.now() });
  await notificationService.notifyAdmins({ type: 'kyc_submitted', message: `KYC submitted by ${user.fullName}`, data: { userId, kycId } });
  await auditService.log({ action: AUDIT_ACTIONS.KYC_SUBMITTED, userId, details: { kycId, idType } });
  return kycData;
};

const reviewKyc = async ({ userId, adminId, action, rejectionReason }) => {
  const db = getDb();
  const kycId = `kyc_${userId}`;
  const kycDoc = await db.collection(COLLECTIONS.KYC).doc(kycId).get();
  if (!kycDoc.exists) throw Object.assign(new Error('KYC record not found'), { code: 404 });
  const now = Timestamp.now();
  const newStatus = action === 'approve' ? KYC_STATUS.APPROVED : (rejectionReason ? KYC_STATUS.RESUBMIT : KYC_STATUS.REJECTED);
  await kycDoc.ref.update({ status: newStatus, reviewedAt: now, reviewedBy: adminId, rejectionReason: rejectionReason || null, updatedAt: now });
  await db.collection(COLLECTIONS.USERS).doc(userId).update({ kycStatus: newStatus, updatedAt: now });
  const notifType = action === 'approve' ? NOTIFICATION_TYPES.KYC_APPROVED : NOTIFICATION_TYPES.KYC_REJECTED;
  await notificationService.notifyUser({ userId, type: notifType, message: action === 'approve' ? 'Your identity has been verified. You can now request withdrawals.' : `KYC verification failed. Reason: ${rejectionReason}`, data: { kycId } });
  await auditService.log({ action: AUDIT_ACTIONS.KYC_REVIEWED, userId: adminId, details: { kycId, action } });
  return kycDoc.data();
};

const listUsers = async ({ role, isActive, search, page = 1, limit = 20 }) => {
  const db = getDb();
  let query = db.collection(COLLECTIONS.USERS).orderBy('createdAt', 'desc');
  if (role) query = query.where('role', '==', role);
  if (isActive !== undefined && isActive !== '') query = query.where('isActive', '==', isActive === 'true' || isActive === true);
  const snap = await query.get();
  let users = snap.docs.map((d) => sanitizeUser(d.data()));
  if (search) { const s = search.toLowerCase(); users = users.filter((u) => u.fullName?.toLowerCase().includes(s) || u.email?.toLowerCase().includes(s)); }
  const total = users.length;
  const offset = (page - 1) * limit;
  return { users: users.slice(offset, offset + parseInt(limit)), total };
};

const setUserStatus = async ({ targetUserId, adminId, isSuspended, reason }) => {
  const db = getDb();
  await db.collection(COLLECTIONS.USERS).doc(targetUserId).update({ isSuspended, isActive: !isSuspended, suspensionReason: reason || null, updatedAt: Timestamp.now() });
  await auditService.log({ action: isSuspended ? AUDIT_ACTIONS.USER_SUSPENDED : AUDIT_ACTIONS.USER_UPDATED, userId: adminId, details: { targetUserId, isSuspended, reason } });
  return getUser(targetUserId);
};

const updateUserRole = async ({ targetUserId, adminId, role }) => {
  const db = getDb();
  if (!Object.values(ROLES).includes(role)) throw Object.assign(new Error('Invalid role'), { code: 400 });
  await db.collection(COLLECTIONS.USERS).doc(targetUserId).update({ role, updatedAt: Timestamp.now() });
  await auditService.log({ action: AUDIT_ACTIONS.USER_UPDATED, userId: adminId, details: { targetUserId, role } });
  return getUser(targetUserId);
};

const getUserDonations = async (userId, page = 1, limit = 20) => {
  const db = getDb();
  const snap = await db.collection(COLLECTIONS.DONATIONS).where('donorId', '==', userId).orderBy('createdAt', 'desc').get();
  const all = snap.docs.map((d) => d.data());
  const offset = (page - 1) * limit;
  return { donations: all.slice(offset, offset + parseInt(limit)), total: all.length };
};

const getUserCampaigns = async (userId, page = 1, limit = 20) => {
  const db = getDb();
  const snap = await db.collection(COLLECTIONS.CAMPAIGNS).where('ownerId', '==', userId).orderBy('createdAt', 'desc').get();
  const all = snap.docs.map((d) => d.data());
  const offset = (page - 1) * limit;
  return { campaigns: all.slice(offset, offset + parseInt(limit)), total: all.length };
};

const getUserNotifications = async (userId, page = 1, limit = 20) => {
  const db = getDb();
  const snap = await db.collection(COLLECTIONS.NOTIFICATIONS).where('userId', '==', userId).orderBy('createdAt', 'desc').limit(parseInt(limit)).get();
  return snap.docs.map((d) => d.data());
};

const markNotificationRead = async (notificationId, userId) => {
  const db = getDb();
  const doc = await db.collection(COLLECTIONS.NOTIFICATIONS).doc(notificationId).get();
  if (!doc.exists || doc.data().userId !== userId) throw Object.assign(new Error('Not found'), { code: 404 });
  await doc.ref.update({ isRead: true, readAt: Timestamp.now() });
  return true;
};

module.exports = { getUser, updateProfile, uploadProfileImage, submitKyc, reviewKyc, listUsers, setUserStatus, updateUserRole, getUserDonations, getUserCampaigns, getUserNotifications, markNotificationRead };
