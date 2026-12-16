const { prisma, httpError, num } = require('../config/db');
const { CAMPAIGN_STATUS, DONATION_STATUS, WITHDRAWAL_STATUS, AUDIT_ACTIONS } = require('../config/constants');
const { formatCurrency } = require('../utils/helpers');
const auditService = require('./auditService');

const round2 = (n) => parseFloat(num(n).toFixed(2));
const toMap = (rows, key) => rows.reduce((acc, r) => { acc[r[key]] = r._count._all; return acc; }, {});

const getDashboardStats = async () => {
  const [campaignGroups, userGroups, donationAgg, totalCampaigns, totalUsers, verifiedUsers, withdrawn, pendingWithdrawals, pendingKyc, pendingCampaigns, monthlyRows] = await Promise.all([
    prisma.campaign.groupBy({ by: ['status'], _count: { _all: true } }),
    prisma.user.groupBy({ by: ['role'], _count: { _all: true } }),
    prisma.donation.aggregate({ where: { status: DONATION_STATUS.SUCCESS }, _sum: { grossAmount: true, platformFee: true }, _count: { _all: true } }),
    prisma.campaign.count(),
    prisma.user.count(),
    prisma.user.count({ where: { isEmailVerified: true } }),
    prisma.withdrawal.aggregate({ where: { status: WITHDRAWAL_STATUS.COMPLETED }, _sum: { amount: true } }),
    prisma.withdrawal.count({ where: { status: { in: [WITHDRAWAL_STATUS.PENDING, WITHDRAWAL_STATUS.UNDER_REVIEW] } } }),
    prisma.user.count({ where: { kycStatus: 'pending' } }),
    prisma.campaign.count({ where: { status: CAMPAIGN_STATUS.PENDING_REVIEW } }),
    prisma.$queryRaw`SELECT to_char(date_trunc('month', "paidAt"), 'YYYY-MM') AS key, count(*)::int AS count, COALESCE(sum("grossAmount"), 0)::float8 AS total
                     FROM "Donation" WHERE status = 'success' AND "paidAt" > now() - interval '6 months' GROUP BY 1 ORDER BY 1`,
  ]);
  const campaignsByStatus = toMap(campaignGroups, 'status');
  const usersByRole = toMap(userGroups, 'role');
  const monthlyDonations = Object.fromEntries(monthlyRows.map((r) => [r.key, { count: r.count, total: r.total }]));
  const totalRaised = num(donationAgg._sum.grossAmount);
  return {
    summary: {
      totalCampaigns, activeCampaigns: campaignsByStatus[CAMPAIGN_STATUS.ACTIVE] || 0,
      totalDonations: donationAgg._count._all, totalRaised: round2(totalRaised),
      totalRaisedFormatted: formatCurrency(totalRaised), platformFees: round2(donationAgg._sum.platformFee),
      totalWithdrawn: round2(withdrawn._sum.amount), totalUsers, verifiedUsers,
    },
    pending: { campaigns: pendingCampaigns, withdrawals: pendingWithdrawals, kyc: pendingKyc },
    campaignsByStatus, usersByRole, monthlyDonations,
  };
};

const getOwnerDashboard = async (userId) => {
  const [campaigns, withdrawals] = await Promise.all([
    prisma.campaign.findMany({ where: { ownerId: userId }, orderBy: { createdAt: 'desc' } }),
    prisma.withdrawal.findMany({ where: { requestedBy: userId }, select: { amount: true, status: true } }),
  ]);
  const ids = campaigns.map((c) => c.id);
  const donationWhere = { campaignId: { in: ids }, status: DONATION_STATUS.SUCCESS };
  const [recent, donationCount] = await Promise.all([
    prisma.donation.findMany({ where: donationWhere, orderBy: { paidAt: 'desc' }, take: 10 }),
    prisma.donation.count({ where: donationWhere }),
  ]);
  const totalRaised = campaigns.reduce((s, c) => s + num(c.raisedAmount), 0);
  const totalWithdrawn = withdrawals.filter((w) => w.status === WITHDRAWAL_STATUS.COMPLETED).reduce((s, w) => s + num(w.amount), 0);
  const pendingWithdrawalAmt = campaigns.reduce((s, c) => s + num(c.pendingWithdrawalAmount), 0);
  const count = (st) => campaigns.filter((c) => c.status === st).length;
  return {
    campaigns: { total: campaigns.length, active: count(CAMPAIGN_STATUS.ACTIVE), pending: count(CAMPAIGN_STATUS.PENDING_REVIEW), completed: count(CAMPAIGN_STATUS.COMPLETED), list: campaigns },
    financials: {
      totalRaised: round2(totalRaised), totalWithdrawn: round2(totalWithdrawn),
      availableBalance: round2(Math.max(0, totalRaised - num(campaigns.reduce((s, c) => s + num(c.withdrawnAmount), 0)) - pendingWithdrawalAmt)),
      pendingWithdrawals: withdrawals.filter((w) => [WITHDRAWAL_STATUS.PENDING, WITHDRAWAL_STATUS.UNDER_REVIEW].includes(w.status)).length,
    },
    donations: { total: donationCount, recent },
  };
};

const REPORT_LIMIT = 5000;
const generateReport = async ({ type, startDate, endDate, adminId }) => {
  const start = new Date(startDate); const end = new Date(endDate);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) throw httpError(400, 'Invalid date range');
  const range = { gte: start, lte: end };
  let data = {};
  if (type === 'donations') {
    const items = await prisma.donation.findMany({ where: { createdAt: range }, orderBy: { createdAt: 'desc' }, take: REPORT_LIMIT });
    const ok = items.filter((d) => d.status === DONATION_STATUS.SUCCESS);
    data = { total: items.length, successful: ok.length, totalAmount: round2(ok.reduce((s, d) => s + num(d.grossAmount), 0)), items };
  } else if (type === 'campaigns') {
    const items = await prisma.campaign.findMany({ where: { createdAt: range }, orderBy: { createdAt: 'desc' }, take: REPORT_LIMIT });
    data = { total: items.length, totalGoal: round2(items.reduce((s, c) => s + num(c.goalAmount), 0)), totalRaised: round2(items.reduce((s, c) => s + num(c.raisedAmount), 0)), items };
  } else if (type === 'withdrawals') {
    const items = await prisma.withdrawal.findMany({ where: { createdAt: range }, orderBy: { createdAt: 'desc' }, take: REPORT_LIMIT });
    const done = items.filter((w) => w.status === WITHDRAWAL_STATUS.COMPLETED);
    data = { total: items.length, completed: done.length, totalAmount: round2(done.reduce((s, w) => s + num(w.amount), 0)), items };
  } else throw httpError(400, 'type must be donations, campaigns or withdrawals');
  await auditService.log({ action: AUDIT_ACTIONS.ADMIN_ACTION, userId: adminId, details: { action: 'generate_report', type, startDate, endDate } });
  return data;
};

const getAuditLogs = async ({ userId, action, page = 1, limit = 50 }) => {
  const where = {};
  if (userId) where.userId = String(userId);
  if (action) where.action = String(action);
  const take = Math.min(parseInt(limit) || 50, 100);
  const [logs, total] = await Promise.all([
    prisma.auditLog.findMany({ where, orderBy: { createdAt: 'desc' }, skip: (Math.max(1, parseInt(page) || 1) - 1) * take, take }),
    prisma.auditLog.count({ where }),
  ]);
  return { logs, total };
};

const getSettings = async () => {
  const row = await prisma.setting.findUnique({ where: { key: 'platform' } });
  return row ? { ...row.value, updatedAt: row.updatedAt, updatedBy: row.updatedBy } : {};
};

const ALLOWED_SETTINGS = ['platformFeePercent', 'maintenanceMode', 'allowNewCampaigns', 'allowDonations', 'contactEmail', 'supportPhone', 'activeGateway', 'executives'];
const updateSettings = async ({ adminId, settings }) => {
  const filtered = Object.fromEntries(Object.entries(settings).filter(([k]) => ALLOWED_SETTINGS.includes(k)));
  if (filtered.executives !== undefined && !Array.isArray(filtered.executives)) throw httpError(400, 'executives must be a list');
  const existing = await prisma.setting.findUnique({ where: { key: 'platform' } });
  const value = { ...(existing?.value || {}), ...filtered };
  await prisma.setting.upsert({ where: { key: 'platform' }, create: { key: 'platform', value, updatedBy: adminId }, update: { value, updatedBy: adminId } });
  await auditService.log({ action: AUDIT_ACTIONS.SETTINGS_UPDATED, userId: adminId, details: { fields: Object.keys(filtered) } });
  return getSettings();
};

// Public stats (landing page)
const getPublicStats = async () => {
  const [activeCampaigns, totalCampaigns, totalUsers, donations, campaignAgg] = await Promise.all([
    prisma.campaign.count({ where: { status: CAMPAIGN_STATUS.ACTIVE } }),
    prisma.campaign.count({ where: { status: { in: [CAMPAIGN_STATUS.ACTIVE, CAMPAIGN_STATUS.PAUSED, CAMPAIGN_STATUS.COMPLETED, CAMPAIGN_STATUS.EXPIRED] } } }),
    prisma.user.count(),
    prisma.donation.aggregate({ where: { status: DONATION_STATUS.SUCCESS }, _sum: { grossAmount: true }, _count: { _all: true } }),
    prisma.campaign.aggregate({ _sum: { raisedAmount: true, donorCount: true } }),
  ]);
  return {
    activeCampaigns, totalCampaigns, totalUsers, totalDonations: donations._count._all,
    totalDonors: campaignAgg._sum.donorCount || 0,
    totalRaised: round2(Math.max(num(campaignAgg._sum.raisedAmount), num(donations._sum.grossAmount))),
  };
};

const getPublicExecutives = async () => {
  const settings = await getSettings();
  const executives = Array.isArray(settings.executives) ? settings.executives : [];
  return [...executives].sort((a, b) => (a.order || 0) - (b.order || 0));
};

module.exports = { getDashboardStats, getOwnerDashboard, generateReport, getAuditLogs, getSettings, updateSettings, getPublicStats, getPublicExecutives };
