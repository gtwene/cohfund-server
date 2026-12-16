require('dotenv').config();
const http = require('http');
const app = require('./app');
const logger = require('./utils/logger');
const { prisma } = require('./config/db');
const { validateEnv } = require('./config/env');

validateEnv();

const PORT = parseInt(process.env.PORT) || 5000;
const HOST = process.env.HOST || '0.0.0.0';

const server = http.createServer(app);

const shutdown = (signal) => {
  logger.info(`${signal} received. Shutting down gracefully...`);
  server.close((err) => {
    if (err) { logger.error('Error during shutdown:', err); process.exit(1); }
    logger.info('HTTP server closed.');
    prisma.$disconnect().finally(() => process.exit(0));
  });
  setTimeout(() => { logger.error('Forced shutdown after timeout'); process.exit(1); }, 10000);
};

process.on('uncaughtException', (err) => { logger.error('Uncaught Exception:', err); shutdown('UNCAUGHT_EXCEPTION'); });
process.on('unhandledRejection', (reason) => { logger.error('Unhandled Rejection:', reason); shutdown('UNHANDLED_REJECTION'); });
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

const start = async () => {
  await prisma.$connect();
  logger.info('✅ PostgreSQL connected');
  try { // restore the gateway an admin selected before the last restart
    const row = await prisma.setting.findUnique({ where: { key: 'platform' } });
    const g = row?.value?.activeGateway;
    if (g && require('./payment-gateways').GatewayFactory.listAvailable().includes(g)) process.env.ACTIVE_PAYMENT_GATEWAY = g;
  } catch (err) { logger.warn('Could not load gateway setting:', err.message); }
  require('./jobs');
  listen();
};

const listen = () => server.listen(PORT, HOST, () => {
  logger.info(`
╔══════════════════════════════════════════════════╗
║   College of Humanities Fundraising Committee    ║
╠══════════════════════════════════════════════════╣
║  Server  : http://${HOST}:${PORT}               ║
║  Env     : ${(process.env.NODE_ENV || 'development').padEnd(15)}              ║
║  Version : ${(process.env.API_VERSION || 'v1').padEnd(15)}              ║
║  Gateway : ${(process.env.ACTIVE_PAYMENT_GATEWAY || 'paystack').padEnd(15)}              ║
╚══════════════════════════════════════════════════╝
  `);
});

start().catch((err) => { logger.error('Startup failed:', err.message); process.exit(1); });

module.exports = server;
