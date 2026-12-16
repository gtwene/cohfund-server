const { prisma, httpError, num } = require('../config/db');
const { WITHDRAWAL_STATUS, KYC_STATUS, AUDIT_ACTIONS, NOTIFICATION_TYPES, TRANSACTION_TYPES, PLATFORM_FEES, ROLES } = require('../config/constants');
const { GatewayFactory } = require('../payment-gateways');
const { generateRef } = require('../utils/helpers');
const notificationService = require('./notificationService');
const auditService = require('./auditService');
const logger = require('../utils/logger');

const isAdminRole = (role) => [ROLES.ADMIN, ROLES.SUPER_ADMIN].includes(role);
const OPEN = [WITHDRAWAL_STATUS.PENDING, WITHDRAWAL_STATUS.UNDER_REVIEW, WITHDRAWAL_STATUS.APPROVED, WITHDRAWAL_STATUS.PROCESSING];

const requestWithdrawal = async ({ campaignId, userId, amount, bankDetails, mobileMoneyDetails, note }) => {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user) throw httpError(404, 'User not found');
  if (user.kycStatus !== KYC_STATUS.APPROVED) throw httpError(403, 'KYC verification required before withdrawals');
  if (amount < PLATFORM_FEES.WITHDRAWAL_MIN_GHS) throw httpError(400, `Minimum withdrawal is GHS ${PLATFORM_FEES.WITHDRAWAL_MIN_GHS}`);

  const { withdrawal, campaign } = await prisma.$transaction(async (tx) => {
    // Row lock: concurrent requests for the same campaign are serialised, so the balance can't be overdrawn.
    await tx.$queryRaw`SELECT id FROM "Campaign" WHERE id = ${campaignId} FOR UPDATE`;
    const c = await tx.campaign.findUnique({ where: { id: campaignId } });
    if (!c) throw httpError(404, 'Campaign not found');
    if (c.ownerId !== userId) throw httpError(403, 'Unauthorized');
    const available = num(c.raisedAmount) - num(c.withdrawnAmount) - num(c.pendingWithdrawalAmount);
    if (amount > available) throw httpError(400, `Insufficient balance. Available: GHS ${available.toFixed(2)}`);
    const open = await tx.withdrawal.count({ where: { campaignId, status: { in: OPEN } } });
    if (open > 0) throw httpError(400, 'A withdrawal is already in progress for this campaign');
    const w = await tx.withdrawal.create({
      data: {
        reference: generateRef('WDR'), campaignId, campaignTitle: c.title, requestedBy: userId, requestedByName: user.fullName,
        amount, bankDetails: bankDetails || undefined, mobileMoneyDetails: mobileMoneyDetails || undefined, note: note?.trim() || null,
        paymentGateway: process.env.ACTIVE_PAYMENT_GATEWAY || 'paystack',
      },
    });
    await tx.campaign.update({ where: { id: campaignId }, data: { pendingWithdrawalAmount: { increment: amount } } });
    return { withdrawal: w, campaign: c };
  });

  await notificationService.notifyAdmins({ type: 'withdrawal_requested', message: `Withdrawal of GHS ${amount} requested for "${campaign.title}"`, data: { withdrawalId: withdrawal.id, campaignId, amount } });
  await auditService.log({ action: AUDIT_ACTIONS.WITHDRAWAL_REQUESTED, userId, details: { withdrawalId: withdrawal.id, amount, campaignId } });
  return withdrawal;
};

const reviewWithdrawal = async ({ withdrawalId, adminId, action, rejectionReason }) => {
  const withdrawal = await prisma.withdrawal.findUnique({ where: { id: withdrawalId } });
  if (!withdrawal) throw httpError(404, 'Withdrawal not found');
  const reviewable = [WITHDRAWAL_STATUS.PENDING, WITHDRAWAL_STATUS.UNDER_REVIEW];
  const now = new Date();

  if (action === 'approve') {
    // Admins can't approve their own request (separation of duties)
    if (withdrawal.requestedBy === adminId) throw httpError(403, 'You cannot approve your own withdrawal request');
    const claim = await prisma.withdrawal.updateMany({ where: { id: withdrawalId, status: { in: reviewable } }, data: { status: WITHDRAWAL_STATUS.APPROVED, reviewedBy: adminId, reviewedAt: now } });
    if (claim.count === 0) throw httpError(400, 'Withdrawal cannot be reviewed in its current state');
    await notificationService.notifyUser({ userId: withdrawal.requestedBy, type: NOTIFICATION_TYPES.WITHDRAWAL_APPROVED, message: `Your withdrawal of GHS ${num(withdrawal.amount)} has been approved and is being processed.`, data: { withdrawalId } });
    await auditService.log({ action: AUDIT_ACTIONS.WITHDRAWAL_APPROVED, userId: adminId, details: { withdrawalId } });
    try { return await processWithdrawal({ withdrawalId, adminId }); }
    catch (err) { logger.error('Auto-process failed:', err.message); return { ...withdrawal, status: WITHDRAWAL_STATUS.APPROVED }; }
  }

  const rejected = await prisma.$transaction(async (tx) => {
    const claim = await tx.withdrawal.updateMany({ where: { id: withdrawalId, status: { in: reviewable } }, data: { status: WITHDRAWAL_STATUS.REJECTED, reviewedBy: adminId, reviewedAt: now, rejectionReason: rejectionReason || 'Not specified' } });
    if (claim.count === 0) throw httpError(400, 'Withdrawal cannot be reviewed in its current state');
    await tx.campaign.update({ where: { id: withdrawal.campaignId }, data: { pendingWithdrawalAmount: { decrement: withdrawal.amount } } });
    return true;
  });
  if (rejected) {
    await notificationService.notifyUser({ userId: withdrawal.requestedBy, type: NOTIFICATION_TYPES.WITHDRAWAL_REJECTED, message: `Your withdrawal was rejected. Reason: ${rejectionReason}`, data: { withdrawalId } });
    await auditService.log({ action: AUDIT_ACTIONS.WITHDRAWAL_REJECTED, userId: adminId, details: { withdrawalId, reason: rejectionReason } });
  }
  return { ...withdrawal, status: WITHDRAWAL_STATUS.REJECTED };
};

const processWithdrawal = async ({ withdrawalId }) => {
  const withdrawal = await prisma.withdrawal.findUnique({ where: { id: withdrawalId } });
  if (!withdrawal) throw httpError(404, 'Withdrawal not found');
  // Claim before talking to the gateway: guarantees the transfer is initiated at most once.
  const claim = await prisma.withdrawal.updateMany({ where: { id: withdrawalId, status: WITHDRAWAL_STATUS.APPROVED }, data: { status: WITHDRAWAL_STATUS.PROCESSING, processedAt: new Date() } });
  if (claim.count === 0) throw httpError(400, 'Withdrawal must be approved before processing');

  try {
    const gateway = GatewayFactory.create(withdrawal.paymentGateway);
    let recipientCode;
    if (withdrawal.bankDetails) {
      const { bankCode, accountNumber, accountName } = withdrawal.bankDetails;
      recipientCode = (await gateway.createRecipient({ type: 'ghipss', name: accountName, accountNumber, bankCode, currency: 'GHS' })).recipientCode;
    } else if (withdrawal.mobileMoneyDetails) {
      const { provider, number, name } = withdrawal.mobileMoneyDetails;
      recipientCode = (await gateway.createRecipient({ type: 'mobile_money', name, accountNumber: number, bankCode: provider.toUpperCase(), currency: 'GHS' })).recipientCode;
    } else throw new Error('No payout details on withdrawal');
    const transfer = await gateway.initiateTransfer({ amount: num(withdrawal.amount), recipient: recipientCode, reason: `Withdrawal for campaign: ${withdrawal.campaignTitle}`, reference: withdrawal.reference });
    const updated = await prisma.$transaction(async (tx) => {
      const w = await tx.withdrawal.update({ where: { id: withdrawalId }, data: { transferCode: String(transfer.transferCode) } });
      await tx.transaction.create({ data: { type: TRANSACTION_TYPES.WITHDRAWAL, withdrawalId, campaignId: w.campaignId, userId: w.requestedBy, amount: w.amount, currency: 'GHS', gateway: w.paymentGateway, transferCode: String(transfer.transferCode), status: 'processing' } });
      return w;
    });
    return updated;
  } catch (err) {
    // Transfer was not initiated: return to approved so it can be retried
    await prisma.withdrawal.updateMany({ where: { id: withdrawalId, status: WITHDRAWAL_STATUS.PROCESSING, transferCode: null }, data: { status: WITHDRAWAL_STATUS.APPROVED } });
    throw err;
  }
};

const getWithdrawal = async (withdrawalId, viewer) => {
  const w = await prisma.withdrawal.findUnique({ where: { id: withdrawalId } });
  if (!w || !viewer || (!isAdminRole(viewer.role) && w.requestedBy !== viewer.id)) throw httpError(404, 'Withdrawal not found');
  return w;
};

const listWithdrawals = async ({ campaignId, userId, status, page = 1, limit = 20, viewer }) => {
  const where = {};
  if (campaignId) where.campaignId = String(campaignId);
  if (status) where.status = String(status);
  // Non-admins only ever see their own withdrawals, whatever they put in the query string
  if (!isAdminRole(viewer?.role)) where.requestedBy = viewer?.id || '__none__';
  else if (userId) where.requestedBy = String(userId);
  const take = Math.min(parseInt(limit) || 20, 100);
  const [withdrawals, total] = await Promise.all([
    prisma.withdrawal.findMany({ where, orderBy: { createdAt: 'desc' }, skip: (Math.max(1, parseInt(page)) - 1) * take, take }),
    prisma.withdrawal.count({ where }),
  ]);
  return { withdrawals, total };
};

module.exports = { requestWithdrawal, reviewWithdrawal, processWithdrawal, getWithdrawal, listWithdrawals };
