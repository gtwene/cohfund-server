const { v4: uuidv4 } = require('uuid');
const { getDb, COLLECTIONS, FieldValue, Timestamp } = require('../config/firebase');
const { CAMPAIGN_STATUS, ROLES, AUDIT_ACTIONS, NOTIFICATION_TYPES } = require('../config/constants');
const { slugify, generateRef } = require('../utils/helpers');
const storageService = require('./storageService');
const notificationService = require('./notificationService');
const auditService = require('./auditService');

const createCampaign = async ({ userId, userRole, data }) => {
  const db = getDb();
  const campaignId = uuidv4();
  const now = Timestamp.now();
  const baseSlug = slugify(data.title);
  const existing = await db.collection(COLLECTIONS.CAMPAIGNS).where('slug', '==', baseSlug).get();
  const slug = existing.empty ? baseSlug : `${baseSlug}-${campaignId.slice(0, 6)}`;
  const campaign = {
    id: campaignId, slug, title: data.title.trim(), shortDescription: data.shortDescription?.trim() || '',
    story: data.story.trim(), goalAmount: parseFloat(data.goalAmount), raisedAmount: 0, donorCount: 0,
    category: data.category, tags: data.tags || [], coverImage: null, images: [], videoUrl: data.videoUrl || null,
    ownerId: userId, ownerName: data.ownerName || '', ownerEmail: data.ownerEmail || '',
    beneficiary: data.beneficiary || null, location: data.location || null,
    deadline: data.deadline ? Timestamp.fromDate(new Date(data.deadline)) : null,
    status: [ROLES.SUPER_ADMIN, ROLES.ADMIN].includes(userRole) ? CAMPAIGN_STATUS.ACTIVE : CAMPAIGN_STATUS.PENDING_REVIEW,
    isUrgent: data.isUrgent || false, isFeatured: false, allowAnonymous: data.allowAnonymous !== false,
    minimumDonation: parseFloat(data.minimumDonation) || 1, progressPercent: 0, lastDonationAt: null,
    approvedAt: null, approvedBy: null, rejectedAt: null, rejectionReason: null,
    withdrawnAmount: 0, pendingWithdrawalAmount: 0, platformFeeCollected: 0,
    milestones: data.milestones || [], faqs: data.faqs || [], budget: data.budget || [], socialShareCount: 0, viewCount: 0,
    createdAt: now, updatedAt: now, expiresAt: data.deadline ? Timestamp.fromDate(new Date(data.deadline)) : null,
  };
  await db.collection(COLLECTIONS.CAMPAIGNS).doc(campaignId).set(campaign);
  await auditService.log({ action: AUDIT_ACTIONS.CAMPAIGN_CREATED, userId, details: { campaignId, title: data.title } });
  if (campaign.status === CAMPAIGN_STATUS.PENDING_REVIEW) {
    await notificationService.notifyAdmins({ type: 'campaign_pending', message: `New campaign pending review: "${data.title}"`, data: { campaignId } });
  }
  return campaign;
};

const getCampaign = async (idOrSlug, incrementView = true) => {
  const db = getDb();
  const byId = await db.collection(COLLECTIONS.CAMPAIGNS).doc(idOrSlug).get();
  let campaignDoc = byId.exists ? byId : null;
  if (!campaignDoc) {
    const bySlug = await db.collection(COLLECTIONS.CAMPAIGNS).where('slug', '==', idOrSlug).limit(1).get();
    if (bySlug.empty) throw Object.assign(new Error('Campaign not found'), { code: 404 });
    campaignDoc = bySlug.docs[0];
  }
  if (incrementView) campaignDoc.ref.update({ viewCount: FieldValue.increment(1) }).catch(() => {});
  return campaignDoc.data();
};

const listCampaigns = async ({ status, category, isUrgent, isFeatured, ownerId, search, page = 1, limit = 20, sortBy = 'createdAt', sortDir = 'desc' }) => {
  const db = getDb();
  let query = db.collection(COLLECTIONS.CAMPAIGNS);
  if (status) query = query.where('status', '==', status);
  if (category) query = query.where('category', '==', category);
  if (isUrgent !== undefined && isUrgent !== '') query = query.where('isUrgent', '==', isUrgent === 'true' || isUrgent === true);
  if (isFeatured !== undefined && isFeatured !== '') query = query.where('isFeatured', '==', isFeatured === 'true' || isFeatured === true);
  if (ownerId) query = query.where('ownerId', '==', ownerId);
  query = query.orderBy(sortBy, sortDir);
  const snap = await query.get();
  let campaigns = snap.docs.map((d) => d.data());
  if (search) { const s = search.toLowerCase(); campaigns = campaigns.filter((c) => c.title.toLowerCase().includes(s) || c.shortDescription?.toLowerCase().includes(s)); }
  const total = campaigns.length;
  const offset = (page - 1) * limit;
  return { campaigns: campaigns.slice(offset, offset + parseInt(limit)), total };
};

const updateCampaign = async ({ campaignId, userId, userRole, updates }) => {
  const db = getDb();
  const campaign = await getCampaign(campaignId, false);
  const isAdmin = [ROLES.ADMIN, ROLES.SUPER_ADMIN].includes(userRole);
  const isOwner = campaign.ownerId === userId;
  if (!isOwner && !isAdmin) throw Object.assign(new Error('Unauthorized'), { code: 403 });
  const ownerFields = ['title', 'shortDescription', 'story', 'videoUrl', 'milestones', 'faqs', 'tags', 'budget'];
  const adminFields = [...ownerFields, 'isUrgent', 'isFeatured', 'status', 'deadline', 'goalAmount'];
  const allowed = isAdmin ? adminFields : ownerFields;
  const filtered = Object.fromEntries(Object.entries(updates).filter(([k]) => allowed.includes(k)));

  // Allow owners to pause/reactivate their own campaigns
  if (isOwner && !isAdmin && updates.status) {
    const pauseAllowed = [CAMPAIGN_STATUS.PAUSED, CAMPAIGN_STATUS.ACTIVE];
    const pauseFrom = [CAMPAIGN_STATUS.ACTIVE, CAMPAIGN_STATUS.PAUSED];
    if (pauseAllowed.includes(updates.status) && pauseFrom.includes(campaign.status)) {
      filtered.status = updates.status;
    }
  }

  if (!Object.keys(filtered).length) throw Object.assign(new Error('No valid fields to update'), { code: 400 });
  if (filtered.title && filtered.title !== campaign.title) filtered.slug = slugify(filtered.title);
  if (filtered.goalAmount) filtered.goalAmount = parseFloat(filtered.goalAmount);
  filtered.updatedAt = Timestamp.now();
  await db.collection(COLLECTIONS.CAMPAIGNS).doc(campaignId).update(filtered);
  await auditService.log({ action: AUDIT_ACTIONS.CAMPAIGN_UPDATED, userId, details: { campaignId } });
  return { ...campaign, ...filtered };
};

const reviewCampaign = async ({ campaignId, adminId, action, rejectionReason }) => {
  const db = getDb();
  const campaign = await getCampaign(campaignId, false);
  if (campaign.status !== CAMPAIGN_STATUS.PENDING_REVIEW) throw Object.assign(new Error('Campaign is not pending review'), { code: 400 });
  const now = Timestamp.now();
  const updates = action === 'approve'
    ? { status: CAMPAIGN_STATUS.ACTIVE, approvedAt: now, approvedBy: adminId }
    : { status: CAMPAIGN_STATUS.REJECTED, rejectedAt: now, rejectionReason: rejectionReason || 'Not specified' };
  updates.updatedAt = now;
  await db.collection(COLLECTIONS.CAMPAIGNS).doc(campaignId).update(updates);
  const notifType = action === 'approve' ? NOTIFICATION_TYPES.CAMPAIGN_APPROVED : NOTIFICATION_TYPES.CAMPAIGN_REJECTED;
  await notificationService.notifyUser({ userId: campaign.ownerId, type: notifType, message: action === 'approve' ? `Your campaign "${campaign.title}" has been approved and is now live!` : `Your campaign "${campaign.title}" was not approved. Reason: ${rejectionReason}`, data: { campaignId } });
  await auditService.log({ action: action === 'approve' ? AUDIT_ACTIONS.CAMPAIGN_APPROVED : AUDIT_ACTIONS.CAMPAIGN_REJECTED, userId: adminId, details: { campaignId } });
  return { ...campaign, ...updates };
};

const deleteCampaign = async ({ campaignId, userId, userRole }) => {
  const db = getDb();
  const campaign = await getCampaign(campaignId, false);
  const isAdmin = [ROLES.ADMIN, ROLES.SUPER_ADMIN].includes(userRole);
  const isOwner = campaign.ownerId === userId;
  if (!isOwner && !isAdmin) throw Object.assign(new Error('Unauthorized'), { code: 403 });
  if (campaign.raisedAmount > 0) throw Object.assign(new Error('Cannot delete a campaign with donations'), { code: 400 });
  await db.collection(COLLECTIONS.CAMPAIGNS).doc(campaignId).update({ status: CAMPAIGN_STATUS.CANCELLED, updatedAt: Timestamp.now() });
  await auditService.log({ action: AUDIT_ACTIONS.CAMPAIGN_DELETED, userId, details: { campaignId } });
  return true;
};

const uploadCoverImage = async ({ campaignId, userId, file }) => {
  const db = getDb();
  const campaign = await getCampaign(campaignId, false);
  if (campaign.ownerId !== userId) throw Object.assign(new Error('Unauthorized'), { code: 403 });
  const imageUrl = await storageService.uploadImage(file, `campaigns/${campaignId}/cover`);
  await db.collection(COLLECTIONS.CAMPAIGNS).doc(campaignId).update({ coverImage: imageUrl, updatedAt: Timestamp.now() });
  return imageUrl;
};

const postUpdate = async ({ campaignId, userId, title, content, imageUrl, videoUrl, file }) => {
  const db = getDb();
  const campaign = await getCampaign(campaignId, false);
  if (campaign.ownerId !== userId) throw Object.assign(new Error('Unauthorized'), { code: 403 });

  let uploadedImageUrl = imageUrl || null;
  if (file) {
    try {
      uploadedImageUrl = await storageService.uploadImage(file, `campaigns/${campaignId}/updates`);
    } catch (err) {
      logger.warn('Update image upload failed:', err.message);
    }
  }

  const updateId = uuidv4();
  const update = { id: updateId, campaignId, title: title.trim(), content: content.trim(), imageUrl: uploadedImageUrl, videoUrl: videoUrl?.trim() || null, postedAt: Timestamp.now(), createdAt: Timestamp.now() };
  await db.collection(COLLECTIONS.CAMPAIGN_UPDATES).doc(updateId).set(update);
  await notificationService.notifyDonors({ campaignId, type: NOTIFICATION_TYPES.UPDATE_POSTED, message: `"${campaign.title}" posted a new update: ${title}`, data: { campaignId, updateId } });
  return update;
};

const getUpdates = async (campaignId) => {
  const db = getDb();
  const snap = await db.collection(COLLECTIONS.CAMPAIGN_UPDATES).where('campaignId', '==', campaignId).orderBy('createdAt', 'desc').get();
  return snap.docs.map((d) => d.data());
};

const toggleFlag = async ({ campaignId, adminId, field, value }) => {
  const db = getDb();
  await db.collection(COLLECTIONS.CAMPAIGNS).doc(campaignId).update({ [field]: value, updatedAt: Timestamp.now() });
  await auditService.log({ action: AUDIT_ACTIONS.CAMPAIGN_UPDATED, userId: adminId, details: { campaignId, field, value } });
  return true;
};

const recordShare = async (campaignId) => {
  const db = getDb();
  await db.collection(COLLECTIONS.CAMPAIGNS).doc(campaignId).update({ socialShareCount: FieldValue.increment(1) }).catch(() => {});
};

module.exports = { createCampaign, getCampaign, listCampaigns, updateCampaign, reviewCampaign, deleteCampaign, uploadCoverImage, postUpdate, getUpdates, toggleFlag, recordShare };