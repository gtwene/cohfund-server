const { v4: uuidv4 } = require('uuid');
const { getDb, COLLECTIONS, FieldValue, Timestamp } = require('../config/firebase');
const { DONATION_STATUS, CAMPAIGN_STATUS, TRANSACTION_TYPES, NOTIFICATION_TYPES, AUDIT_ACTIONS, PLATFORM_FEES } = require('../config/constants');
const { GatewayFactory } = require('../payment-gateways');
const { generateRef, calculatePlatformFee } = require('../utils/helpers');
const notificationService = require('./notificationService');
const auditService = require('./auditService');
const emailService = require('./emailService');
const logger = require('../utils/logger');

const initiateDonation = async ({ campaignId, donorId, donorEmail, donorName, amount, isAnonymous, message, metadata = {} }) => {
  const db = getDb();
  const campaignDoc = await db.collection(COLLECTIONS.CAMPAIGNS).doc(campaignId).get();
  if (!campaignDoc.exists) throw Object.assign(new Error('Campaign not found'), { code: 404 });
  const campaign = campaignDoc.data();
  if (campaign.status !== CAMPAIGN_STATUS.ACTIVE) throw Object.assign(new Error('Campaign is not accepting donations'), { code: 400 });
  if (amount < PLATFORM_FEES.MIN_AMOUNT_GHS) throw Object.assign(new Error(`Minimum donation is GHS ${PLATFORM_FEES.MIN_AMOUNT_GHS}`), { code: 400 });
  if (amount > PLATFORM_FEES.MAX_AMOUNT_GHS) throw Object.assign(new Error(`Maximum donation is GHS ${PLATFORM_FEES.MAX_AMOUNT_GHS}`), { code: 400 });
  const reference = generateRef('DON');
  const { grossAmount, fee, netAmount } = calculatePlatformFee(amount, PLATFORM_FEES.PERCENTAGE);
  const donation = {
    id: reference, campaignId, campaignTitle: campaign.title,
    donorId: donorId || null, donorEmail, donorName: isAnonymous ? 'Anonymous' : donorName,
    isAnonymous: isAnonymous || false, message: message?.trim() || null,
    grossAmount, platformFee: fee, netAmount, currency: 'GHS',
    status: DONATION_STATUS.PENDING, reference,
    paymentGateway: process.env.ACTIVE_PAYMENT_GATEWAY || 'paystack',
    gatewayRef: null, paymentMethod: null, paidAt: null, refundedAt: null, refundReason: null, metadata,
    createdAt: Timestamp.now(), updatedAt: Timestamp.now(),
  };
  await db.collection(COLLECTIONS.DONATIONS).doc(reference).set(donation);
  await db.collection(COLLECTIONS.PAYMENT_REFS).doc(reference).set({ reference, donationId: reference, campaignId, amount: grossAmount, status: 'pending', createdAt: Timestamp.now() });
  const gateway = GatewayFactory.getActive();
  const paymentData = await gateway.initializeTransaction({
    email: donorEmail, amount: grossAmount, reference,
    metadata: { donationId: reference, campaignId, donorName, campaignTitle: campaign.title },
    callbackUrl: `${process.env.FRONTEND_URL}/donate/callback?ref=${reference}`,
  });
  return { donation, paymentData };
};

const verifyDonation = async (reference) => {
  const db = getDb();
  const donationDoc = await db.collection(COLLECTIONS.DONATIONS).doc(reference).get();
  if (!donationDoc.exists) throw Object.assign(new Error('Donation not found'), { code: 404 });
  const donation = donationDoc.data();
  if (donation.status === DONATION_STATUS.SUCCESS) return { donation, alreadyVerified: true };
  const gateway = GatewayFactory.getActive();
  const result = await gateway.verifyTransaction(reference);
  if (result.status === 'success') return await _completeDonation({ donation, gatewayResult: result });
  await donationDoc.ref.update({ status: DONATION_STATUS.FAILED, updatedAt: Timestamp.now() });
  return { donation: { ...donation, status: DONATION_STATUS.FAILED }, alreadyVerified: false };
};

const processWebhook = async ({ payload, signature, rawBody }) => {
  const gateway = GatewayFactory.getActive();
  const isValid = gateway.verifyWebhook(rawBody, signature);
  if (!isValid) throw Object.assign(new Error('Invalid webhook signature'), { code: 401 });
  const event = gateway.parseWebhookEvent(payload);
  logger.info(`Webhook event: ${event.type} ref=${event.reference}`);
  if (event.type === 'payment.success' && event.reference) {
    const db = getDb();
    const donationDoc = await db.collection(COLLECTIONS.DONATIONS).doc(event.reference).get();
    if (!donationDoc.exists) return { processed: false };
    const donation = donationDoc.data();
    if (donation.status === DONATION_STATUS.SUCCESS) return { processed: true, reason: 'Already processed' };
    const result = await gateway.verifyTransaction(event.reference);
    if (result.status === 'success') { await _completeDonation({ donation, gatewayResult: result }); return { processed: true }; }
  }
  if (['transfer.success', 'transfer.failed'].includes(event.type)) await _processTransferEvent(event);
  return { processed: true };
};

const _completeDonation = async ({ donation, gatewayResult }) => {
  const db = getDb();
  const now = Timestamp.now();
  await db.collection(COLLECTIONS.DONATIONS).doc(donation.id).update({ status: DONATION_STATUS.SUCCESS, gatewayRef: gatewayResult.gatewayRef, paymentMethod: gatewayResult.channel, paidAt: now, updatedAt: now });
  const campaignRef = db.collection(COLLECTIONS.CAMPAIGNS).doc(donation.campaignId);
  const campaignDoc = await campaignRef.get();
  const campaign = campaignDoc.data();
  const newRaised = campaign.raisedAmount + donation.netAmount;
  const newProgress = Math.min(100, Math.round((newRaised / campaign.goalAmount) * 100));
  await campaignRef.update({ raisedAmount: FieldValue.increment(donation.netAmount), donorCount: FieldValue.increment(1), platformFeeCollected: FieldValue.increment(donation.platformFee), progressPercent: newProgress, lastDonationAt: now, updatedAt: now });
  if (donation.donorId) await db.collection(COLLECTIONS.USERS).doc(donation.donorId).update({ totalDonated: FieldValue.increment(donation.grossAmount), donationCount: FieldValue.increment(1), updatedAt: now });
  const txId = uuidv4();
  await db.collection(COLLECTIONS.TRANSACTIONS).doc(txId).set({ id: txId, type: TRANSACTION_TYPES.DONATION, donationId: donation.id, campaignId: donation.campaignId, userId: donation.donorId, amount: donation.netAmount, fee: donation.platformFee, gross: donation.grossAmount, currency: 'GHS', gateway: donation.paymentGateway, gatewayRef: gatewayResult.gatewayRef, status: 'completed', createdAt: now });
  await emailService.sendDonationReceipt({ donation: { ...donation, status: 'success' }, campaign });
  await notificationService.notifyUser({ userId: campaign.ownerId, type: NOTIFICATION_TYPES.DONATION_RECEIVED, message: `${donation.isAnonymous ? 'Someone' : donation.donorName} donated GHS ${donation.grossAmount} to "${campaign.title}"`, data: { campaignId: donation.campaignId, amount: donation.grossAmount } });
  if ([25, 50, 75, 100].includes(newProgress)) {
    await notificationService.notifyUser({ userId: campaign.ownerId, type: NOTIFICATION_TYPES.CAMPAIGN_MILESTONE, message: `Your campaign "${campaign.title}" has reached ${newProgress}% of its goal!`, data: { campaignId: donation.campaignId, milestone: newProgress } });
  }
  await auditService.log({ action: AUDIT_ACTIONS.DONATION_MADE, userId: donation.donorId, details: { donationId: donation.id, amount: donation.grossAmount } });
  return { donation: { ...donation, status: DONATION_STATUS.SUCCESS } };
};

const _processTransferEvent = async (event) => {
  const db = getDb();
  const snap = await db.collection(COLLECTIONS.WITHDRAWALS).where('transferCode', '==', event.reference).limit(1).get();
  if (snap.empty) return;
  const status = event.type === 'transfer.success' ? 'completed' : 'failed';
  await snap.docs[0].ref.update({ status, completedAt: Timestamp.now(), updatedAt: Timestamp.now() });
};

const getDonation = async (reference) => {
  const db = getDb();
  const doc = await db.collection(COLLECTIONS.DONATIONS).doc(reference).get();
  if (!doc.exists) throw Object.assign(new Error('Donation not found'), { code: 404 });
  return doc.data();
};

const getDonorWall = async (campaignId, limit = 50) => {
  const db = getDb();
  const snap = await db.collection(COLLECTIONS.DONATIONS).where('campaignId', '==', campaignId).where('status', '==', DONATION_STATUS.SUCCESS).orderBy('paidAt', 'desc').limit(limit).get();
  return snap.docs.map((d) => { const { donorEmail, gatewayRef, platformFee, paymentGateway, ...pub } = d.data(); return pub; });
};

const listDonations = async ({ campaignId, donorId, status, page = 1, limit = 20 }) => {
  const db = getDb();
  let query = db.collection(COLLECTIONS.DONATIONS);
  if (campaignId) query = query.where('campaignId', '==', campaignId);
  if (donorId) query = query.where('donorId', '==', donorId);
  if (status) query = query.where('status', '==', status);
  query = query.orderBy('createdAt', 'desc');
  const snap = await query.get();
  const all = snap.docs.map((d) => d.data());
  const offset = (page - 1) * limit;
  return { donations: all.slice(offset, offset + parseInt(limit)), total: all.length };
};

const refundDonation = async ({ reference, adminId, reason }) => {
  const db = getDb();
  const donationDoc = await db.collection(COLLECTIONS.DONATIONS).doc(reference).get();
  if (!donationDoc.exists) throw Object.assign(new Error('Donation not found'), { code: 404 });
  const donation = donationDoc.data();
  if (donation.status !== DONATION_STATUS.SUCCESS) throw Object.assign(new Error('Only successful donations can be refunded'), { code: 400 });
  const gateway = GatewayFactory.getActive();
  const result = await gateway.refundTransaction({ reference, amount: donation.grossAmount });
  await donationDoc.ref.update({ status: DONATION_STATUS.REFUNDED, refundedAt: Timestamp.now(), refundReason: reason, updatedAt: Timestamp.now() });
  await db.collection(COLLECTIONS.CAMPAIGNS).doc(donation.campaignId).update({ raisedAmount: FieldValue.increment(-donation.netAmount), donorCount: FieldValue.increment(-1), updatedAt: Timestamp.now() });
  await auditService.log({ action: AUDIT_ACTIONS.DONATION_REFUNDED, userId: adminId, details: { reference, reason } });
  return result;
};

module.exports = { initiateDonation, verifyDonation, processWebhook, getDonation, getDonorWall, listDonations, refundDonation };
