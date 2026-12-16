const jwt = require('jsonwebtoken');
const { prisma } = require('../config/db');
const { ROLES } = require('../config/constants');
const { sendUnauthorized, sendForbidden } = require('../utils/response');
const logger = require('../utils/logger');

const authenticate = async (req, res, next) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader?.startsWith('Bearer ')) return sendUnauthorized(res, 'No token provided');
    const token = authHeader.split(' ')[1];
    const decoded = jwt.verify(token, process.env.JWT_SECRET, { issuer: 'cohfund-api', audience: 'cohfund-client', algorithms: ['HS256'] });
    const user = await prisma.user.findUnique({ where: { id: decoded.uid }, select: { id: true, email: true, role: true, isEmailVerified: true, isActive: true, isSuspended: true, tokenVersion: true } });
    if (!user) return sendUnauthorized(res, 'User not found');
    if ((decoded.tv || 0) !== user.tokenVersion) return sendUnauthorized(res, 'Session expired. Please sign in again.');
    if (!user.isActive || user.isSuspended) return sendForbidden(res, 'Account inactive or suspended');
    req.user = { id: user.id, email: user.email, role: user.role, isEmailVerified: user.isEmailVerified };
    next();
  } catch (err) {
    if (err.name === 'TokenExpiredError') return sendUnauthorized(res, 'Token expired');
    if (err.name === 'JsonWebTokenError') return sendUnauthorized(res, 'Invalid token');
    logger.error('Auth middleware error:', err.message);
    return sendUnauthorized(res, 'Authentication failed');
  }
};

const optionalAuth = async (req, res, next) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader?.startsWith('Bearer ')) return next();
    const token = authHeader.split(' ')[1];
    const decoded = jwt.verify(token, process.env.JWT_SECRET, { issuer: 'cohfund-api', audience: 'cohfund-client', algorithms: ['HS256'] });
    const user = await prisma.user.findUnique({ where: { id: decoded.uid }, select: { id: true, email: true, role: true, isEmailVerified: true, isActive: true, isSuspended: true, tokenVersion: true } });
    if (user && user.isActive && !user.isSuspended && (decoded.tv || 0) === user.tokenVersion) {
      req.user = { id: user.id, email: user.email, role: user.role, isEmailVerified: user.isEmailVerified };
    }
  } catch { /* silently ignore */ }
  next();
};

const requireRole = (...allowedRoles) => (req, res, next) => {
  if (!req.user) return sendUnauthorized(res);
  if (!allowedRoles.includes(req.user.role)) return sendForbidden(res, 'Insufficient permissions');
  next();
};

const requireEmailVerified = (req, res, next) => {
  if (!req.user?.isEmailVerified) return sendForbidden(res, 'Please verify your email first');
  next();
};

const requireAdmin = requireRole(ROLES.ADMIN, ROLES.SUPER_ADMIN);
const requireSuperAdmin = requireRole(ROLES.SUPER_ADMIN);
const requireOwnerOrAdmin = (req, res, next) => {
  if (!req.user) return sendUnauthorized(res);
  const isAdmin = [ROLES.ADMIN, ROLES.SUPER_ADMIN].includes(req.user.role);
  const isOwner = req.params.userId === req.user.id;
  if (!isAdmin && !isOwner) return sendForbidden(res);
  next();
};

module.exports = { authenticate, optionalAuth, requireRole, requireAdmin, requireSuperAdmin, requireOwnerOrAdmin, requireEmailVerified };
