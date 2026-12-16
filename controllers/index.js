const authService = require('../services/authService');
const campaignService = require('../services/campaignService');
const donationService = require('../services/donationService');
const userService = require('../services/userService');
const withdrawalService = require('../services/withdrawalService');
const adminService = require('../services/adminService');
const { GatewayFactory } = require('../payment-gateways');
const { getPagination } = require('../utils/helpers');
const { sendSuccess, sendCreated, sendBadRequest, paginatedResponse } = require('../utils/response');
const logger = require('../utils/logger');

const publicController = {
  async stats(req, res) { try { return sendSuccess(res, await adminService.getPublicStats()); } catch (err) { return res.json({ success: true, data: { activeCampaigns: 0, totalCampaigns: 0, totalUsers: 0, totalDonations: 0, totalDonors: 0, totalRaised: 0 } }); } },
  async executives(req, res) { try { return sendSuccess(res, { executives: await adminService.getPublicExecutives() }); } catch (err) { return res.json({ success: true, data: { executives: [] } }); } },
};

const authController = {
  async register(req, res, next) { try { const user = await authService.register(req.body); return sendCreated(res, { user }, 'Registration successful. Please check your email to verify your account.'); } catch (err) { next(err); } },
  async login(req, res, next) { try { const result = await authService.login({ ...req.body, ipAddress: req.ip, userAgent: req.get('User-Agent') }); return sendSuccess(res, result, 'Login successful'); } catch (err) { next(err); } },
  async refreshToken(req, res, next) { try { const tokens = await authService.refreshTokens(req.body.refreshToken); return sendSuccess(res, tokens, 'Tokens refreshed'); } catch (err) { next(err); } },
  async verifyEmail(req, res, next) { try { await authService.verifyEmail(req.params.token); return sendSuccess(res, null, 'Email verified successfully'); } catch (err) { next(err); } },
  async forgotPassword(req, res, next) { try { await authService.forgotPassword(req.body.email); return sendSuccess(res, null, 'If this email exists, a reset link has been sent'); } catch (err) { next(err); } },
  async resetPassword(req, res, next) { try { await authService.resetPassword({ token: req.params.token, newPassword: req.body.newPassword }); return sendSuccess(res, null, 'Password reset successfully'); } catch (err) { next(err); } },
  async changePassword(req, res, next) { try { await authService.changePassword({ userId: req.user.id, ...req.body }); return sendSuccess(res, null, 'Password changed successfully'); } catch (err) { next(err); } },
  async resendVerification(req, res, next) { try { await authService.resendVerification(req.body.email); return sendSuccess(res, null, 'Verification email sent'); } catch (err) { next(err); } },
  async me(req, res, next) { try { const user = await userService.getUser(req.user.id); return sendSuccess(res, { user }); } catch (err) { next(err); } },
};

const campaignController = {
  async create(req, res, next) { try { const campaign = await campaignService.createCampaign({ userId: req.user.id, userRole: req.user.role, data: { ...req.body, ownerEmail: req.user.email } }); return sendCreated(res, { campaign }, 'Campaign created. Pending admin review.'); } catch (err) { next(err); } },
  async getOne(req, res, next) { try { const campaign = await campaignService.getPublicCampaign(req.params.id, req.user); return sendSuccess(res, { campaign }); } catch (err) { next(err); } },
  async list(req, res, next) { try { const { page, limit } = getPagination(req.query); const { campaigns, total } = await campaignService.listCampaigns({ ...req.query, page, limit, viewer: req.user || null }); return paginatedResponse(res, campaigns, total, page, limit); } catch (err) { next(err); } },
  async update(req, res, next) { try { const campaign = await campaignService.updateCampaign({ campaignId: req.params.id, userId: req.user.id, userRole: req.user.role, updates: req.body }); return sendSuccess(res, { campaign }, 'Campaign updated'); } catch (err) { next(err); } },
  async remove(req, res, next) { try { await campaignService.deleteCampaign({ campaignId: req.params.id, userId: req.user.id, userRole: req.user.role }); return sendSuccess(res, null, 'Campaign removed'); } catch (err) { next(err); } },
  async review(req, res, next) { try { const campaign = await campaignService.reviewCampaign({ campaignId: req.params.id, adminId: req.user.id, ...req.body }); return sendSuccess(res, { campaign }, `Campaign ${req.body.action}d`); } catch (err) { next(err); } },
  async uploadCover(req, res, next) { try { if (!req.file) return sendBadRequest(res, 'No file uploaded'); const url = await campaignService.uploadCoverImage({ campaignId: req.params.id, userId: req.user.id, userRole: req.user.role, file: req.file }); return sendSuccess(res, { url }, 'Cover image uploaded'); } catch (err) { next(err); } },
  async uploadImages(req, res, next) { try { if (!req.files?.length) return sendBadRequest(res, 'No files uploaded'); const images = await campaignService.uploadImages({ campaignId: req.params.id, userId: req.user.id, userRole: req.user.role, files: req.files }); return sendSuccess(res, { images }, 'Images uploaded'); } catch (err) { next(err); } },
  async removeImage(req, res, next) { try { if (!req.body?.imageUrl) return sendBadRequest(res, 'imageUrl is required'); const images = await campaignService.removeImage({ campaignId: req.params.id, userId: req.user.id, userRole: req.user.role, imageUrl: req.body.imageUrl }); return sendSuccess(res, { images }, 'Image removed'); } catch (err) { next(err); } },
  async postUpdate(req, res, next) { try { const update = await campaignService.postUpdate({ campaignId: req.params.id, userId: req.user.id, ...req.body, file: req.file || null }); return sendCreated(res, { update }, 'Update posted'); } catch (err) { next(err); } },
  async getUpdates(req, res, next) { try { const updates = await campaignService.getUpdates(req.params.id); return sendSuccess(res, { updates }); } catch (err) { next(err); } },
  async getDonorWall(req, res, next) { try { const donors = await donationService.getDonorWall(req.params.id); return sendSuccess(res, { donors }); } catch (err) { next(err); } },
  async recordShare(req, res, next) { try { await campaignService.recordShare(req.params.id); return sendSuccess(res, null, 'Share recorded'); } catch (err) { next(err); } },
  async toggleFlag(req, res, next) { try { await campaignService.toggleFlag({ campaignId: req.params.id, adminId: req.user.id, field: req.body.field, value: req.body.value }); return sendSuccess(res, null, 'Flag updated'); } catch (err) { next(err); } },
};

const donationController = {
  async initiate(req, res, next) { try { const result = await donationService.initiateDonation({ ...req.body, donorId: req.user?.id || null, donorEmail: req.body.donorEmail || req.user?.email }); return sendCreated(res, result, 'Donation initiated. Complete payment to finalize.'); } catch (err) { next(err); } },
  async verify(req, res, next) { try { const result = await donationService.verifyDonation(req.params.reference); return sendSuccess(res, result, 'Donation verified'); } catch (err) { next(err); } },
  async getOne(req, res, next) { try { const donation = await donationService.getDonation(req.params.reference, req.user); return sendSuccess(res, { donation }); } catch (err) { next(err); } },
  async list(req, res, next) { try { const { page, limit } = getPagination(req.query); const result = await donationService.listDonations({ ...req.query, page, limit }); return paginatedResponse(res, result.donations, result.total, page, limit); } catch (err) { next(err); } },
  async refund(req, res, next) { try { const result = await donationService.refundDonation({ reference: req.params.reference, adminId: req.user.id, reason: req.body.reason }); return sendSuccess(res, result, 'Refund initiated'); } catch (err) { next(err); } },
};

const userController = {
  async getProfile(req, res, next) { try { const user = await userService.getUser(req.params.userId || req.user.id); return sendSuccess(res, { user }); } catch (err) { next(err); } },
  async updateProfile(req, res, next) { try { const user = await userService.updateProfile({ userId: req.user.id, updates: req.body }); return sendSuccess(res, { user }, 'Profile updated'); } catch (err) { next(err); } },
  async uploadAvatar(req, res, next) { try { if (!req.file) return sendBadRequest(res, 'No file uploaded'); const url = await userService.uploadProfileImage({ userId: req.user.id, file: req.file }); return sendSuccess(res, { url }, 'Avatar uploaded'); } catch (err) { next(err); } },
  async submitKyc(req, res, next) { try { const files = req.files || {}; const kyc = await userService.submitKyc({ userId: req.user.id, ...req.body, idFrontFile: files.idFront?.[0], idBackFile: files.idBack?.[0], selfieFile: files.selfie?.[0] }); return sendCreated(res, { kyc }, 'KYC submitted for review'); } catch (err) { next(err); } },
  async getDashboard(req, res, next) { try { const dashboard = await adminService.getOwnerDashboard(req.user.id); return sendSuccess(res, dashboard); } catch (err) { next(err); } },
  async getMyDonations(req, res, next) { try { const { page, limit } = getPagination(req.query); const result = await userService.getUserDonations(req.user.id, page, limit); return paginatedResponse(res, result.donations, result.total, page, limit); } catch (err) { next(err); } },
  async getMyNotifications(req, res, next) { try { const { page, limit } = getPagination(req.query); const notifications = await userService.getUserNotifications(req.user.id, page, limit); return sendSuccess(res, { notifications }); } catch (err) { next(err); } },
  async markNotificationRead(req, res, next) { try { await userService.markNotificationRead(req.params.id, req.user.id); return sendSuccess(res, null, 'Notification marked as read'); } catch (err) { next(err); } },
};

const withdrawalController = {
  async request(req, res, next) { try { const withdrawal = await withdrawalService.requestWithdrawal({ userId: req.user.id, ...req.body }); return sendCreated(res, { withdrawal }, 'Withdrawal request submitted'); } catch (err) { next(err); } },
  async list(req, res, next) { try { const { page, limit } = getPagination(req.query); const result = await withdrawalService.listWithdrawals({ ...req.query, page, limit, viewer: req.user }); return paginatedResponse(res, result.withdrawals, result.total, page, limit); } catch (err) { next(err); } },
  async getOne(req, res, next) { try { const withdrawal = await withdrawalService.getWithdrawal(req.params.id, req.user); return sendSuccess(res, { withdrawal }); } catch (err) { next(err); } },
  async review(req, res, next) { try { const result = await withdrawalService.reviewWithdrawal({ withdrawalId: req.params.id, adminId: req.user.id, ...req.body }); return sendSuccess(res, result, `Withdrawal ${req.body.action}d`); } catch (err) { next(err); } },
  async getBanks(req, res, next) { try { const gateway = GatewayFactory.getActive(); const banks = await gateway.getBanks(); return sendSuccess(res, { banks }); } catch (err) { next(err); } },
  async resolveAccount(req, res, next) { try { const gateway = GatewayFactory.getActive(); const account = await gateway.resolveAccount(req.body); return sendSuccess(res, { account }); } catch (err) { next(err); } },
};

const adminController = {
  async getDashboard(req, res, next) { try { return sendSuccess(res, await adminService.getDashboardStats()); } catch (err) { next(err); } },
  async listUsers(req, res, next) { try { const { page, limit } = getPagination(req.query); const result = await userService.listUsers({ ...req.query, page, limit }); return paginatedResponse(res, result.users, result.total, page, limit); } catch (err) { next(err); } },
  async setUserStatus(req, res, next) { try { const user = await userService.setUserStatus({ targetUserId: req.params.userId, adminId: req.user.id, adminRole: req.user.role, isSuspended: req.body.isSuspended, reason: req.body.reason }); return sendSuccess(res, { user }, 'User status updated'); } catch (err) { next(err); } },
  async updateUserRole(req, res, next) { try { const user = await userService.updateUserRole({ targetUserId: req.params.userId, adminId: req.user.id, role: req.body.role }); return sendSuccess(res, { user }, 'User role updated'); } catch (err) { next(err); } },
  async reviewKyc(req, res, next) { try { const result = await userService.reviewKyc({ userId: req.params.userId, adminId: req.user.id, ...req.body }); return sendSuccess(res, result, `KYC ${req.body.action}d`); } catch (err) { next(err); } },
  async getKyc(req, res, next) { try { return sendSuccess(res, { kyc: await userService.getKycDetails({ userId: req.params.userId, adminId: req.user.id }) }); } catch (err) { next(err); } },
  async getKycFile(req, res, next) { try { const file = await userService.getKycFilePath({ userId: req.params.userId, which: req.params.which, adminId: req.user.id }); res.set({ 'Cache-Control': 'no-store', 'Content-Type': 'image/jpeg', 'X-Content-Type-Options': 'nosniff' }); return res.sendFile(file); } catch (err) { next(err); } },
  async generateReport(req, res, next) { try { return sendSuccess(res, await adminService.generateReport({ ...req.body, adminId: req.user.id }), 'Report generated'); } catch (err) { next(err); } },
  async getAuditLogs(req, res, next) { try { const { page, limit } = getPagination(req.query); const result = await adminService.getAuditLogs({ ...req.query, page, limit }); return paginatedResponse(res, result.logs, result.total, page, limit); } catch (err) { next(err); } },
  async getSettings(req, res, next) { try { return sendSuccess(res, { settings: await adminService.getSettings() }); } catch (err) { next(err); } },
  async updateSettings(req, res, next) { try { return sendSuccess(res, { settings: await adminService.updateSettings({ adminId: req.user.id, settings: req.body }) }, 'Settings updated'); } catch (err) { next(err); } },
  async listAvailableGateways(req, res, next) { try { return sendSuccess(res, { available: GatewayFactory.listAvailable(), active: process.env.ACTIVE_PAYMENT_GATEWAY }); } catch (err) { next(err); } },
  async switchGateway(req, res, next) {
    try {
      const { gateway } = req.body;
      const available = GatewayFactory.listAvailable();
      if (!available.includes(gateway)) return sendBadRequest(res, `Choose from: ${available.join(', ')}`);
      process.env.ACTIVE_PAYMENT_GATEWAY = gateway;
      await adminService.updateSettings({ adminId: req.user.id, settings: { activeGateway: gateway } });
      return sendSuccess(res, { activeGateway: gateway }, 'Payment gateway switched');
    } catch (err) { next(err); }
  },
};

const parseWebhook = (req) => {
  // app.js mounts express.raw() on /webhooks, so req.body is the exact bytes the gateway signed.
  const rawBody = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : (typeof req.body === 'string' ? req.body : '');
  return { rawBody, payload: rawBody ? JSON.parse(rawBody) : {} };
};
const webhookHandler = (gatewayName, signatureHeader) => async (req, res) => {
  try {
    const { rawBody, payload } = parseWebhook(req);
    await donationService.processWebhook({ gatewayName, payload, signature: req.headers[signatureHeader], rawBody });
  } catch (err) { logger.error(`${gatewayName} webhook error:`, err.message); }
  return res.status(200).json({ received: true });
};
const webhookController = {
  handlePaystack: webhookHandler('paystack', 'x-paystack-signature'),
  handleFlutterwave: webhookHandler('flutterwave', 'verif-hash'),
};

module.exports = { publicController, authController, campaignController, donationController, userController, withdrawalController, adminController, webhookController };