const rateLimit = require('express-rate-limit');
const slowDown = require('express-slow-down');
const multer = require('multer');
const { sendTooMany, sendBadRequest, sendError } = require('../utils/response');
const logger = require('../utils/logger');

const createLimiter = (windowMs, max, message) =>
  rateLimit({ windowMs, max, standardHeaders: true, legacyHeaders: false, handler: (req, res) => sendTooMany(res, message), keyGenerator: (req) => req.ip + (req.user?.id || '') });

const generalLimiter = createLimiter(parseInt(process.env.RATE_LIMIT_WINDOW_MS) || 900000, parseInt(process.env.RATE_LIMIT_MAX) || 100, 'Too many requests. Please slow down.');
const authLimiter = createLimiter(900000, parseInt(process.env.AUTH_RATE_LIMIT_MAX) || 10, 'Too many authentication attempts. Try again in 15 minutes.');
const donationLimiter = createLimiter(3600000, parseInt(process.env.DONATION_RATE_LIMIT_MAX) || 30, 'Too many donation attempts. Try again later.');
const webhookLimiter = createLimiter(60000, 60, 'Webhook rate limit exceeded');
const speedLimiter = slowDown({ windowMs: 900000, delayAfter: 50, delayMs: (hits) => hits * 100 });

const MAX_SIZE = (parseInt(process.env.MAX_FILE_SIZE_MB) || 10) * 1024 * 1024;
const ALLOWED_TYPES = (process.env.ALLOWED_IMAGE_TYPES || 'image/jpeg,image/png,image/webp').split(',');
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_SIZE },
  fileFilter: (req, file, cb) => ALLOWED_TYPES.includes(file.mimetype) ? cb(null, true) : cb(new Error(`Invalid file type. Allowed: ${ALLOWED_TYPES.join(', ')}`), false),
});

const errorHandler = (err, req, res, next) => {
  logger.error(`${err.message} — ${req.method} ${req.path}`, { stack: err.stack, userId: req.user?.id, ip: req.ip });
  if (err.code === 409) return sendError(res, err.message, 409);
  if (err.code === 404) return sendError(res, err.message, 404);
  if (err.code === 403) return sendError(res, err.message, 403);
  if (err.code === 401) return sendError(res, err.message, 401);
  if (err.code === 400) return sendBadRequest(res, err.message);
  if (err instanceof multer.MulterError) {
    if (err.code === 'LIMIT_FILE_SIZE') return sendBadRequest(res, `File too large. Max: ${process.env.MAX_FILE_SIZE_MB}MB`);
    return sendBadRequest(res, err.message);
  }
  const statusCode = err.statusCode || err.status || 500;
  const message = process.env.NODE_ENV === 'production' ? 'An internal server error occurred' : err.message;
  return sendError(res, message, statusCode);
};

const requestLogger = (req, res, next) => {
  const start = Date.now();
  res.on('finish', () => {
    const ms = Date.now() - start;
    const level = res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info';
    logger[level](`${req.method} ${req.path} ${res.statusCode} — ${ms}ms — ${req.ip}`);
  });
  next();
};

const validate = (schema, property = 'body') => (req, res, next) => {
  const { error, value } = schema.validate(req[property], { abortEarly: false, stripUnknown: true });
  if (error) {
    const errors = error.details.map((d) => ({ field: d.path.join('.'), message: d.message }));
    return sendBadRequest(res, 'Validation failed', errors);
  }
  req[property] = value;
  next();
};

const captureRawBody = (req, res, next) => {
  let data = '';
  req.on('data', (chunk) => { data += chunk; });
  req.on('end', () => { req.rawBody = data; next(); });
};

module.exports = { generalLimiter, authLimiter, donationLimiter, webhookLimiter, speedLimiter, upload, errorHandler, requestLogger, validate, captureRawBody };
