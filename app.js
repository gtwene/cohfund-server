require('dotenv').config();
const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const compression = require('compression');
const morgan = require('morgan');
const hpp = require('hpp');
const crypto = require('crypto');

const logger = require('./utils/logger');
const { errorHandler, generalLimiter, speedLimiter, requestLogger } = require('./middleware');
const routes = require('./routes');
const { PUBLIC_DIR, PUBLIC_URL_PREFIX } = require('./services/storageService');
const path = require('path');

const app = express();

app.disable('x-powered-by');
app.set('trust proxy', 1);

// Public uploads (campaign images, avatars). KYC documents are NOT here; they live in private storage.
app.use(PUBLIC_URL_PREFIX, (req, res, next) => { res.set('Cross-Origin-Resource-Policy', 'cross-origin'); next(); },
  express.static(PUBLIC_DIR, { dotfiles: 'deny', index: false, maxAge: '30d', immutable: true, setHeaders: (res) => res.set('Content-Disposition', 'inline') }));

app.use(helmet({
  contentSecurityPolicy: { directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } }, // API returns JSON only
  crossOriginEmbedderPolicy: false,
  hsts: { maxAge: 31536000, includeSubDomains: true },
}));

const allowedOrigins = (process.env.ALLOWED_ORIGINS || '').split(',').map((o) => o.trim());
app.use(cors({
  origin: (origin, callback) => {
    if (!origin || allowedOrigins.includes(origin) || process.env.NODE_ENV === 'development') callback(null, true);
    else callback(new Error(`CORS blocked: ${origin}`));
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Request-ID'],
}));

app.use(compression());
app.use(`/api/${process.env.API_VERSION || 'v1'}/webhooks`, express.raw({ type: 'application/json' }));
app.use(express.json({ limit: '100kb' }));
app.use(express.urlencoded({ extended: false, limit: '100kb' }));
app.use(hpp());
app.use(requestLogger);
if (process.env.NODE_ENV === 'development') app.use(morgan('dev'));
app.use('/api', generalLimiter);
app.use('/api', speedLimiter);

app.use((req, res, next) => {
  req.id = req.headers['x-request-id'] || crypto.randomUUID();
  res.setHeader('X-Request-ID', req.id);
  next();
});

app.use(`/api/${process.env.API_VERSION || 'v1'}`, routes);

app.use((req, res) => res.status(404).json({ success: false, message: `Route not found: ${req.method} ${req.path}` }));
app.use(errorHandler);

module.exports = app;
