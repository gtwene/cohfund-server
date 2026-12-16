// Fail fast on missing / weak configuration instead of running insecurely.
const required = ['DATABASE_URL', 'JWT_SECRET', 'JWT_REFRESH_SECRET', 'ENCRYPTION_KEY', 'FRONTEND_URL', 'ALLOWED_ORIGINS'];

const validateEnv = () => {
  const problems = [];
  for (const k of required) if (!process.env[k]) problems.push(`${k} is not set`);
  if (process.env.JWT_SECRET && process.env.JWT_SECRET.length < 32) problems.push('JWT_SECRET must be at least 32 characters');
  if (process.env.JWT_REFRESH_SECRET && process.env.JWT_REFRESH_SECRET.length < 32) problems.push('JWT_REFRESH_SECRET must be at least 32 characters');
  if (process.env.JWT_SECRET && process.env.JWT_SECRET === process.env.JWT_REFRESH_SECRET) problems.push('JWT_SECRET and JWT_REFRESH_SECRET must differ');
  if (process.env.ENCRYPTION_KEY && !/^[0-9a-fA-F]{64}$/.test(process.env.ENCRYPTION_KEY)) problems.push('ENCRYPTION_KEY must be 64 hex characters (32 bytes). Generate: openssl rand -hex 32');
  const gw = process.env.ACTIVE_PAYMENT_GATEWAY || 'paystack';
  if (gw === 'paystack' && !process.env.PAYSTACK_SECRET_KEY) problems.push('PAYSTACK_SECRET_KEY is not set');
  if (process.env.NODE_ENV === 'production') {
    if (/your_|change_this|xxxx/i.test(`${process.env.JWT_SECRET}${process.env.JWT_REFRESH_SECRET}`)) problems.push('JWT secrets still contain placeholder text');
    if (process.env.ALLOWED_ORIGINS?.includes('localhost')) problems.push('ALLOWED_ORIGINS must not contain localhost in production');
  }
  if (problems.length) {
    console.error('\nConfiguration errors:\n - ' + problems.join('\n - ') + '\n');
    process.exit(1);
  }
};

module.exports = { validateEnv };
