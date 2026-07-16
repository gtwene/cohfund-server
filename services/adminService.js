const { getDb, COLLECTIONS, Timestamp } = require('../config/firebase');
const { CAMPAIGN_STATUS, DONATION_STATUS, WITHDRAWAL_STATUS, AUDIT_ACTIONS } = require('../config/constants');
const { formatCurrency } = require('../utils/helpers');
const auditService = require('./auditService');
const logger = require('../utils/logger');

const getDashboardStats = async () => {
  const db = getDb();
  const [campaignsSnap, donationsSnap, usersSnap, withdrawalsSnap] = await Promise.all([
    db.collection(COLLECTIONS.CAMPAIGNS).get(),
    db.collection(COLLECTIONS.DONATIONS).where('status', '==', DONATION_STATUS.SUCCESS).get(),
    db.collection(COLLECTIONS.USERS).get(),
    db.collection(COLLECTIONS.WITHDRAWALS).get(),
  ]);
  const campaigns = campaignsSnap.docs.map((d) => d.data());
  const donations = donationsSnap.docs.map((d) => d.data());
  const users = usersSnap.docs.map((d) => d.data());
  const withdrawals = withdrawalsSnap.docs.map((d) => d.data());
  const totalRaised = donations.reduce((s, d) => s + d.grossAmount, 0);
  const totalFees = donations.reduce((s, d) => s + d.platformFee, 0);
  const totalWithdrawn = withdrawals.filter((w) => w.status === WITHDRAWAL_STATUS.COMPLETED).reduce((s, w) => s + w.amount, 0);
  const campaignsByStatus = campaigns.reduce((acc, c) => { acc[c.status] = (acc[c.status] || 0) + 1; return acc; }, {});
  const usersByRole = users.reduce((acc, u) => { acc[u.role] = (acc[u.role] || 0) + 1; return acc; }, {});
  const sixMonthsAgo = Date.now() - 6 * 30 * 24 * 60 * 60 * 1000;
  const monthlyDonations = donations.filter((d) => d.paidAt?.toMillis?.() > sixMonthsAgo).reduce((acc, d) => {
    const date = d.paidAt?.toDate?.() || new Date(d.paidAt);
    const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
    if (!acc[key]) acc[key] = { count: 0, total: 0 };
    acc[key].count++; acc[key].total += d.grossAmount || 0;
    return acc;
  }, {});
  return {
    summary: {
      totalCampaigns: campaigns.length, activeCampaigns: campaignsByStatus[CAMPAIGN_STATUS.ACTIVE] || 0,
      totalDonations: donations.length, totalRaised: parseFloat(totalRaised.toFixed(2)),
      totalRaisedFormatted: formatCurrency(totalRaised), platformFees: parseFloat(totalFees.toFixed(2)),
      totalWithdrawn: parseFloat(totalWithdrawn.toFixed(2)), totalUsers: users.length,
      verifiedUsers: users.filter((u) => u.isEmailVerified).length,
    },
    pending: {
      campaigns: campaigns.filter((c) => c.status === CAMPAIGN_STATUS.PENDING_REVIEW).length,
      withdrawals: withdrawals.filter((w) => [WITHDRAWAL_STATUS.PENDING, WITHDRAWAL_STATUS.UNDER_REVIEW].includes(w.status)).length,
      kyc: users.filter((u) => u.kycStatus === 'pending').length,
    },
    campaignsByStatus, usersByRole, monthlyDonations,
  };
};

const getOwnerDashboard = async (userId) => {
  const db = getDb();
  const [campaignsSnap, withdrawalsSnap] = await Promise.all([
    db.collection(COLLECTIONS.CAMPAIGNS).where('ownerId', '==', userId).get(),
    db.collection(COLLECTIONS.WITHDRAWALS).where('requestedBy', '==', userId).get(),
  ]);
  const campaigns = campaignsSnap.docs.map((d) => d.data());
  const campaignIds = new Set(campaigns.map((c) => c.id));
  const withdrawals = withdrawalsSnap.docs.map((d) => d.data());
  const donationsSnap = await db.collection(COLLECTIONS.DONATIONS).where('status', '==', DONATION_STATUS.SUCCESS).get();
  const donations = donationsSnap.docs.map((d) => d.data()).filter((d) => campaignIds.has(d.campaignId));
  const totalRaised = campaigns.reduce((s, c) => s + c.raisedAmount, 0);
  const totalWithdrawn = withdrawals.filter((w) => w.status === WITHDRAWAL_STATUS.COMPLETED).reduce((s, w) => s + w.amount, 0);
  const pendingWithdrawalAmt = campaigns.reduce((s, c) => s + c.pendingWithdrawalAmount, 0);
  return {
    campaigns: { total: campaigns.length, active: campaigns.filter((c) => c.status === CAMPAIGN_STATUS.ACTIVE).length, pending: campaigns.filter((c) => c.status === CAMPAIGN_STATUS.PENDING_REVIEW).length, completed: campaigns.filter((c) => c.status === CAMPAIGN_STATUS.COMPLETED).length, list: campaigns },
    financials: { totalRaised: parseFloat(totalRaised.toFixed(2)), totalWithdrawn: parseFloat(totalWithdrawn.toFixed(2)), availableBalance: parseFloat(Math.max(0, totalRaised - totalWithdrawn - pendingWithdrawalAmt).toFixed(2)), pendingWithdrawals: withdrawals.filter((w) => [WITHDRAWAL_STATUS.PENDING, WITHDRAWAL_STATUS.UNDER_REVIEW].includes(w.status)).length },
    donations: { total: donations.length, recent: donations.sort((a, b) => (b.paidAt?.toMillis?.() || 0) - (a.paidAt?.toMillis?.() || 0)).slice(0, 10) },
  };
};

const generateReport = async ({ type, startDate, endDate, adminId }) => {
  const db = getDb();
  const start = Timestamp.fromDate(new Date(startDate));
  const end = Timestamp.fromDate(new Date(endDate));
  let data = {};
  if (type === 'donations') {
    const snap = await db.collection(COLLECTIONS.DONATIONS).where('createdAt', '>=', start).where('createdAt', '<=', end).get();
    const items = snap.docs.map((d) => d.data());
    data = { total: items.length, successful: items.filter((d) => d.status === DONATION_STATUS.SUCCESS).length, totalAmount: items.filter((d) => d.status === DONATION_STATUS.SUCCESS).reduce((s, d) => s + d.grossAmount, 0), items };
  } else if (type === 'campaigns') {
    const snap = await db.collection(COLLECTIONS.CAMPAIGNS).where('createdAt', '>=', start).where('createdAt', '<=', end).get();
    const items = snap.docs.map((d) => d.data());
    data = { total: items.length, totalGoal: items.reduce((s, c) => s + c.goalAmount, 0), totalRaised: items.reduce((s, c) => s + c.raisedAmount, 0), items };
  } else if (type === 'withdrawals') {
    const snap = await db.collection(COLLECTIONS.WITHDRAWALS).where('createdAt', '>=', start).where('createdAt', '<=', end).get();
    const items = snap.docs.map((d) => d.data());
    data = { total: items.length, completed: items.filter((w) => w.status === WITHDRAWAL_STATUS.COMPLETED).length, totalAmount: items.filter((w) => w.status === WITHDRAWAL_STATUS.COMPLETED).reduce((s, w) => s + w.amount, 0), items };
  }
  await auditService.log({ action: AUDIT_ACTIONS.ADMIN_ACTION, userId: adminId, details: { action: 'generate_report', type, startDate, endDate } });
  return data;
};

const getAuditLogs = async ({ userId, action, page = 1, limit = 50 }) => {
  const db = getDb();
  let query = db.collection(COLLECTIONS.AUDIT_LOGS).orderBy('createdAt', 'desc');
  if (userId) query = query.where('userId', '==', userId);
  if (action) query = query.where('action', '==', action);
  const snap = await query.get();
  const all = snap.docs.map((d) => d.data());
  const offset = (page - 1) * limit;
  return { logs: all.slice(offset, offset + parseInt(limit)), total: all.length };
};

const getSettings = async () => {
  const db = getDb();
  const doc = await db.collection(COLLECTIONS.SETTINGS).doc('platform').get();
  return doc.exists ? doc.data() : {};
};

const updateSettings = async ({ adminId, settings }) => {
  const db = getDb();
  const allowed = ['platformFeePercent', 'maintenanceMode', 'allowNewCampaigns', 'allowDonations', 'contactEmail', 'supportPhone', 'activeGateway', 'executives'];
  const filtered = Object.fromEntries(Object.entries(settings).filter(([k]) => allowed.includes(k)));
  await db.collection(COLLECTIONS.SETTINGS).doc('platform').set({ ...filtered, updatedAt: Timestamp.now(), updatedBy: adminId }, { merge: true });
  await auditService.log({ action: AUDIT_ACTIONS.SETTINGS_UPDATED, userId: adminId, details: filtered });
  return getSettings();
};

module.exports = { getDashboardStats, getOwnerDashboard, generateReport, getAuditLogs, getSettings, updateSettings };