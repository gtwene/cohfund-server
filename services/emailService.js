const nodemailer = require('nodemailer');
const logger = require('../utils/logger');
let transporter;
const getTransporter = () => {
  if (transporter) return transporter;
  const port = parseInt(process.env.EMAIL_PORT) || 587;
  transporter = nodemailer.createTransport({
    host: process.env.EMAIL_HOST, port, secure: port === 465,
    // A university relay may not need credentials; only authenticate when a user is configured
    ...(process.env.EMAIL_USER ? { auth: { user: process.env.EMAIL_USER, pass: process.env.EMAIL_PASS } } : {}),
    requireTLS: process.env.EMAIL_REQUIRE_TLS !== 'false' && port !== 465,
  });
  return transporter;
};
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const send = async ({ to, subject, html }) => {
  try {
    if (process.env.NODE_ENV === 'development') { logger.info(`[EMAIL] To: ${to} | Subject: ${subject}`); return; }
    await getTransporter().sendMail({ from: `"${process.env.EMAIL_FROM_NAME}" <${process.env.EMAIL_FROM}>`, to, subject, html });
  } catch (err) { logger.error('Email send failed:', err.message); }
};
const base = (content) => `<!DOCTYPE html><html><head><meta charset="UTF-8"><style>body{font-family:Arial,sans-serif;background:#f5f0e8;margin:0}.wrap{max-width:600px;margin:40px auto;background:#fff;border-radius:4px;overflow:hidden}.hdr{background:#0C0E12;padding:24px 32px}.hdr h1{color:#fff;margin:0;font-size:1.1rem}.hdr h1 span{color:#E8723A}.bdy{padding:32px;color:#1A1714}.btn{display:inline-block;background:#C8521A;color:#fff;padding:12px 28px;text-decoration:none;border-radius:4px;font-weight:700;margin:16px 0}.ftr{background:#1A1D24;padding:16px 32px;color:rgba(255,255,255,0.4);font-size:0.8rem;text-align:center}</style></head><body><div class="wrap"><div class="hdr"><h1>College of Humanities <span>Fundraising Committee</span></h1></div><div class="bdy">${content}</div><div class="ftr">© ${new Date().getFullYear()} College of Humanities Fundraising Committee · University of Ghana</div></div></body></html>`;
const sendVerificationEmail = async ({ email, firstName, token }) => { const url = `${process.env.FRONTEND_URL}/verify-email?token=${token}`; await send({ to: email, subject: 'Verify your email — COH Fundraising Committee', html: base(`<h2>Welcome, ${esc(firstName)}!</h2><p>Please verify your email to activate your account.</p><a href="${url}" class="btn">Verify Email Address</a><p style="color:#7A7670;font-size:0.85rem">This link expires in 24 hours.</p>`) }); };
const sendWelcomeEmail = async ({ email, firstName }) => { await send({ to: email, subject: 'Welcome to COH Fundraising Committee!', html: base(`<h2>You are in, ${esc(firstName)}!</h2><p>Your email has been verified. You can now donate, create campaigns, and track your impact.</p><a href="${process.env.FRONTEND_URL}" class="btn">Explore Campaigns</a>`) }); };
const sendPasswordResetEmail = async ({ email, firstName, token }) => { const url = `${process.env.FRONTEND_URL}/auth/reset-password?token=${token}`; await send({ to: email, subject: 'Reset your password — COH Fundraising', html: base(`<h2>Password Reset</h2><p>Hi ${esc(firstName)}, click below to reset your password. This link expires in 1 hour.</p><a href="${url}" class="btn">Reset Password</a>`) }); };
const sendPasswordChangedEmail = async ({ email, firstName }) => { await send({ to: email, subject: 'Password changed — COH Fundraising', html: base(`<h2>Password Changed</h2><p>Hi ${esc(firstName)}, your password was changed. If you did not do this, contact us at ${process.env.EMAIL_FROM} immediately.</p>`) }); };
const sendDonationReceipt = async ({ donation, campaign }) => {
  if (!donation.donorEmail) return;
  await send({ to: donation.donorEmail, subject: 'Thank you for your donation — COH Fundraising', html: base(`<h2>Thank you for your generosity!</h2><p>Your donation to <strong>${esc(campaign.title)}</strong> has been received.</p><table style="width:100%;border-collapse:collapse;margin:16px 0"><tr><td style="padding:8px;border-bottom:1px solid #eee;color:#777">Reference</td><td style="padding:8px;border-bottom:1px solid #eee;font-weight:700">${esc(donation.id)}</td></tr><tr><td style="padding:8px;border-bottom:1px solid #eee;color:#777">Amount</td><td style="padding:8px;border-bottom:1px solid #eee;font-weight:700">GHS ${Number(donation.grossAmount).toFixed(2)}</td></tr><tr><td style="padding:8px;color:#777">Date</td><td style="padding:8px">${new Date().toLocaleDateString('en-GH', { dateStyle: 'long' })}</td></tr></table><a href="${process.env.FRONTEND_URL}/campaigns/${encodeURIComponent(campaign.slug)}" class="btn">View Campaign</a>`) });
};
module.exports = { sendVerificationEmail, sendWelcomeEmail, sendPasswordResetEmail, sendPasswordChangedEmail, sendDonationReceipt };
