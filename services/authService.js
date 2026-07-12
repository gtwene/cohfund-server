const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { v4: uuidv4 } = require('uuid');
const { getDb, COLLECTIONS, Timestamp } = require('../config/firebase');
const { ROLES, TOKEN_EXPIRY, AUDIT_ACTIONS } = require('../config/constants');
const { generateSecureToken, hashToken } = require('../utils/encryption');
const { sanitizeUser } = require('../utils/helpers');
const emailService = require('./emailService');
const auditService = require('./auditService');

const SALT_ROUNDS = 12;

const register = async ({ email, password, firstName, lastName, phone, role = ROLES.DONOR }) => {
  const db = getDb();
  email = email.toLowerCase().trim();
  const existing = await db.collection(COLLECTIONS.USERS).where('email', '==', email).limit(1).get();
  if (!existing.empty) throw Object.assign(new Error('Email already registered'), { code: 409 });
  const hashedPassword = await bcrypt.hash(password, SALT_ROUNDS);
  const verifyToken = generateSecureToken(32);
  const verifyTokenHash = hashToken(verifyToken);
  const userId = uuidv4();
  const now = Timestamp.now();
  const userData = {
    id: userId, email, password: hashedPassword,
    firstName: firstName.trim(), lastName: lastName.trim(), fullName: `${firstName.trim()} ${lastName.trim()}`,
    phone: phone?.trim() || null, role, isActive: true, isEmailVerified: false, isSuspended: false,
    kycStatus: 'not_submitted', verifyTokenHash,
    verifyTokenExpiry: Timestamp.fromMillis(Date.now() + TOKEN_EXPIRY.EMAIL_VERIFY),
    resetToken: null, resetTokenExpiry: null, totalDonated: 0, donationCount: 0,
    profileImage: null, bio: null, isAnonymous: false,
    notificationPreferences: { email: true, push: true, sms: false },
    createdAt: now, updatedAt: now, lastLoginAt: null,
  };
  await db.collection(COLLECTIONS.USERS).doc(userId).set(userData);
  await emailService.sendVerificationEmail({ email, firstName, token: verifyToken });
  await auditService.log({ action: AUDIT_ACTIONS.USER_REGISTERED, userId, details: { email, role } });
  return sanitizeUser(userData);
};

const login = async ({ email, password, ipAddress, userAgent }) => {
  const db = getDb();
  email = email.toLowerCase().trim();
  const snap = await db.collection(COLLECTIONS.USERS).where('email', '==', email).limit(1).get();
  if (snap.empty) throw Object.assign(new Error('Invalid credentials'), { code: 401 });
  const userDoc = snap.docs[0];
  const user = userDoc.data();
  if (user.isSuspended) throw Object.assign(new Error('Account suspended. Contact support.'), { code: 403 });
  if (!user.isActive) throw Object.assign(new Error('Account deactivated'), { code: 403 });
  const isMatch = await bcrypt.compare(password, user.password);
  if (!isMatch) throw Object.assign(new Error('Invalid credentials'), { code: 401 });
  const tokens = generateTokenPair(user);
  await userDoc.ref.update({ lastLoginAt: Timestamp.now(), updatedAt: Timestamp.now() });
  await auditService.log({ action: AUDIT_ACTIONS.USER_LOGIN, userId: user.id, ipAddress, userAgent });
  return { user: sanitizeUser(user), ...tokens };
};

const generateTokenPair = (user) => {
  const payload = { uid: user.id, email: user.email, role: user.role };
  const accessToken = jwt.sign(payload, process.env.JWT_SECRET, { expiresIn: process.env.JWT_EXPIRES_IN || '7d', issuer: 'cohfund-api', audience: 'cohfund-client' });
  const refreshToken = jwt.sign({ uid: user.id }, process.env.JWT_REFRESH_SECRET, { expiresIn: process.env.JWT_REFRESH_EXPIRES_IN || '30d' });
  return { accessToken, refreshToken };
};

const refreshTokens = async (refreshToken) => {
  try {
    const decoded = jwt.verify(refreshToken, process.env.JWT_REFRESH_SECRET);
    const db = getDb();
    const userDoc = await db.collection(COLLECTIONS.USERS).doc(decoded.uid).get();
    if (!userDoc.exists) throw new Error('User not found');
    const user = userDoc.data();
    if (user.isSuspended || !user.isActive) throw new Error('Account inactive');
    return generateTokenPair(user);
  } catch (err) { throw Object.assign(new Error('Invalid or expired refresh token'), { code: 401 }); }
};

const verifyEmail = async (token) => {
  const db = getDb();
  const tokenHash = hashToken(token);
  const snap = await db.collection(COLLECTIONS.USERS).where('verifyTokenHash', '==', tokenHash).limit(1).get();
  if (snap.empty) throw Object.assign(new Error('Invalid or expired verification token'), { code: 400 });
  const userDoc = snap.docs[0];
  const user = userDoc.data();
  if (user.verifyTokenExpiry.toMillis() < Date.now()) throw Object.assign(new Error('Verification token expired'), { code: 400 });
  await userDoc.ref.update({ isEmailVerified: true, verifyTokenHash: null, verifyTokenExpiry: null, updatedAt: Timestamp.now() });
  await emailService.sendWelcomeEmail({ email: user.email, firstName: user.firstName });
  return true;
};

const forgotPassword = async (email) => {
  const db = getDb();
  email = email.toLowerCase().trim();
  const snap = await db.collection(COLLECTIONS.USERS).where('email', '==', email).limit(1).get();
  if (snap.empty) return true;
  const user = snap.docs[0].data();
  const resetToken = generateSecureToken(32);
  const resetTokenHash = hashToken(resetToken);
  await snap.docs[0].ref.update({ resetToken: resetTokenHash, resetTokenExpiry: Timestamp.fromMillis(Date.now() + TOKEN_EXPIRY.PASSWORD_RESET), updatedAt: Timestamp.now() });
  await emailService.sendPasswordResetEmail({ email: user.email, firstName: user.firstName, token: resetToken });
  return true;
};

const resetPassword = async ({ token, newPassword }) => {
  const db = getDb();
  const tokenHash = hashToken(token);
  const snap = await db.collection(COLLECTIONS.USERS).where('resetToken', '==', tokenHash).limit(1).get();
  if (snap.empty) throw Object.assign(new Error('Invalid or expired reset token'), { code: 400 });
  const userDoc = snap.docs[0];
  const user = userDoc.data();
  if (user.resetTokenExpiry.toMillis() < Date.now()) throw Object.assign(new Error('Reset token expired'), { code: 400 });
  const hashedPassword = await bcrypt.hash(newPassword, SALT_ROUNDS);
  await userDoc.ref.update({ password: hashedPassword, resetToken: null, resetTokenExpiry: null, updatedAt: Timestamp.now() });
  await emailService.sendPasswordChangedEmail({ email: user.email, firstName: user.firstName });
  return true;
};

const changePassword = async ({ userId, currentPassword, newPassword }) => {
  const db = getDb();
  const userDoc = await db.collection(COLLECTIONS.USERS).doc(userId).get();
  if (!userDoc.exists) throw Object.assign(new Error('User not found'), { code: 404 });
  const user = userDoc.data();
  const isMatch = await bcrypt.compare(currentPassword, user.password);
  if (!isMatch) throw Object.assign(new Error('Current password is incorrect'), { code: 400 });
  const hashedPassword = await bcrypt.hash(newPassword, SALT_ROUNDS);
  await userDoc.ref.update({ password: hashedPassword, updatedAt: Timestamp.now() });
  await emailService.sendPasswordChangedEmail({ email: user.email, firstName: user.firstName });
  return true;
};

const resendVerification = async (email) => {
  const db = getDb();
  email = email.toLowerCase().trim();
  const snap = await db.collection(COLLECTIONS.USERS).where('email', '==', email).limit(1).get();
  if (snap.empty) return true;
  const user = snap.docs[0].data();
  if (user.isEmailVerified) throw Object.assign(new Error('Email already verified'), { code: 400 });
  const verifyToken = generateSecureToken(32);
  await snap.docs[0].ref.update({ verifyTokenHash: hashToken(verifyToken), verifyTokenExpiry: Timestamp.fromMillis(Date.now() + TOKEN_EXPIRY.EMAIL_VERIFY), updatedAt: Timestamp.now() });
  await emailService.sendVerificationEmail({ email: user.email, firstName: user.firstName, token: verifyToken });
  return true;
};

module.exports = { register, login, refreshTokens, verifyEmail, forgotPassword, resetPassword, changePassword, resendVerification, generateTokenPair };
