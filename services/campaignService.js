const { v4: uuidv4 } = require('uuid');
const { prisma, httpError, isUniqueViolation } = require('../config/db');
const { CAMPAIGN_STATUS, ROLES, AUDIT_ACTIONS, NOTIFICATION_TYPES, CAMPAIGN_LIMITS } = require('../config/constants');
const { slugify } = require('../utils/helpers');
const logger = require('../utils/logger');
const storageService = require('./storageService');
const notificationService = require('./notificationService');
const auditService = require('./auditService');

const isAdminRole = (role) => [ROLES.ADMIN, ROLES.SUPER_ADMIN].includes(role);
// Statuses anyone may see. Drafts / pending / rejected / cancelled are visible only to the owner and admins.
const PUBLIC_STATUSES = [CAMPAIGN_STATUS.ACTIVE, CAMPAIGN_STATUS.PAUSED, CAMPAIGN_STATUS.COMPLETED, CAMPAIGN_STATUS.EXPIRED];
const SORTABLE = ['createdAt', 'raisedAmount', 'goalAmount', 'deadline', 'progressPercent', 'donorCount', 'title', 'viewCount'];
const bool = (v) => v === true || v === 'true';

const dateOrNull = (v) => {
  if (!v) return null;
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) throw httpError(400, 'Invalid date');
  return d;
};
const jsonArray = (v, name) => {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) throw httpError(400, `${name} must be a list`);
  return v;
};
const stringArray = (v) => (Array.isArray(v) ? v.map((t) => String(t).trim().slice(0, 50)).filter(Boolean).slice(0, 10) : []);

const forViewer = (campaign, viewer) => {
  if (viewer && (isAdminRole(viewer.role) || viewer.id === campaign.ownerId)) return campaign;
  const { ownerEmail, ...pub } = campaign;
  return pub;
};

const createCampaign = async ({ userId, userRole, data }) => {
  const baseSlug = slugify(data.title) || 'campaign';
  const status = isAdminRole(userRole) ? CAMPAIGN_STATUS.ACTIVE : CAMPAIGN_STATUS.PENDING_REVIEW;
  const deadline = dateOrNull(data.deadline);
  let campaign;
  for (let attempt = 0; attempt < 3 && !campaign; attempt++) {
    const slug = attempt === 0 ? baseSlug : `${baseSlug}-${uuidv4().slice(0, 6)}`;
    try {
      campaign = await prisma.campaign.create({
        data: {
          slug, title: data.title.trim(), shortDescription: data.shortDescription?.trim() || '',
          story: data.story.trim(), goalAmount: parseFloat(data.goalAmount),
          category: data.category, tags: stringArray(data.tags), videoUrl: data.videoUrl || null,
          ownerId: userId, ownerName: data.ownerName || '', ownerEmail: data.ownerEmail || '',
          beneficiary: data.beneficiary || null, location: data.location || null,
          deadline, expiresAt: deadline, status,
          isUrgent: bool(data.isUrgent), allowAnonymous: data.allowAnonymous !== false,
          minimumDonation: parseFloat(data.minimumDonation) || 1,
          milestones: jsonArray(data.milestones, 'milestones'), faqs: jsonArray(data.faqs, 'faqs'), budget: jsonArray(data.budget, 'budget'),
          ...(status === CAMPAIGN_STATUS.ACTIVE ? { approvedAt: new Date(), approvedBy: userId } : {}),
        },
      });
    } catch (err) { if (!isUniqueViolation(err)) throw err; }
  }
  if (!campaign) throw httpError(409, 'Could not generate a unique campaign URL. Try a different title.');
  await auditService.log({ action: AUDIT_ACTIONS.CAMPAIGN_CREATED, userId, details: { campaignId: campaign.id, title: data.title } });
  if (campaign.status === CAMPAIGN_STATUS.PENDING_REVIEW) {
    await notificationService.notifyAdmins({ type: 'campaign_pending', message: `New campaign pending review: "${data.title}"`, data: { campaignId: campaign.id } });
  }
  return campaign;
};

// Internal lookup: no visibility rules (callers perform their own authorisation).
const getCampaign = async (idOrSlug, incrementView = true) => {
  const campaign = await prisma.campaign.findFirst({ where: { OR: [{ id: String(idOrSlug) }, { slug: String(idOrSlug) }] } });
  if (!campaign) throw httpError(404, 'Campaign not found');
  if (incrementView) prisma.campaign.update({ where: { id: campaign.id }, data: { viewCount: { increment: 1 } } }).catch(() => {});
  return campaign;
};

// Public lookup: hides non-public campaigns (404, so their existence isn't revealed) and the owner's email.
const getPublicCampaign = async (idOrSlug, viewer) => {
  const campaign = await getCampaign(idOrSlug, false);
  const canSee = PUBLIC_STATUSES.includes(campaign.status) || (viewer && (isAdminRole(viewer.role) || viewer.id === campaign.ownerId));
  if (!canSee) throw httpError(404, 'Campaign not found');
  prisma.campaign.update({ where: { id: campaign.id }, data: { viewCount: { increment: 1 } } }).catch(() => {});
  return forViewer(campaign, viewer);
};

const listCampaigns = async ({ status, category, isUrgent, isFeatured, ownerId, search, page = 1, limit = 20, sortBy = 'createdAt', sortDir = 'desc', viewer = null }) => {
  const admin = viewer && isAdminRole(viewer.role);
  const own = viewer && ownerId && ownerId === viewer.id;
  const where = {};
  if (admin || own) { if (status) where.status = status; }
  else where.status = status && PUBLIC_STATUSES.includes(status) ? status : { in: PUBLIC_STATUSES };
  if (category) where.category = String(category);
  if (isUrgent !== undefined && isUrgent !== '') where.isUrgent = bool(isUrgent);
  if (isFeatured !== undefined && isFeatured !== '') where.isFeatured = bool(isFeatured);
  if (ownerId) where.ownerId = String(ownerId);
  if (search) {
    const s = String(search).slice(0, 100);
    where.OR = [{ title: { contains: s, mode: 'insensitive' } }, { shortDescription: { contains: s, mode: 'insensitive' } }];
  }
  const take = Math.min(parseInt(limit) || 20, 100);
  const field = SORTABLE.includes(sortBy) ? sortBy : 'createdAt';
  const [campaigns, total] = await Promise.all([
    prisma.campaign.findMany({ where, orderBy: { [field]: sortDir === 'asc' ? 'asc' : 'desc' }, skip: (Math.max(1, parseInt(page)) - 1) * take, take }),
    prisma.campaign.count({ where }),
  ]);
  return { campaigns: campaigns.map((c) => forViewer(c, viewer)), total };
};

const updateCampaign = async ({ campaignId, userId, userRole, updates }) => {
  const campaign = await getCampaign(campaignId, false);
  const isAdmin = isAdminRole(userRole);
  const isOwner = campaign.ownerId === userId;
  if (!isOwner && !isAdmin) throw httpError(403, 'Unauthorized');
  const ownerFields = ['title', 'shortDescription', 'story', 'videoUrl', 'milestones', 'faqs', 'tags', 'budget'];
  const adminFields = [...ownerFields, 'isUrgent', 'isFeatured', 'status', 'deadline', 'goalAmount'];
  const allowed = isAdmin ? adminFields : ownerFields;
  const filtered = Object.fromEntries(Object.entries(updates).filter(([k]) => allowed.includes(k)));

  // Owners may only pause / reactivate their own live campaigns
  if (isOwner && !isAdmin && updates.status) {
    const ok = [CAMPAIGN_STATUS.PAUSED, CAMPAIGN_STATUS.ACTIVE];
    if (ok.includes(updates.status) && ok.includes(campaign.status)) filtered.status = updates.status;
  }
  if (!Object.keys(filtered).length) throw httpError(400, 'No valid fields to update');

  if (filtered.status && !Object.values(CAMPAIGN_STATUS).includes(filtered.status)) throw httpError(400, 'Invalid status');
  if (filtered.title !== undefined) { filtered.title = String(filtered.title).trim(); if (!filtered.title) throw httpError(400, 'Title required'); }
  if (filtered.title && filtered.title !== campaign.title) filtered.slug = `${slugify(filtered.title) || 'campaign'}-${campaign.id.slice(0, 6)}`;
  if (filtered.goalAmount !== undefined) { filtered.goalAmount = parseFloat(filtered.goalAmount); if (!(filtered.goalAmount > 0)) throw httpError(400, 'Invalid goal amount'); }
  if (filtered.deadline !== undefined) { filtered.deadline = dateOrNull(filtered.deadline); filtered.expiresAt = filtered.deadline; }
  if (filtered.tags !== undefined) filtered.tags = stringArray(filtered.tags);
  for (const k of ['milestones', 'faqs', 'budget']) if (filtered[k] !== undefined) filtered[k] = jsonArray(filtered[k], k);
  for (const k of ['isUrgent', 'isFeatured']) if (filtered[k] !== undefined) filtered[k] = bool(filtered[k]);

  const updated = await prisma.campaign.update({ where: { id: campaign.id }, data: filtered });
  await auditService.log({ action: AUDIT_ACTIONS.CAMPAIGN_UPDATED, userId, details: { campaignId: campaign.id, fields: Object.keys(filtered) } });
  return updated;
};

const reviewCampaign = async ({ campaignId, adminId, action, rejectionReason }) => {
  const campaign = await getCampaign(campaignId, false);
  const data = action === 'approve'
    ? { status: CAMPAIGN_STATUS.ACTIVE, approvedAt: new Date(), approvedBy: adminId }
    : { status: CAMPAIGN_STATUS.REJECTED, rejectedAt: new Date(), rejectionReason: rejectionReason || 'Not specified' };
  // Only transition from pending_review (atomic: two admins can't both review)
  const res = await prisma.campaign.updateMany({ where: { id: campaign.id, status: CAMPAIGN_STATUS.PENDING_REVIEW }, data });
  if (res.count === 0) throw httpError(400, 'Campaign is not pending review');
  const notifType = action === 'approve' ? NOTIFICATION_TYPES.CAMPAIGN_APPROVED : NOTIFICATION_TYPES.CAMPAIGN_REJECTED;
  await notificationService.notifyUser({ userId: campaign.ownerId, type: notifType, message: action === 'approve' ? `Your campaign "${campaign.title}" has been approved and is now live!` : `Your campaign "${campaign.title}" was not approved. Reason: ${rejectionReason}`, data: { campaignId: campaign.id } });
  await auditService.log({ action: action === 'approve' ? AUDIT_ACTIONS.CAMPAIGN_APPROVED : AUDIT_ACTIONS.CAMPAIGN_REJECTED, userId: adminId, details: { campaignId: campaign.id } });
  return { ...campaign, ...data };
};

const deleteCampaign = async ({ campaignId, userId, userRole }) => {
  const campaign = await getCampaign(campaignId, false);
  const isOwner = campaign.ownerId === userId;
  if (!isOwner && !isAdminRole(userRole)) throw httpError(403, 'Unauthorized');
  if (Number(campaign.raisedAmount) > 0) throw httpError(400, 'Cannot delete a campaign with donations');
  await prisma.campaign.update({ where: { id: campaign.id }, data: { status: CAMPAIGN_STATUS.CANCELLED } });
  await auditService.log({ action: AUDIT_ACTIONS.CAMPAIGN_DELETED, userId, details: { campaignId: campaign.id } });
  return true;
};

const uploadCoverImage = async ({ campaignId, userId, userRole, file }) => {
  const campaign = await getCampaign(campaignId, false);
  if (campaign.ownerId !== userId && !isAdminRole(userRole)) throw httpError(403, 'Unauthorized');
  const imageUrl = await storageService.uploadImage(file, `campaigns/${campaign.id}/cover`);
  await prisma.campaign.update({ where: { id: campaign.id }, data: { coverImage: imageUrl } });
  if (campaign.coverImage) storageService.deleteFile(campaign.coverImage);
  return imageUrl;
};

const uploadImages = async ({ campaignId, userId, userRole, files }) => {
  const campaign = await getCampaign(campaignId, false);
  if (campaign.ownerId !== userId && !isAdminRole(userRole)) throw httpError(403, 'Unauthorized');
  const existing = Array.isArray(campaign.images) ? campaign.images : [];
  if (existing.length + files.length > CAMPAIGN_LIMITS.MAX_IMAGES) {
    throw httpError(400, `Maximum ${CAMPAIGN_LIMITS.MAX_IMAGES} gallery images allowed (${existing.length} already uploaded)`);
  }
  const uploaded = await Promise.all(files.map((f) => storageService.uploadImage(f, `campaigns/${campaign.id}/gallery`)));
  const images = [...existing, ...uploaded];
  await prisma.campaign.update({ where: { id: campaign.id }, data: { images } });
  return images;
};

const removeImage = async ({ campaignId, userId, userRole, imageUrl }) => {
  const campaign = await getCampaign(campaignId, false);
  if (campaign.ownerId !== userId && !isAdminRole(userRole)) throw httpError(403, 'Unauthorized');
  const existing = Array.isArray(campaign.images) ? campaign.images : [];
  if (!existing.includes(imageUrl)) throw httpError(404, 'Image not found on campaign');
  const images = existing.filter((u) => u !== imageUrl);
  await prisma.campaign.update({ where: { id: campaign.id }, data: { images } });
  storageService.deleteFile(imageUrl);
  return images;
};

const postUpdate = async ({ campaignId, userId, title, content, imageUrl, videoUrl, file }) => {
  const campaign = await getCampaign(campaignId, false);
  if (campaign.ownerId !== userId) throw httpError(403, 'Unauthorized');
  if (!title?.trim() || !content?.trim()) throw httpError(400, 'Title and content are required');

  let uploadedImageUrl = /^https?:\/\//i.test(imageUrl || '') ? imageUrl : null;
  if (file) {
    try { uploadedImageUrl = await storageService.uploadImage(file, `campaigns/${campaign.id}/updates`); }
    catch (err) { logger.warn('Update image upload failed:', err.message); }
  }
  const safeVideo = /^https?:\/\//i.test(videoUrl || '') ? videoUrl.trim() : null;
  const update = await prisma.campaignUpdate.create({
    data: { campaignId: campaign.id, title: title.trim().slice(0, 200), content: content.trim().slice(0, 10000), imageUrl: uploadedImageUrl, videoUrl: safeVideo },
  });
  await notificationService.notifyDonors({ campaignId: campaign.id, type: NOTIFICATION_TYPES.UPDATE_POSTED, message: `"${campaign.title}" posted a new update: ${title}`, data: { campaignId: campaign.id, updateId: update.id } });
  return update;
};

const getUpdates = async (campaignId) => {
  const campaign = await getCampaign(campaignId, false);
  return prisma.campaignUpdate.findMany({ where: { campaignId: campaign.id }, orderBy: { createdAt: 'desc' } });
};

const FLAGS = ['isUrgent', 'isFeatured'];
const toggleFlag = async ({ campaignId, adminId, field, value }) => {
  if (!FLAGS.includes(field)) throw httpError(400, `field must be one of: ${FLAGS.join(', ')}`);
  await prisma.campaign.update({ where: { id: campaignId }, data: { [field]: bool(value) } }).catch(() => { throw httpError(404, 'Campaign not found'); });
  await auditService.log({ action: AUDIT_ACTIONS.CAMPAIGN_UPDATED, userId: adminId, details: { campaignId, field, value: bool(value) } });
  return true;
};

const recordShare = async (campaignId) => {
  await prisma.campaign.updateMany({ where: { OR: [{ id: campaignId }, { slug: campaignId }] }, data: { socialShareCount: { increment: 1 } } });
};

module.exports = { createCampaign, getCampaign, getPublicCampaign, listCampaigns, updateCampaign, reviewCampaign, deleteCampaign, uploadCoverImage, uploadImages, removeImage, postUpdate, getUpdates, toggleFlag, recordShare };
