const { prisma } = require('../config/db');
const { ROLES } = require('../config/constants');

const notifyUser = async ({ userId, type, message, data = {} }) => {
  if (!userId) return;
  await prisma.notification.create({ data: { userId, type, message, data } });
};

const notifyAdmins = async ({ type, message, data = {} }) => {
  const admins = await prisma.user.findMany({ where: { role: { in: [ROLES.ADMIN, ROLES.SUPER_ADMIN] } }, select: { id: true } });
  if (!admins.length) return;
  await prisma.notification.createMany({ data: admins.map((a) => ({ userId: a.id, type, message, data })) });
};

const notifyDonors = async ({ campaignId, type, message, data = {} }) => {
  const rows = await prisma.donation.findMany({
    where: { campaignId, status: 'success', donorId: { not: null } }, select: { donorId: true }, distinct: ['donorId'],
  });
  if (!rows.length) return;
  await prisma.notification.createMany({ data: rows.map((r) => ({ userId: r.donorId, type, message, data })) });
};

module.exports = { notifyUser, notifyAdmins, notifyDonors };
