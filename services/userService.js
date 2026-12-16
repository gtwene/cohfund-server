const fs = require('fs');
const { prisma, httpError } = require('../config/db');
const { ROLES, KYC_STATUS, AUDIT_ACTIONS, NOTIFICATION_TYPES } = require('../config/constants');
const { sanitizeUser } = require('../utils/helpers');
const { encrypt, decrypt } = require('../utils/encryption');
const storageService = require('./storageService');
const notificationService = require('./notificationService');
const auditService = require('./auditService');

const pageArgs = (page, limit) => {
  const take = Math.min(parseInt(limit) || 20, 100);
  return { take, skip: (Math.max(1, parseInt(page) || 1) - 1) * take };
};

const getUser = async (userId, includePrivate = false) => {
  const user = await prisma.user.findUnique({ where: { id: String(userId) } });
  if (!user) throw httpError(404, 'User not found');
  return includePrivate ? user : sanitizeUser(user);
};

const updateProfile = async ({ userId, updates }) => {
  const allowed = ['firstName', 'lastName', 'phone', 'bio', 'isAnonymous', 'notificationPreferences'];
  const filtered = Object.fromEntries(Object.entries(updates).filter(([k]) => allowed.includes(k)));
  for (const k of ['firstName', 'lastName', 'phone', 'bio']) if (typeof filtered[k] === 'string') filtered[k] = filtered[k].trim().slice(0, k === 'bio' ? 1000 : 100);
  if (filtered.isAnonymous !== undefined) filtered.isAnonymous = filtered.isAnonymous === true || filtered.isAnonymous === 'true';
  if (filtered.notificationPreferences !== undefined) {
    const p = filtered.notificationPreferences || {};
    filtered.notificationPreferences = { email: p.email !== false, push: p.push !== false, sms: p.sms === true };
  }
  if (filtered.firstName || filtered.lastName) {
    const user = await getUser(userId, true);
    filtered.fullName = `${filtered.firstName || user.firstName} ${filtered.lastName || user.lastName}`;
  }
  await prisma.user.update({ where: { id: userId }, data: filtered });
  await auditService.log({ action: AUDIT_ACTIONS.USER_UPDATED, userId, details: { fields: Object.keys(filtered) } });
  return getUser(userId);
};

const uploadProfileImage = async ({ userId, file }) => {
  const user = await getUser(userId, true);
  const imageUrl = await storageService.uploadImage(file, `users/${userId}/avatar`);
  await prisma.user.update({ where: { id: userId }, data: { profileImage: imageUrl } });
  if (user.profileImage) storageService.deleteFile(user.profileImage);
  return imageUrl;
};

const submitKyc = async ({ userId, idType, idNumber, idFrontFile, idBackFile, selfieFile }) => {
  const user = await getUser(userId, true);
  if ([KYC_STATUS.APPROVED, KYC_STATUS.PENDING].includes(user.kycStatus)) throw httpError(400, 'KYC already submitted or approved');
  if (!idFrontFile || !selfieFile) throw httpError(400, 'ID front image and selfie are required');
  if (!idType || !idNumber) throw httpError(400, 'ID type and number are required');
  // Identity documents go to PRIVATE storage (never publicly reachable)
  const [idFrontUrl, idBackUrl, selfieUrl] = await Promise.all([
    storageService.uploadPrivate(idFrontFile, `kyc/${userId}/id_front`),
    idBackFile ? storageService.uploadPrivate(idBackFile, `kyc/${userId}/id_back`) : Promise.resolve(null),
    storageService.uploadPrivate(selfieFile, `kyc/${userId}/selfie`),
  ]);
  const data = { userEmail: user.email, userName: user.fullName, idType: String(idType).slice(0, 50), idNumber: encrypt(String(idNumber).slice(0, 50)), idFrontUrl, idBackUrl, selfieUrl, status: KYC_STATUS.PENDING, submittedAt: new Date(), reviewedAt: null, reviewedBy: null, rejectionReason: null };
  const kycId = `kyc_${userId}`;
  const [kyc] = await prisma.$transaction([
    prisma.kycDocument.upsert({ where: { userId }, create: { id: kycId, userId, ...data }, update: data }),
    prisma.user.update({ where: { id: userId }, data: { kycStatus: KYC_STATUS.PENDING } }),
  ]);
  await notificationService.notifyAdmins({ type: 'kyc_submitted', message: `KYC submitted by ${user.fullName}`, data: { userId, kycId } });
  await auditService.log({ action: AUDIT_ACTIONS.KYC_SUBMITTED, userId, details: { kycId, idType } });
  const { idNumber: _n, idFrontUrl: _f, idBackUrl: _b, selfieUrl: _s, ...safe } = kyc;
  return safe;
};

const reviewKyc = async ({ userId, adminId, action, rejectionReason }) => {
  if (userId === adminId) throw httpError(403, 'You cannot review your own KYC');
  const kyc = await prisma.kycDocument.findUnique({ where: { userId } });
  if (!kyc) throw httpError(404, 'KYC record not found');
  const newStatus = action === 'approve' ? KYC_STATUS.APPROVED : (rejectionReason ? KYC_STATUS.RESUBMIT : KYC_STATUS.REJECTED);
  const now = new Date();
  await prisma.$transaction([
    prisma.kycDocument.update({ where: { userId }, data: { status: newStatus, reviewedAt: now, reviewedBy: adminId, rejectionReason: rejectionReason || null } }),
    prisma.user.update({ where: { id: userId }, data: { kycStatus: newStatus } }),
  ]);
  const notifType = action === 'approve' ? NOTIFICATION_TYPES.KYC_APPROVED : NOTIFICATION_TYPES.KYC_REJECTED;
  await notificationService.notifyUser({ userId, type: notifType, message: action === 'approve' ? 'Your identity has been verified. You can now request withdrawals.' : `KYC verification failed. Reason: ${rejectionReason}`, data: { kycId: kyc.id } });
  await auditService.log({ action: AUDIT_ACTIONS.KYC_REVIEWED, userId: adminId, details: { kycId: kyc.id, action } });
  return { id: kyc.id, userId, status: newStatus, reviewedAt: now, reviewedBy: adminId };
};

// Admin only: full KYC record with decrypted ID number (access is audit-logged)
const getKycDetails = async ({ userId, adminId }) => {
  const kyc = await prisma.kycDocument.findUnique({ where: { userId } });
  if (!kyc) throw httpError(404, 'KYC record not found');
  await auditService.log({ action: AUDIT_ACTIONS.ADMIN_ACTION, userId: adminId, details: { action: 'view_kyc', targetUserId: userId } });
  return { ...kyc, idNumber: decrypt(kyc.idNumber), idFrontUrl: undefined, idBackUrl: undefined, selfieUrl: undefined, documents: { idFront: true, idBack: Boolean(kyc.idBackUrl), selfie: true } };
};

const KYC_FILES = { idFront: 'idFrontUrl', idBack: 'idBackUrl', selfie: 'selfieUrl' };
const getKycFilePath = async ({ userId, which, adminId }) => {
  const field = KYC_FILES[which];
  if (!field) throw httpError(400, 'Unknown document');
  const kyc = await prisma.kycDocument.findUnique({ where: { userId } });
  if (!kyc || !kyc[field]) throw httpError(404, 'Document not found');
  const full = storageService.resolvePrivate(kyc[field]);
  if (!fs.existsSync(full)) throw httpError(404, 'Document not found');
  await auditService.log({ action: AUDIT_ACTIONS.ADMIN_ACTION, userId: adminId, details: { action: 'view_kyc_document', targetUserId: userId, which } });
  return full;
};

const listUsers = async ({ role, isActive, search, page = 1, limit = 20 }) => {
  const where = {};
  if (role) where.role = String(role);
  if (isActive !== undefined && isActive !== '') where.isActive = isActive === 'true' || isActive === true;
  if (search) { const s = String(search).slice(0, 100); where.OR = [{ fullName: { contains: s, mode: 'insensitive' } }, { email: { contains: s, mode: 'insensitive' } }]; }
  const [users, total] = await Promise.all([
    prisma.user.findMany({ where, orderBy: { createdAt: 'desc' }, ...pageArgs(page, limit) }),
    prisma.user.count({ where }),
  ]);
  return { users: users.map(sanitizeUser), total };
};

const setUserStatus = async ({ targetUserId, adminId, adminRole, isSuspended, reason }) => {
  if (targetUserId === adminId) throw httpError(400, 'You cannot suspend your own account');
  const target = await getUser(targetUserId, true);
  if (target.role === ROLES.SUPER_ADMIN && adminRole !== ROLES.SUPER_ADMIN) throw httpError(403, 'Only a super admin can change a super admin');
  const suspend = isSuspended === true || isSuspended === 'true';
  await prisma.user.update({ where: { id: targetUserId }, data: { isSuspended: suspend, isActive: !suspend, suspensionReason: suspend ? (reason || null) : null, tokenVersion: { increment: 1 } } });
  await auditService.log({ action: suspend ? AUDIT_ACTIONS.USER_SUSPENDED : AUDIT_ACTIONS.USER_UPDATED, userId: adminId, details: { targetUserId, isSuspended: suspend, reason } });
  return getUser(targetUserId);
};

const updateUserRole = async ({ targetUserId, adminId, role }) => {
  if (!Object.values(ROLES).includes(role)) throw httpError(400, 'Invalid role');
  if (targetUserId === adminId) throw httpError(400, 'You cannot change your own role');
  await getUser(targetUserId);
  await prisma.user.update({ where: { id: targetUserId }, data: { role, tokenVersion: { increment: 1 } } });
  await auditService.log({ action: AUDIT_ACTIONS.USER_UPDATED, userId: adminId, details: { targetUserId, role } });
  return getUser(targetUserId);
};

const getUserDonations = async (userId, page = 1, limit = 20) => {
  const where = { donorId: userId };
  const [donations, total] = await Promise.all([
    prisma.donation.findMany({ where, orderBy: { createdAt: 'desc' }, ...pageArgs(page, limit) }),
    prisma.donation.count({ where }),
  ]);
  return { donations, total };
};

const getUserCampaigns = async (userId, page = 1, limit = 20) => {
  const where = { ownerId: userId };
  const [campaigns, total] = await Promise.all([
    prisma.campaign.findMany({ where, orderBy: { createdAt: 'desc' }, ...pageArgs(page, limit) }),
    prisma.campaign.count({ where }),
  ]);
  return { campaigns, total };
};

const getUserNotifications = async (userId, page = 1, limit = 20) =>
  prisma.notification.findMany({ where: { userId }, orderBy: { createdAt: 'desc' }, ...pageArgs(page, limit) });

const markNotificationRead = async (notificationId, userId) => {
  const res = await prisma.notification.updateMany({ where: { id: String(notificationId), userId }, data: { isRead: true, readAt: new Date() } });
  if (res.count === 0) throw httpError(404, 'Not found');
  return true;
};

module.exports = { getUser, updateProfile, uploadProfileImage, submitKyc, reviewKyc, getKycDetails, getKycFilePath, listUsers, setUserStatus, updateUserRole, getUserDonations, getUserCampaigns, getUserNotifications, markNotificationRead };
