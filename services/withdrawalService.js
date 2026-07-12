const { v4: uuidv4 } = require('uuid');
const { getDb, COLLECTIONS, FieldValue, Timestamp } = require('../config/firebase');
const { WITHDRAWAL_STATUS, KYC_STATUS, AUDIT_ACTIONS, NOTIFICATION_TYPES, TRANSACTION_TYPES, PLATFORM_FEES } = require('../config/constants');
const { GatewayFactory } = require('../payment-gateways');
const { generateRef } = require('../utils/helpers');
const notificationService = require('./notificationService');
const auditService = require('./auditService');
const logger = require('../utils/logger');

const requestWithdrawal = async ({ campaignId, userId, amount, bankDetails, mobileMoneyDetails, note }) => {
  const db = getDb();
  const campaignDoc = await db.collection(COLLECTIONS.CAMPAIGNS).doc(campaignId).get();
  if (!campaignDoc.exists) throw Object.assign(new Error('Campaign not found'), { code: 404 });
  const campaign = campaignDoc.data();
  if (campaign.ownerId !== userId) throw Object.assign(new Error('Unauthorized'), { code: 403 });
  const userDoc = await db.collection(COLLECTIONS.USERS).doc(userId).get();
  const user = userDoc.data();
  if (user.kycStatus !== KYC_STATUS.APPROVED) throw Object.assign(new Error('KYC verification required before withdrawals'), { code: 403 });
  const availableBalance = campaign.raisedAmount - campaign.withdrawnAmount - campaign.pendingWithdrawalAmount;
  if (amount < PLATFORM_FEES.WITHDRAWAL_MIN_GHS) throw Object.assign(new Error(`Minimum withdrawal is GHS ${PLATFORM_FEES.WITHDRAWAL_MIN_GHS}`), { code: 400 });
  if (amount > availableBalance) throw Object.assign(new Error(`Insufficient balance. Available: GHS ${availableBalance.toFixed(2)}`), { code: 400 });
  const pendingSnap = await db.collection(COLLECTIONS.WITHDRAWALS).where('campaignId', '==', campaignId).where('status', 'in', [WITHDRAWAL_STATUS.PENDING, WITHDRAWAL_STATUS.UNDER_REVIEW, WITHDRAWAL_STATUS.APPROVED]).get();
  if (!pendingSnap.empty) throw Object.assign(new Error('A withdrawal is already pending for this campaign'), { code: 400 });
  const withdrawalId = uuidv4();
  const reference = generateRef('WDR');
  const now = Timestamp.now();
  const withdrawal = {
    id: withdrawalId, reference, campaignId, campaignTitle: campaign.title, requestedBy: userId,
    requestedByName: user.fullName, amount, currency: 'GHS', status: WITHDRAWAL_STATUS.PENDING,
    bankDetails: bankDetails || null, mobileMoneyDetails: mobileMoneyDetails || null, note: note?.trim() || null,
    reviewedBy: null, reviewedAt: null, rejectionReason: null, transferCode: null, processedAt: null, completedAt: null,
    paymentGateway: process.env.ACTIVE_PAYMENT_GATEWAY, createdAt: now, updatedAt: now,
  };
  await db.collection(COLLECTIONS.WITHDRAWALS).doc(withdrawalId).set(withdrawal);
  await db.collection(COLLECTIONS.CAMPAIGNS).doc(campaignId).update({ pendingWithdrawalAmount: FieldValue.increment(amount), updatedAt: now });
  await notificationService.notifyAdmins({ type: 'withdrawal_requested', message: `Withdrawal of GHS ${amount} requested for "${campaign.title}"`, data: { withdrawalId, campaignId, amount } });
  await auditService.log({ action: AUDIT_ACTIONS.WITHDRAWAL_REQUESTED, userId, details: { withdrawalId, amount, campaignId } });
  return withdrawal;
};

const reviewWithdrawal = async ({ withdrawalId, adminId, action, rejectionReason }) => {
  const db = getDb();
  const wdDoc = await db.collection(COLLECTIONS.WITHDRAWALS).doc(withdrawalId).get();
  if (!wdDoc.exists) throw Object.assign(new Error('Withdrawal not found'), { code: 404 });
  const withdrawal = wdDoc.data();
  if (![WITHDRAWAL_STATUS.PENDING, WITHDRAWAL_STATUS.UNDER_REVIEW].includes(withdrawal.status)) throw Object.assign(new Error('Withdrawal cannot be reviewed in its current state'), { code: 400 });
  const now = Timestamp.now();
  if (action === 'approve') {
    await wdDoc.ref.update({ status: WITHDRAWAL_STATUS.APPROVED, reviewedBy: adminId, reviewedAt: now, updatedAt: now });
    await notificationService.notifyUser({ userId: withdrawal.requestedBy, type: NOTIFICATION_TYPES.WITHDRAWAL_APPROVED, message: `Your withdrawal of GHS ${withdrawal.amount} has been approved and is being processed.`, data: { withdrawalId } });
    await auditService.log({ action: AUDIT_ACTIONS.WITHDRAWAL_APPROVED, userId: adminId, details: { withdrawalId } });
    try { return await processWithdrawal({ withdrawalId, adminId }); } catch (err) { logger.error('Auto-process failed:', err.message); return { ...withdrawal, status: WITHDRAWAL_STATUS.APPROVED }; }
  } else {
    await wdDoc.ref.update({ status: WITHDRAWAL_STATUS.REJECTED, reviewedBy: adminId, reviewedAt: now, rejectionReason: rejectionReason || 'Not specified', updatedAt: now });
    await db.collection(COLLECTIONS.CAMPAIGNS).doc(withdrawal.campaignId).update({ pendingWithdrawalAmount: FieldValue.increment(-withdrawal.amount), updatedAt: now });
    await notificationService.notifyUser({ userId: withdrawal.requestedBy, type: NOTIFICATION_TYPES.WITHDRAWAL_REJECTED, message: `Your withdrawal was rejected. Reason: ${rejectionReason}`, data: { withdrawalId } });
    await auditService.log({ action: AUDIT_ACTIONS.WITHDRAWAL_REJECTED, userId: adminId, details: { withdrawalId, reason: rejectionReason } });
    return { ...withdrawal, status: WITHDRAWAL_STATUS.REJECTED };
  }
};

const processWithdrawal = async ({ withdrawalId, adminId }) => {
  const db = getDb();
  const wdDoc = await db.collection(COLLECTIONS.WITHDRAWALS).doc(withdrawalId).get();
  if (!wdDoc.exists) throw Object.assign(new Error('Withdrawal not found'), { code: 404 });
  const withdrawal = wdDoc.data();
  if (withdrawal.status !== WITHDRAWAL_STATUS.APPROVED) throw Object.assign(new Error('Withdrawal must be approved before processing'), { code: 400 });
  const gateway = GatewayFactory.getActive();
  const now = Timestamp.now();
  let recipientCode;
  if (withdrawal.bankDetails) {
    const { bankCode, accountNumber, accountName } = withdrawal.bankDetails;
    const r = await gateway.createRecipient({ type: 'ghipss', name: accountName, accountNumber, bankCode, currency: 'GHS' });
    recipientCode = r.recipientCode;
  } else if (withdrawal.mobileMoneyDetails) {
    const { provider, number, name } = withdrawal.mobileMoneyDetails;
    const r = await gateway.createRecipient({ type: 'mobile_money', name, accountNumber: number, bankCode: provider.toUpperCase(), currency: 'GHS' });
    recipientCode = r.recipientCode;
  }
  const transferResult = await gateway.initiateTransfer({ amount: withdrawal.amount, recipient: recipientCode, reason: `Withdrawal for campaign: ${withdrawal.campaignTitle}`, reference: withdrawal.reference });
  await wdDoc.ref.update({ status: WITHDRAWAL_STATUS.PROCESSING, transferCode: transferResult.transferCode, processedAt: now, updatedAt: now });
  const txId = uuidv4();
  await db.collection(COLLECTIONS.TRANSACTIONS).doc(txId).set({ id: txId, type: TRANSACTION_TYPES.WITHDRAWAL, withdrawalId, campaignId: withdrawal.campaignId, userId: withdrawal.requestedBy, amount: withdrawal.amount, currency: 'GHS', gateway: withdrawal.paymentGateway, transferCode: transferResult.transferCode, status: 'processing', createdAt: now });
  return { ...withdrawal, status: WITHDRAWAL_STATUS.PROCESSING, transferCode: transferResult.transferCode };
};

const getWithdrawal = async (withdrawalId) => {
  const db = getDb();
  const doc = await db.collection(COLLECTIONS.WITHDRAWALS).doc(withdrawalId).get();
  if (!doc.exists) throw Object.assign(new Error('Withdrawal not found'), { code: 404 });
  return doc.data();
};

const listWithdrawals = async ({ campaignId, userId, status, page = 1, limit = 20 }) => {
  const db = getDb();
  let query = db.collection(COLLECTIONS.WITHDRAWALS);
  if (campaignId) query = query.where('campaignId', '==', campaignId);
  if (userId) query = query.where('requestedBy', '==', userId);
  if (status) query = query.where('status', '==', status);
  query = query.orderBy('createdAt', 'desc');
  const snap = await query.get();
  const all = snap.docs.map((d) => d.data());
  const offset = (page - 1) * limit;
  return { withdrawals: all.slice(offset, offset + parseInt(limit)), total: all.length };
};

module.exports = { requestWithdrawal, reviewWithdrawal, processWithdrawal, getWithdrawal, listWithdrawals };
