const cron = require('node-cron');
const { prisma } = require('../config/db');
const { CAMPAIGN_STATUS } = require('../config/constants');
const logger = require('../utils/logger');

// Expire overdue campaigns every hour
cron.schedule('0 * * * *', async () => {
  try {
    const res = await prisma.campaign.updateMany({
      where: { status: CAMPAIGN_STATUS.ACTIVE, expiresAt: { lte: new Date() } },
      data: { status: CAMPAIGN_STATUS.EXPIRED },
    });
    if (res.count) logger.info(`Expired ${res.count} campaign(s)`);
  } catch (err) { logger.error('Campaign expiry job failed:', err.message); }
}, { timezone: 'Africa/Accra' });

// Daily stats log at midnight Ghana time
cron.schedule('0 0 * * *', async () => {
  try {
    const stats = await require('../services/adminService').getDashboardStats();
    logger.info('Daily summary:', JSON.stringify(stats.summary));
  } catch (err) { logger.error('Daily summary job failed:', err.message); }
}, { timezone: 'Africa/Accra' });

// Housekeeping: purge expired verification / reset tokens and old read notifications
cron.schedule('30 3 * * *', async () => {
  try {
    const now = new Date();
    await prisma.user.updateMany({ where: { verifyTokenExpiry: { lt: now } }, data: { verifyTokenHash: null, verifyTokenExpiry: null } });
    await prisma.user.updateMany({ where: { resetTokenExpiry: { lt: now } }, data: { resetTokenHash: null, resetTokenExpiry: null } });
    await prisma.notification.deleteMany({ where: { isRead: true, createdAt: { lt: new Date(Date.now() - 90 * 864e5) } } });
  } catch (err) { logger.error('Housekeeping job failed:', err.message); }
}, { timezone: 'Africa/Accra' });

logger.info('✅ Background jobs scheduled');
module.exports = {};
