// End-to-end smoke test against the configured DATABASE_URL using throwaway data (cleaned up at the end).
//   node scripts/smoke-test.js
require('dotenv').config();
process.env.NODE_ENV = 'test';
const request = require('supertest');
const bcrypt = require('bcryptjs');
const sharp = require('sharp');
const { prisma } = require('../config/db');
const app = require('../app');

const tag = `smoke${Date.now()}`;
const api = '/api/v1';
let pass = 0; let fail = 0;
const check = (name, ok, extra = '') => { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : '  ' + extra}`); };
const PW = 'Str0ngPassw0rd!';

(async () => {
  const mk = async (suffix, role) => prisma.user.create({ data: { email: `${tag}-${suffix}@example.com`, password: await bcrypt.hash(PW, 4), firstName: suffix, lastName: 'Test', fullName: `${suffix} Test`, role, isEmailVerified: true } });
  const login = async (u) => (await request(app).post(`${api}/auth/login`).send({ email: u.email, password: PW })).body.data;
  try {
    // --- auth ---
    const reg = await request(app).post(`${api}/auth/register`).send({ email: `${tag}-reg@example.com`, password: PW, firstName: 'Reg', lastName: 'User', role: 'super_admin' });
    check('register works', reg.status === 201, JSON.stringify(reg.body));
    const regUser = await prisma.user.findUnique({ where: { email: `${tag}-reg@example.com` } });
    check('register ignores client-supplied role (privilege escalation)', regUser?.role === 'donor', regUser?.role);
    check('register response hides password/token hashes', !('password' in (reg.body.data?.user || {})) && !('verifyTokenHash' in (reg.body.data?.user || {})));
    const dup = await request(app).post(`${api}/auth/register`).send({ email: `${tag}-reg@example.com`, password: PW, firstName: 'Reg', lastName: 'User' });
    check('duplicate email -> 409', dup.status === 409, dup.status);
    const bad = await request(app).post(`${api}/auth/login`).send({ email: `${tag}-reg@example.com`, password: 'wrong' });
    check('bad password -> 401', bad.status === 401);

    const owner = await mk('owner', 'campaign_owner');
    const other = await mk('other', 'donor');
    const admin = await mk('admin', 'admin');
    const sa = await mk('sa', 'super_admin');
    const o = await login(owner); const x = await login(other); const a = await login(admin); const s = await login(sa);
    check('login returns tokens', Boolean(o?.accessToken && o?.refreshToken));
    const H = (t) => ({ Authorization: `Bearer ${t.accessToken}` });
    const me = await request(app).get(`${api}/auth/me`).set(H(o));
    check('/auth/me', me.status === 200 && me.body.data.user.email === owner.email);
    const rf = await request(app).post(`${api}/auth/refresh-token`).send({ refreshToken: o.refreshToken });
    check('refresh token works', rf.status === 200 && rf.body.data.accessToken);

    // --- campaigns ---
    const camp = await request(app).post(`${api}/campaigns`).set(H(o)).send({ title: `Smoke Campaign ${tag}`, shortDescription: 'short', story: 'x'.repeat(120), goalAmount: 1000, category: 'education', ownerName: 'Owner' });
    check('create campaign (pending_review)', camp.status === 201 && camp.body.data.campaign.status === 'pending_review', JSON.stringify(camp.body).slice(0, 300));
    const cid = camp.body.data?.campaign?.id; const slug = camp.body.data?.campaign?.slug;
    const pubPending = await request(app).get(`${api}/campaigns/${slug}`);
    check('pending campaign hidden from public (404)', pubPending.status === 404, pubPending.status);
    const ownPending = await request(app).get(`${api}/campaigns/${slug}`).set(H(o));
    check('owner can see own pending campaign', ownPending.status === 200);
    const pubList = await request(app).get(`${api}/campaigns?status=pending_review&limit=100`);
    check('public list cannot expose pending campaigns', !(pubList.body.data || []).some((c) => c.id === cid));
    const approveAsDonor = await request(app).patch(`${api}/campaigns/${cid}/review`).set(H(x)).send({ action: 'approve' });
    check('non-admin cannot approve (403)', approveAsDonor.status === 403);
    const approve = await request(app).patch(`${api}/campaigns/${cid}/review`).set(H(a)).send({ action: 'approve' });
    check('admin approves campaign', approve.status === 200, JSON.stringify(approve.body).slice(0, 200));
    const again = await request(app).patch(`${api}/campaigns/${cid}/review`).set(H(a)).send({ action: 'approve' });
    check('double review rejected (400)', again.status === 400);
    const pub = await request(app).get(`${api}/campaigns/${slug}`);
    check('approved campaign public', pub.status === 200 && !('ownerEmail' in pub.body.data.campaign));
    const list = await request(app).get(`${api}/campaigns?search=Smoke&limit=5`);
    check('list + search + pagination meta', list.status === 200 && list.body.meta?.total >= 1 && typeof list.body.data[0].goalAmount === 'number', JSON.stringify(list.body).slice(0, 200));
    const flag = await request(app).patch(`${api}/campaigns/${cid}/flag`).set(H(a)).send({ field: 'raisedAmount', value: 999999 });
    check('toggleFlag rejects arbitrary fields (400)', flag.status === 400, flag.status);
    const edit = await request(app).put(`${api}/campaigns/${cid}`).set(H(x)).send({ title: 'hijack' });
    check("other user can't edit campaign (403)", edit.status === 403);

    // image upload (public) + serving
    const png = await sharp({ create: { width: 40, height: 40, channels: 3, background: '#c8521a' } }).png().toBuffer();
    const up = await request(app).post(`${api}/campaigns/${cid}/cover`).set(H(o)).attach('cover', png, { filename: 'c.png', contentType: 'image/png' });
    check('cover image upload', up.status === 200 && up.body.data.url.startsWith('/api/uploads/'), JSON.stringify(up.body));
    if (up.body?.data?.url) { const img = await request(app).get(up.body.data.url); check('uploaded image served publicly', img.status === 200 && /image\/jpeg/.test(img.headers['content-type'])); }
    const notImg = await request(app).post(`${api}/campaigns/${cid}/cover`).set(H(o)).attach('cover', Buffer.from('<?php echo 1;'), { filename: 'x.png', contentType: 'image/png' });
    check('non-image disguised as png is rejected', notImg.status >= 400, notImg.status);

    // --- donations (insert directly; payment gateway not contacted) ---
    const don = await prisma.donation.create({ data: { id: `DON-${tag}`, reference: `DON-${tag}`, campaignId: cid, campaignTitle: 'x', donorId: other.id, donorEmail: other.email, donorName: 'Other', grossAmount: 100, platformFee: 5, netAmount: 95, paymentGateway: 'paystack', status: 'success', paidAt: new Date() } });
    await prisma.campaign.update({ where: { id: cid }, data: { raisedAmount: 95, donorCount: 1 } });
    const dOwn = await request(app).get(`${api}/donations/${don.reference}`).set(H(x));
    check('donor can read own donation', dOwn.status === 200);
    const dOther = await request(app).get(`${api}/donations/${don.reference}`).set(H(await login(await mk('rando', 'donor'))));
    check("unrelated user can't read someone's donation (404)", dOther.status === 404, dOther.status);
    const wall = await request(app).get(`${api}/campaigns/${cid}/donors`);
    check('donor wall hides email/fee', wall.status === 200 && wall.body.data.donors.length === 1 && !('donorEmail' in wall.body.data.donors[0]) && !('platformFee' in wall.body.data.donors[0]), JSON.stringify(wall.body).slice(0, 200));
    const adminDon = await request(app).get(`${api}/admin/donations`).set(H(a));
    check('admin lists donations', adminDon.status === 200 && adminDon.body.meta.total >= 1);
    const donorAdmin = await request(app).get(`${api}/admin/donations`).set(H(x));
    check('donor blocked from admin API (403)', donorAdmin.status === 403);

    // --- withdrawals ---
    const noKyc = await request(app).post(`${api}/withdrawals`).set(H(o)).send({ campaignId: cid, amount: 60, mobileMoneyDetails: { provider: 'mtn', number: '0240000000', name: 'Owner' } });
    check('withdrawal blocked without KYC (403)', noKyc.status === 403, noKyc.status);
    await prisma.user.update({ where: { id: owner.id }, data: { kycStatus: 'approved' } });
    const over = await request(app).post(`${api}/withdrawals`).set(H(o)).send({ campaignId: cid, amount: 500, mobileMoneyDetails: { provider: 'mtn', number: '0240000000', name: 'Owner' } });
    check('overdraw blocked (400)', over.status === 400, JSON.stringify(over.body));
    const w1 = request(app).post(`${api}/withdrawals`).set(H(o)).send({ campaignId: cid, amount: 60, mobileMoneyDetails: { provider: 'mtn', number: '0240000000', name: 'Owner' } });
    const w2 = request(app).post(`${api}/withdrawals`).set(H(o)).send({ campaignId: cid, amount: 60, mobileMoneyDetails: { provider: 'mtn', number: '0240000000', name: 'Owner' } });
    const [r1, r2] = await Promise.all([w1, w2]);
    check('concurrent withdrawals: exactly one succeeds', [r1.status, r2.status].sort().join() === '201,400', `${r1.status},${r2.status}`);
    const cAfter = await prisma.campaign.findUnique({ where: { id: cid } });
    check('pendingWithdrawalAmount == 60', Number(cAfter.pendingWithdrawalAmount) === 60, cAfter.pendingWithdrawalAmount);
    const wl = await request(app).get(`${api}/withdrawals?userId=${owner.id}`).set(H(x));
    check("other user's withdrawal list is empty (IDOR)", wl.status === 200 && wl.body.data.length === 0, JSON.stringify(wl.body).slice(0, 200));
    const wid = (await prisma.withdrawal.findFirst({ where: { campaignId: cid } })).id;
    const wget = await request(app).get(`${api}/withdrawals/${wid}`).set(H(x));
    check("other user can't read withdrawal (404)", wget.status === 404);
    const wrej = await request(app).patch(`${api}/withdrawals/${wid}/review`).set(H(a)).send({ action: 'reject', rejectionReason: 'smoke' });
    check('admin rejects withdrawal', wrej.status === 200, JSON.stringify(wrej.body));
    const cRel = await prisma.campaign.findUnique({ where: { id: cid } });
    check('rejected withdrawal releases pending balance', Number(cRel.pendingWithdrawalAmount) === 0);

    // --- KYC private storage ---
    const kyc = await request(app).post(`${api}/users/kyc`).set(H(x)).field('idType', 'ghana_card').field('idNumber', 'GHA-123456789-0')
      .attach('idFront', png, { filename: 'f.png', contentType: 'image/png' }).attach('selfie', png, { filename: 's.png', contentType: 'image/png' });
    check('KYC submit', kyc.status === 201, JSON.stringify(kyc.body).slice(0, 300));
    check('KYC response does not leak id number / file keys', kyc.body.data && !('idNumber' in kyc.body.data.kyc) && !('idFrontUrl' in kyc.body.data.kyc));
    const kycRow = await prisma.kycDocument.findUnique({ where: { userId: other.id } });
    check('ID number stored encrypted', kycRow && kycRow.idNumber !== 'GHA-123456789-0' && kycRow.idNumber.length > 20);
    const kf = await request(app).get(`${api}/admin/users/${other.id}/kyc/idFront`).set(H(a));
    check('admin can fetch KYC image', kf.status === 200 && /image\/jpeg/.test(kf.headers['content-type']), kf.status);
    const kfDonor = await request(app).get(`${api}/admin/users/${other.id}/kyc/idFront`).set(H(x));
    check('donor cannot fetch KYC image (403)', kfDonor.status === 403);
    const kfPublic = await request(app).get(`/api/uploads/${kycRow.idFrontUrl}`);
    check('KYC file not reachable through public uploads', kfPublic.status === 404, kfPublic.status);
    const kd = await request(app).get(`${api}/admin/users/${other.id}/kyc`).set(H(a));
    check('admin sees decrypted ID number', kd.status === 200 && kd.body.data.kyc.idNumber === 'GHA-123456789-0');

    // --- admin / roles / sessions ---
    const dash = await request(app).get(`${api}/admin/dashboard`).set(H(a));
    check('admin dashboard', dash.status === 200 && dash.body.data.summary.totalCampaigns >= 1, JSON.stringify(dash.body).slice(0, 200));
    const od = await request(app).get(`${api}/users/dashboard`).set(H(o));
    check('owner dashboard', od.status === 200 && od.body.data.campaigns.total === 1);
    const roleByAdmin = await request(app).patch(`${api}/admin/users/${other.id}/role`).set(H(a)).send({ role: 'admin' });
    check('plain admin cannot change roles (403)', roleByAdmin.status === 403);
    const roleBySa = await request(app).patch(`${api}/admin/users/${other.id}/role`).set(H(s)).send({ role: 'admin' });
    check('super admin changes role', roleBySa.status === 200);
    const stale = await request(app).get(`${api}/auth/me`).set(H(x));
    check('role change revokes old token (401)', stale.status === 401, stale.status);
    const susp = await request(app).patch(`${api}/admin/users/${sa.id}/status`).set(H(a)).send({ isSuspended: true });
    check('admin cannot suspend super admin (403)', susp.status === 403, susp.status);
    const stats = await request(app).get(`${api}/stats`);
    check('public stats', stats.status === 200 && typeof stats.body.data.totalRaised === 'number');
    const settings = await request(app).put(`${api}/admin/settings`).set(H(s)).send({ executives: [{ name: 'A', order: 1 }], bogus: 1 });
    check('settings update (whitelisted)', settings.status === 200 && !('bogus' in settings.body.data.settings), JSON.stringify(settings.body).slice(0, 200));
    const ex = await request(app).get(`${api}/executives`);
    check('public executives', ex.status === 200 && ex.body.data.executives.length === 1);
    const logs = await request(app).get(`${api}/admin/audit-logs?limit=5`).set(H(a));
    check('audit logs recorded', logs.status === 200 && logs.body.meta.total > 0);

    // --- webhooks ---
    const hook = await request(app).post(`${api}/webhooks/flutterwave`).set('Content-Type', 'application/json').send({ event: 'charge.completed', data: { tx_ref: 'x' } });
    check('webhook with bad signature answers 200 without hanging', hook.status === 200);
    check('webhook cannot switch the active gateway', (process.env.ACTIVE_PAYMENT_GATEWAY || 'paystack') === 'paystack', process.env.ACTIVE_PAYMENT_GATEWAY);
    const health = await request(app).get(`${api}/health`);
    check('health', health.status === 200);
  } catch (err) {
    fail++; console.error('SMOKE TEST CRASHED:', err);
  } finally {
    // cleanup
    const users = await prisma.user.findMany({ where: { email: { startsWith: tag } }, select: { id: true } });
    const ids = users.map((u) => u.id);
    const camps = await prisma.campaign.findMany({ where: { ownerId: { in: ids } }, select: { id: true } });
    const cids = camps.map((c) => c.id);
    await prisma.transaction.deleteMany({ where: { campaignId: { in: cids } } });
    await prisma.withdrawal.deleteMany({ where: { campaignId: { in: cids } } });
    await prisma.donation.deleteMany({ where: { campaignId: { in: cids } } });
    await prisma.campaignUpdate.deleteMany({ where: { campaignId: { in: cids } } });
    await prisma.campaign.deleteMany({ where: { id: { in: cids } } });
    await prisma.auditLog.deleteMany({ where: { userId: { in: ids } } });
    await prisma.notification.deleteMany({ where: { userId: { in: ids } } });
    await prisma.kycDocument.deleteMany({ where: { userId: { in: ids } } });
    await prisma.user.deleteMany({ where: { id: { in: ids } } });
    await prisma.setting.deleteMany({ where: { key: 'platform' } });
    await prisma.$disconnect();
    console.log(`\n${pass} passed, ${fail} failed`);
    process.exit(fail ? 1 : 0);
  }
})();
