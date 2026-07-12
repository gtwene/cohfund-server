const cron = require('node-cron');
const { getDb, COLLECTIONS, Timestamp } = require('../config/firebase');
const { CAMPAIGN_STATUS } = require('../config/constants');
const logger = require('../utils/logger');

// Expire overdue campaigns every hour
cron.schedule('0 * * * *', async () => {
  try {
    const db = getDb();
    const now = Timestamp.now();
    const snap = await db.collection(COLLECTIONS.CAMPAIGNS).where('status', '==', CAMPAIGN_STATUS.ACTIVE).where('expiresAt', '<=', now).get();
    if (snap.empty) return;
    const batch = db.batch();
    snap.docs.forEach((doc) => batch.update(doc.ref, { status: CAMPAIGN_STATUS.EXPIRED, updatedAt: now }));
    await batch.commit();
    logger.info(`Expired ${snap.size} campaign(s)`);
  } catch (err) { logger.error('Campaign expiry job failed:', err.message); }
}, { timezone: 'Africa/Accra' });

// Daily stats log at midnight Ghana time
cron.schedule('0 0 * * *', async () => {
  try {
    const adminService = require('../services/adminService');
    const stats = await adminService.getDashboardStats();
    logger.info('Daily summary:', JSON.stringify(stats.summary));
  } catch (err) { logger.error('Daily summary job failed:', err.message); }
}, { timezone: 'Africa/Accra' });

logger.info('✅ Background jobs scheduled');
module.exports = {};
