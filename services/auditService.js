const { prisma } = require('../config/db');
const logger = require('../utils/logger');

const log = async ({ action, userId = null, ipAddress = null, userAgent = null, details = {} }) => {
  try {
    await prisma.auditLog.create({ data: { action, userId, ipAddress, userAgent: userAgent?.slice(0, 300) || null, details } });
  } catch (err) { logger.error('Audit log failed:', err.message); }
};
module.exports = { log };
