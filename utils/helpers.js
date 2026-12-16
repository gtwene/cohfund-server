const PAGINATION = { DEFAULT_PAGE: 1, DEFAULT_LIMIT: 20, MAX_LIMIT: 100 };
const getPagination = (query) => {
  const page = Math.max(1, parseInt(query.page) || PAGINATION.DEFAULT_PAGE);
  const limit = Math.min(parseInt(query.limit) || PAGINATION.DEFAULT_LIMIT, PAGINATION.MAX_LIMIT);
  const offset = (page - 1) * limit;
  return { page, limit, offset };
};
const formatCurrency = (amount, currency = 'GHS') =>
  new Intl.NumberFormat('en-GH', { style: 'currency', currency }).format(amount);
const calculatePlatformFee = (amount, feePercent = 5) => {
  const fee = (amount * feePercent) / 100;
  return { grossAmount: amount, fee: parseFloat(fee.toFixed(2)), netAmount: parseFloat((amount - fee).toFixed(2)) };
};
const sanitizeUser = (user) => {
  const { password, resetToken, verifyToken, otpCode, verifyTokenHash, verifyTokenExpiry, resetTokenHash, resetTokenExpiry, tokenVersion, ...safe } = user;
  return safe;
};
const slugify = (str) => str.toLowerCase().trim().replace(/[^\w\s-]/g, '').replace(/[\s_-]+/g, '-').replace(/^-+|-+$/g, '');
const generateRef = (prefix = 'COH') => {
  const ts = Date.now().toString(36).toUpperCase();
  const rand = Math.random().toString(36).substring(2, 6).toUpperCase();
  return `${prefix}-${ts}-${rand}`;
};
module.exports = { getPagination, formatCurrency, calculatePlatformFee, sanitizeUser, slugify, generateRef };
