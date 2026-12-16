const { prisma, httpError, num } = require('../config/db');
const { DONATION_STATUS, CAMPAIGN_STATUS, TRANSACTION_TYPES, NOTIFICATION_TYPES, AUDIT_ACTIONS, PLATFORM_FEES, ROLES } = require('../config/constants');
const { GatewayFactory } = require('../payment-gateways');
const { generateRef, calculatePlatformFee } = require('../utils/helpers');
const notificationService = require('./notificationService');
const auditService = require('./auditService');
const emailService = require('./emailService');
const logger = require('../utils/logger');

const isAdminRole = (role) => [ROLES.ADMIN, ROLES.SUPER_ADMIN].includes(role);
const CLAIMABLE = [DONATION_STATUS.PENDING, DONATION_STATUS.PROCESSING, DONATION_STATUS.FAILED];

// What an unauthenticated caller (payment callback page) may see about a donation.
const publicDonation = (d) => ({
  id: d.id, reference: d.reference, campaignId: d.campaignId, campaignTitle: d.campaignTitle, donorName: d.donorName,
  isAnonymous: d.isAnonymous, grossAmount: d.grossAmount, currency: d.currency, status: d.status, paidAt: d.paidAt, createdAt: d.createdAt,
});

const initiateDonation = async ({ campaignId, donorId, donorEmail, donorName, amount, isAnonymous, message }) => {
  const campaign = await prisma.campaign.findFirst({ where: { OR: [{ id: campaignId }, { slug: campaignId }] } });
  if (!campaign) throw httpError(404, 'Campaign not found');
  if (campaign.status !== CAMPAIGN_STATUS.ACTIVE) throw httpError(400, 'Campaign is not accepting donations');
  const min = Math.max(PLATFORM_FEES.MIN_AMOUNT_GHS, num(campaign.minimumDonation));
  if (amount < min) throw httpError(400, `Minimum donation is GHS ${min}`);
  if (amount > PLATFORM_FEES.MAX_AMOUNT_GHS) throw httpError(400, `Maximum donation is GHS ${PLATFORM_FEES.MAX_AMOUNT_GHS}`);
  const anonymous = Boolean(isAnonymous) && campaign.allowAnonymous;

  const reference = generateRef('DON');
  const { grossAmount, fee, netAmount } = calculatePlatformFee(amount, PLATFORM_FEES.PERCENTAGE);
  const gatewayName = process.env.ACTIVE_PAYMENT_GATEWAY || 'paystack';
  const donation = await prisma.donation.create({
    data: {
      id: reference, reference, campaignId: campaign.id, campaignTitle: campaign.title,
      donorId: donorId || null, donorEmail, donorName: anonymous ? 'Anonymous' : donorName, isAnonymous: anonymous,
      message: message?.trim() || null, grossAmount, platformFee: fee, netAmount, paymentGateway: gatewayName,
    },
  });
  try {
    const paymentData = await GatewayFactory.create(gatewayName).initializeTransaction({
      email: donorEmail, amount: grossAmount, reference,
      metadata: { donationId: reference, campaignId: campaign.id, campaignTitle: campaign.title },
      callbackUrl: `${process.env.FRONTEND_URL}/donate/callback?ref=${reference}`,
    });
    return { donation, paymentData };
  } catch (err) {
    await prisma.donation.update({ where: { id: reference }, data: { status: DONATION_STATUS.FAILED } });
    throw err;
  }
};

const verifyDonation = async (reference) => {
  const donation = await prisma.donation.findUnique({ where: { reference: String(reference) } });
  if (!donation) throw httpError(404, 'Donation not found');
  if (donation.status === DONATION_STATUS.SUCCESS) return { donation: publicDonation(donation), alreadyVerified: true };
  if (donation.status === DONATION_STATUS.REFUNDED) return { donation: publicDonation(donation), alreadyVerified: true };
  const result = await GatewayFactory.create(donation.paymentGateway).verifyTransaction(donation.reference);
  if (result.status === 'success') {
    const completed = await _completeDonation({ donation, gatewayResult: result });
    return { donation: publicDonation(completed), alreadyVerified: false };
  }
  const failed = await prisma.donation.update({ where: { id: donation.id }, data: { status: DONATION_STATUS.FAILED } });
  return { donation: publicDonation(failed), alreadyVerified: false };
};

const processWebhook = async ({ gatewayName, payload, signature, rawBody }) => {
  const gateway = GatewayFactory.create(gatewayName);
  if (!gateway.verifyWebhook(rawBody, signature)) throw httpError(401, 'Invalid webhook signature');
  const event = gateway.parseWebhookEvent(payload);
  logger.info(`Webhook(${gatewayName}) event: ${event.type} ref=${event.reference}`);
  if (event.type === 'payment.success' && event.reference) {
    const donation = await prisma.donation.findUnique({ where: { reference: String(event.reference) } });
    if (!donation || donation.paymentGateway !== gatewayName) return { processed: false };
    if (donation.status === DONATION_STATUS.SUCCESS) return { processed: true, reason: 'Already processed' };
    const result = await gateway.verifyTransaction(donation.reference); // never trust the webhook body alone
    if (result.status === 'success') await _completeDonation({ donation, gatewayResult: result });
    return { processed: true };
  }
  if (['transfer.success', 'transfer.failed'].includes(event.type)) await _processTransferEvent(event);
  return { processed: true };
};

const _completeDonation = async ({ donation, gatewayResult }) => {
  // Reject payments whose amount/currency don't match what we asked for
  if (Math.abs(num(gatewayResult.amount) - num(donation.grossAmount)) > 0.01 || (gatewayResult.currency && gatewayResult.currency !== donation.currency)) {
    logger.error(`Amount mismatch for ${donation.id}: expected ${donation.grossAmount} ${donation.currency}, got ${gatewayResult.amount} ${gatewayResult.currency}`);
    await prisma.donation.update({ where: { id: donation.id }, data: { status: DONATION_STATUS.FAILED } });
    await auditService.log({ action: AUDIT_ACTIONS.ADMIN_ACTION, details: { event: 'donation_amount_mismatch', donationId: donation.id, expected: num(donation.grossAmount), received: num(gatewayResult.amount) } });
    return { ...donation, status: DONATION_STATUS.FAILED };
  }

  const now = new Date();
  const outcome = await prisma.$transaction(async (tx) => {
    // Atomic claim: only one caller (webhook vs. callback verify) can move the donation to success, so money is never counted twice.
    const claim = await tx.donation.updateMany({
      where: { id: donation.id, status: { in: CLAIMABLE } },
      data: { status: DONATION_STATUS.SUCCESS, gatewayRef: String(gatewayResult.gatewayRef ?? ''), paymentMethod: gatewayResult.channel || null, paidAt: now },
    });
    if (claim.count === 0) return null;
    let campaign = await tx.campaign.update({
      where: { id: donation.campaignId },
      data: { raisedAmount: { increment: donation.netAmount }, donorCount: { increment: 1 }, platformFeeCollected: { increment: donation.platformFee }, lastDonationAt: now },
    });
    const progress = num(campaign.goalAmount) > 0 ? Math.min(100, Math.round((num(campaign.raisedAmount) / num(campaign.goalAmount)) * 100)) : 0;
    campaign = await tx.campaign.update({ where: { id: campaign.id }, data: { progressPercent: progress } });
    if (donation.donorId) await tx.user.update({ where: { id: donation.donorId }, data: { totalDonated: { increment: donation.grossAmount }, donationCount: { increment: 1 } } });
    await tx.transaction.create({
      data: { type: TRANSACTION_TYPES.DONATION, donationId: donation.id, campaignId: donation.campaignId, userId: donation.donorId, amount: donation.netAmount, fee: donation.platformFee, gross: donation.grossAmount, currency: donation.currency, gateway: donation.paymentGateway, gatewayRef: String(gatewayResult.gatewayRef ?? ''), status: 'completed' },
    });
    return { campaign, progress };
  });

  const fresh = await prisma.donation.findUnique({ where: { id: donation.id } });
  if (!outcome) return fresh; // already processed by the other path

  const { campaign, progress } = outcome;
  // Side-effects must never undo a successful payment
  try {
    await emailService.sendDonationReceipt({ donation: { ...fresh, grossAmount: num(fresh.grossAmount) }, campaign });
    await notificationService.notifyUser({ userId: campaign.ownerId, type: NOTIFICATION_TYPES.DONATION_RECEIVED, message: `${donation.isAnonymous ? 'Someone' : donation.donorName} donated GHS ${num(donation.grossAmount)} to "${campaign.title}"`, data: { campaignId: campaign.id, amount: num(donation.grossAmount) } });
    const prev = Math.round(((num(campaign.raisedAmount) - num(donation.netAmount)) / num(campaign.goalAmount)) * 100);
    const crossed = [25, 50, 75, 100].filter((m) => prev < m && progress >= m).pop();
    if (crossed) await notificationService.notifyUser({ userId: campaign.ownerId, type: NOTIFICATION_TYPES.CAMPAIGN_MILESTONE, message: `Your campaign "${campaign.title}" has reached ${crossed}% of its goal!`, data: { campaignId: campaign.id, milestone: crossed } });
    await auditService.log({ action: AUDIT_ACTIONS.DONATION_MADE, userId: donation.donorId, details: { donationId: donation.id, amount: num(donation.grossAmount) } });
  } catch (err) { logger.error('Post-donation side effects failed:', err.message); }
  return fresh;
};

// A transfer finished at the gateway: settle the campaign's pending/withdrawn balances exactly once.
const _processTransferEvent = async (event) => {
  const ref = String(event.reference || '');
  if (!ref) return;
  await prisma.$transaction(async (tx) => {
    const w = await tx.withdrawal.findFirst({ where: { OR: [{ transferCode: ref }, { reference: ref }] } });
    if (!w) return;
    const success = event.type === 'transfer.success';
    const claim = await tx.withdrawal.updateMany({ where: { id: w.id, status: 'processing' }, data: { status: success ? 'completed' : 'failed', completedAt: new Date() } });
    if (claim.count === 0) return;
    await tx.campaign.update({
      where: { id: w.campaignId },
      data: success ? { pendingWithdrawalAmount: { decrement: w.amount }, withdrawnAmount: { increment: w.amount } } : { pendingWithdrawalAmount: { decrement: w.amount } },
    });
    await tx.transaction.updateMany({ where: { withdrawalId: w.id }, data: { status: success ? 'completed' : 'failed' } });
  });
};

const getDonation = async (reference, viewer) => {
  const donation = await prisma.donation.findUnique({ where: { reference: String(reference) }, include: { campaign: { select: { ownerId: true } } } });
  if (!donation) throw httpError(404, 'Donation not found');
  const allowed = viewer && (isAdminRole(viewer.role) || viewer.id === donation.donorId || viewer.id === donation.campaign.ownerId);
  if (!allowed) throw httpError(404, 'Donation not found'); // don't reveal existence
  const { campaign, ...rest } = donation;
  return rest;
};

const getDonorWall = async (campaignIdOrSlug, limit = 50) => {
  const campaign = await prisma.campaign.findFirst({ where: { OR: [{ id: campaignIdOrSlug }, { slug: campaignIdOrSlug }] }, select: { id: true, status: true } });
  if (!campaign) throw httpError(404, 'Campaign not found');
  return prisma.donation.findMany({
    where: { campaignId: campaign.id, status: DONATION_STATUS.SUCCESS },
    orderBy: { paidAt: 'desc' }, take: Math.min(parseInt(limit) || 50, 100),
    select: { id: true, campaignId: true, donorName: true, isAnonymous: true, message: true, grossAmount: true, netAmount: true, currency: true, status: true, paidAt: true, createdAt: true },
  });
};

const listDonations = async ({ campaignId, donorId, status, page = 1, limit = 20 }) => {
  const where = {};
  if (campaignId) where.campaignId = String(campaignId);
  if (donorId) where.donorId = String(donorId);
  if (status) where.status = String(status);
  const take = Math.min(parseInt(limit) || 20, 100);
  const [donations, total] = await Promise.all([
    prisma.donation.findMany({ where, orderBy: { createdAt: 'desc' }, skip: (Math.max(1, parseInt(page)) - 1) * take, take }),
    prisma.donation.count({ where }),
  ]);
  return { donations, total };
};

const refundDonation = async ({ reference, adminId, reason }) => {
  const donation = await prisma.donation.findUnique({ where: { reference: String(reference) } });
  if (!donation) throw httpError(404, 'Donation not found');
  // Claim the donation first so two admins can't refund twice
  const claim = await prisma.donation.updateMany({ where: { id: donation.id, status: DONATION_STATUS.SUCCESS }, data: { status: DONATION_STATUS.PROCESSING } });
  if (claim.count === 0) throw httpError(400, 'Only successful donations can be refunded');
  let result;
  try {
    result = await GatewayFactory.create(donation.paymentGateway).refundTransaction({ reference: donation.reference, amount: num(donation.grossAmount) });
  } catch (err) {
    await prisma.donation.update({ where: { id: donation.id }, data: { status: DONATION_STATUS.SUCCESS } });
    throw err;
  }
  await prisma.$transaction(async (tx) => {
    await tx.donation.update({ where: { id: donation.id }, data: { status: DONATION_STATUS.REFUNDED, refundedAt: new Date(), refundReason: reason || null } });
    const c = await tx.campaign.update({ where: { id: donation.campaignId }, data: { raisedAmount: { decrement: donation.netAmount }, donorCount: { decrement: 1 }, platformFeeCollected: { decrement: donation.platformFee } } });
    await tx.campaign.update({ where: { id: c.id }, data: { progressPercent: num(c.goalAmount) > 0 ? Math.max(0, Math.min(100, Math.round((num(c.raisedAmount) / num(c.goalAmount)) * 100))) : 0 } });
    if (donation.donorId) await tx.user.update({ where: { id: donation.donorId }, data: { totalDonated: { decrement: donation.grossAmount }, donationCount: { decrement: 1 } } });
    await tx.transaction.create({ data: { type: TRANSACTION_TYPES.REFUND, donationId: donation.id, campaignId: donation.campaignId, userId: donation.donorId, amount: donation.netAmount, gross: donation.grossAmount, currency: donation.currency, gateway: donation.paymentGateway, status: 'completed' } });
  });
  await auditService.log({ action: AUDIT_ACTIONS.DONATION_REFUNDED, userId: adminId, details: { reference, reason } });
  return result;
};

module.exports = { initiateDonation, verifyDonation, processWebhook, getDonation, getDonorWall, listDonations, refundDonation };
