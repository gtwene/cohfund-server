const { v4: uuidv4 } = require('uuid');
const { getDb, COLLECTIONS, Timestamp } = require('../config/firebase');
const logger = require('../utils/logger');
const log = async ({ action, userId = null, ipAddress = null, userAgent = null, details = {} }) => {
  try {
    const db = getDb();
    const id = uuidv4();
    await db.collection(COLLECTIONS.AUDIT_LOGS).doc(id).set({ id, action, userId, ipAddress, userAgent, details, createdAt: Timestamp.now() });
  } catch (err) { logger.error('Audit log failed:', err.message); }
};
module.exports = { log };
