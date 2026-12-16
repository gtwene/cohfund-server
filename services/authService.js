const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { prisma, httpError, isUniqueViolation } = require('../config/db');
const { ROLES, TOKEN_EXPIRY, AUDIT_ACTIONS } = require('../config/constants');
const { generateSecureToken, hashToken } = require('../utils/encryption');
const { sanitizeUser } = require('../utils/helpers');
const emailService = require('./emailService');
const auditService = require('./auditService');

const SALT_ROUNDS = 12;
// Compared against when the email is unknown so response time doesn't reveal which emails exist.
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', SALT_ROUNDS);

const register = async ({ email, password, firstName, lastName, phone }) => {
  email = email.toLowerCase().trim();
  const hashedPassword = await bcrypt.hash(password, SALT_ROUNDS);
  const verifyToken = generateSecureToken(32);
  let user;
  try {
    user = await prisma.user.create({
      data: {
        email, password: hashedPassword,
        firstName: firstName.trim(), lastName: lastName.trim(), fullName: `${firstName.trim()} ${lastName.trim()}`,
        phone: phone?.trim() || null,
        role: ROLES.DONOR, // never taken from client input; admins promote users explicitly
        verifyTokenHash: hashToken(verifyToken),
        verifyTokenExpiry: new Date(Date.now() + TOKEN_EXPIRY.EMAIL_VERIFY),
      },
    });
  } catch (err) {
    if (isUniqueViolation(err)) throw httpError(409, 'Email already registered');
    throw err;
  }
  await emailService.sendVerificationEmail({ email, firstName, token: verifyToken });
  await auditService.log({ action: AUDIT_ACTIONS.USER_REGISTERED, userId: user.id, details: { email } });
  return sanitizeUser(user);
};

const generateTokenPair = (user) => {
  const tv = user.tokenVersion || 0;
  const accessToken = jwt.sign({ uid: user.id, email: user.email, role: user.role, tv }, process.env.JWT_SECRET, { expiresIn: process.env.JWT_EXPIRES_IN || '1h', issuer: 'cohfund-api', audience: 'cohfund-client', algorithm: 'HS256' });
  const refreshToken = jwt.sign({ uid: user.id, tv }, process.env.JWT_REFRESH_SECRET, { expiresIn: process.env.JWT_REFRESH_EXPIRES_IN || '30d', algorithm: 'HS256' });
  return { accessToken, refreshToken };
};

const login = async ({ email, password, ipAddress, userAgent }) => {
  email = email.toLowerCase().trim();
  const user = await prisma.user.findUnique({ where: { email } });
  const isMatch = await bcrypt.compare(password, user?.password || DUMMY_HASH);
  if (!user || !isMatch) throw httpError(401, 'Invalid credentials');
  if (user.isSuspended) throw httpError(403, 'Account suspended. Contact support.');
  if (!user.isActive) throw httpError(403, 'Account deactivated');
  const tokens = generateTokenPair(user);
  await prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
  await auditService.log({ action: AUDIT_ACTIONS.USER_LOGIN, userId: user.id, ipAddress, userAgent });
  return { user: sanitizeUser(user), ...tokens };
};

const refreshTokens = async (refreshToken) => {
  try {
    const decoded = jwt.verify(refreshToken, process.env.JWT_REFRESH_SECRET, { algorithms: ['HS256'] });
    const user = await prisma.user.findUnique({ where: { id: decoded.uid } });
    if (!user) throw new Error('User not found');
    if (user.isSuspended || !user.isActive) throw new Error('Account inactive');
    if ((decoded.tv || 0) !== user.tokenVersion) throw new Error('Token revoked');
    return generateTokenPair(user);
  } catch (err) { throw httpError(401, 'Invalid or expired refresh token'); }
};

const verifyEmail = async (token) => {
  const user = await prisma.user.findUnique({ where: { verifyTokenHash: hashToken(String(token)) } });
  if (!user) throw httpError(400, 'Invalid or expired verification token');
  if (!user.verifyTokenExpiry || user.verifyTokenExpiry.getTime() < Date.now()) throw httpError(400, 'Verification token expired');
  await prisma.user.update({ where: { id: user.id }, data: { isEmailVerified: true, verifyTokenHash: null, verifyTokenExpiry: null } });
  await emailService.sendWelcomeEmail({ email: user.email, firstName: user.firstName });
  return true;
};

const forgotPassword = async (email) => {
  email = email.toLowerCase().trim();
  const user = await prisma.user.findUnique({ where: { email } });
  if (!user) return true;
  const resetToken = generateSecureToken(32);
  await prisma.user.update({ where: { id: user.id }, data: { resetTokenHash: hashToken(resetToken), resetTokenExpiry: new Date(Date.now() + TOKEN_EXPIRY.PASSWORD_RESET) } });
  await emailService.sendPasswordResetEmail({ email: user.email, firstName: user.firstName, token: resetToken });
  return true;
};

const resetPassword = async ({ token, newPassword }) => {
  const user = await prisma.user.findUnique({ where: { resetTokenHash: hashToken(String(token)) } });
  if (!user) throw httpError(400, 'Invalid or expired reset token');
  if (!user.resetTokenExpiry || user.resetTokenExpiry.getTime() < Date.now()) throw httpError(400, 'Reset token expired');
  const hashedPassword = await bcrypt.hash(newPassword, SALT_ROUNDS);
  // tokenVersion++ signs the user out everywhere (old access/refresh tokens stop working)
  await prisma.user.update({ where: { id: user.id }, data: { password: hashedPassword, resetTokenHash: null, resetTokenExpiry: null, tokenVersion: { increment: 1 } } });
  await emailService.sendPasswordChangedEmail({ email: user.email, firstName: user.firstName });
  return true;
};

const changePassword = async ({ userId, currentPassword, newPassword }) => {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user) throw httpError(404, 'User not found');
  if (!(await bcrypt.compare(currentPassword, user.password))) throw httpError(400, 'Current password is incorrect');
  const hashedPassword = await bcrypt.hash(newPassword, SALT_ROUNDS);
  await prisma.user.update({ where: { id: userId }, data: { password: hashedPassword, tokenVersion: { increment: 1 } } });
  await emailService.sendPasswordChangedEmail({ email: user.email, firstName: user.firstName });
  return true;
};

const resendVerification = async (email) => {
  email = email.toLowerCase().trim();
  const user = await prisma.user.findUnique({ where: { email } });
  if (!user || user.isEmailVerified) return true; // same response either way: no account enumeration
  const verifyToken = generateSecureToken(32);
  await prisma.user.update({ where: { id: user.id }, data: { verifyTokenHash: hashToken(verifyToken), verifyTokenExpiry: new Date(Date.now() + TOKEN_EXPIRY.EMAIL_VERIFY) } });
  await emailService.sendVerificationEmail({ email: user.email, firstName: user.firstName, token: verifyToken });
  return true;
};

module.exports = { register, login, refreshTokens, verifyEmail, forgotPassword, resetPassword, changePassword, resendVerification, generateTokenPair };
