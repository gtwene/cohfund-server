// Create (or promote) the first super admin.  Usage:
//   SUPER_ADMIN_EMAIL=you@ug.edu.gh SUPER_ADMIN_PASSWORD='...' node scripts/create-admin.js
require('dotenv').config();
const bcrypt = require('bcryptjs');
const { prisma } = require('../config/db');

(async () => {
  const email = (process.env.SUPER_ADMIN_EMAIL || '').toLowerCase().trim();
  const password = process.env.SUPER_ADMIN_PASSWORD || '';
  if (!email || password.length < 12) { console.error('Set SUPER_ADMIN_EMAIL and SUPER_ADMIN_PASSWORD (min 12 chars).'); process.exit(1); }
  const hash = await bcrypt.hash(password, 12);
  const user = await prisma.user.upsert({
    where: { email },
    update: { role: 'super_admin', password: hash, isActive: true, isSuspended: false, isEmailVerified: true, tokenVersion: { increment: 1 } },
    create: { email, password: hash, firstName: 'Super', lastName: 'Admin', fullName: 'Super Admin', role: 'super_admin', isEmailVerified: true },
  });
  console.log(`Super admin ready: ${user.email}`);
  await prisma.$disconnect();
})().catch((e) => { console.error(e.message); process.exit(1); });
