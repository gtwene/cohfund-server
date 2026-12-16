const router = require('express').Router();
const { publicController, authController, campaignController, donationController, userController, withdrawalController, adminController, webhookController } = require('../controllers');
const { authenticate, optionalAuth, requireAdmin, requireSuperAdmin, requireOwnerOrAdmin, requireEmailVerified } = require('../middleware/auth');
const { authLimiter, donationLimiter, webhookLimiter, upload, validate, captureRawBody } = require('../middleware');
const Joi = require('joi');

const V = {
  register: Joi.object({ email: Joi.string().email().required(), password: Joi.string().min(8).max(72).pattern(/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)/).required().messages({ 'string.pattern.base': 'Password must include uppercase, lowercase, and a number' }), firstName: Joi.string().min(2).max(50).required(), lastName: Joi.string().min(2).max(50).required(), phone: Joi.string().pattern(/^\+?[0-9]{9,15}$/).optional() }),
  login: Joi.object({ email: Joi.string().email().required(), password: Joi.string().required() }),
  forgotPwd: Joi.object({ email: Joi.string().email().required() }),
  resetPwd: Joi.object({ newPassword: Joi.string().min(8).max(72).required() }),
  changePwd: Joi.object({ currentPassword: Joi.string().required(), newPassword: Joi.string().min(8).max(72).required() }),
  campaign: Joi.object({
    title: Joi.string().min(5).max(100).required(), shortDescription: Joi.string().max(300).optional(), story: Joi.string().min(50).max(10000).required(),
    goalAmount: Joi.number().min(100).max(10000000).required(), category: Joi.string().valid('infrastructure','education','technology','health','community','emergency','research','arts_culture').required(),
    deadline: Joi.date().min('now').optional(), videoUrl: Joi.string().uri().optional(), tags: Joi.array().items(Joi.string()).max(10).optional(),
    isUrgent: Joi.boolean().optional(), allowAnonymous: Joi.boolean().optional(), minimumDonation: Joi.number().min(1).optional(),
    milestones: Joi.array().optional(), faqs: Joi.array().optional(), budget: Joi.array().optional(), beneficiary: Joi.string().optional(), location: Joi.string().optional(), ownerName: Joi.string().optional(),
  }),
  donation: Joi.object({ campaignId: Joi.string().required(), amount: Joi.number().min(1).max(50000).required(), donorEmail: Joi.string().email().required(), donorName: Joi.string().max(100).required(), isAnonymous: Joi.boolean().optional(), message: Joi.string().max(500).optional() }),
  withdrawal: Joi.object({
    campaignId: Joi.string().required(), amount: Joi.number().min(50).required(),
    bankDetails: Joi.object({ bankCode: Joi.string().required(), accountNumber: Joi.string().required(), accountName: Joi.string().required() }).optional(),
    mobileMoneyDetails: Joi.object({ provider: Joi.string().valid('mtn','vodafone','airteltigo').required(), number: Joi.string().required(), name: Joi.string().required() }).optional(),
    note: Joi.string().max(500).optional(),
  }).or('bankDetails','mobileMoneyDetails'),
  review: Joi.object({ action: Joi.string().valid('approve','reject').required(), rejectionReason: Joi.string().max(500).when('action', { is: 'reject', then: Joi.required() }) }),
};

// AUTH
const auth = require('express').Router();
auth.post('/register', authLimiter, validate(V.register), authController.register);
auth.post('/login', authLimiter, validate(V.login), authController.login);
auth.post('/refresh-token', authLimiter, authController.refreshToken);
auth.get('/verify-email/:token', authController.verifyEmail);
auth.post('/forgot-password', authLimiter, validate(V.forgotPwd), authController.forgotPassword);
auth.post('/reset-password/:token', authLimiter, validate(V.resetPwd), authController.resetPassword);
auth.post('/change-password', authenticate, requireEmailVerified, validate(V.changePwd), authController.changePassword);
auth.post('/resend-verification', authLimiter, authController.resendVerification);
auth.get('/me', authenticate, authController.me);
router.use('/auth', auth);

// CAMPAIGNS
const camps = require('express').Router();
camps.get('/', optionalAuth, campaignController.list);
camps.post('/', authenticate, requireEmailVerified, validate(V.campaign), campaignController.create);
camps.get('/:id', optionalAuth, campaignController.getOne);
camps.put('/:id', authenticate, campaignController.update);
camps.delete('/:id', authenticate, campaignController.remove);
camps.patch('/:id/review', authenticate, requireAdmin, validate(V.review), campaignController.review);
camps.post('/:id/cover', authenticate, upload.single('cover'), campaignController.uploadCover);
camps.post('/:id/images', authenticate, upload.array('images', 5), campaignController.uploadImages);
camps.delete('/:id/images', authenticate, campaignController.removeImage);
camps.post('/:id/updates', authenticate, upload.single('image'), campaignController.postUpdate);
camps.get('/:id/updates', campaignController.getUpdates);
camps.get('/:id/donors', campaignController.getDonorWall);
camps.post('/:id/share', campaignController.recordShare);
camps.patch('/:id/flag', authenticate, requireAdmin, campaignController.toggleFlag);
router.use('/campaigns', camps);

// DONATIONS
const dons = require('express').Router();
dons.post('/initiate', donationLimiter, optionalAuth, validate(V.donation), donationController.initiate);
dons.get('/verify/:reference', donationController.verify);
dons.get('/:reference', authenticate, donationController.getOne);
dons.get('/', authenticate, requireAdmin, donationController.list);
dons.post('/:reference/refund', authenticate, requireAdmin, donationController.refund);
router.use('/donations', dons);

// USERS
const users = require('express').Router();
users.get('/dashboard', authenticate, userController.getDashboard);
users.get('/notifications', authenticate, userController.getMyNotifications);
users.patch('/notifications/:id/read', authenticate, userController.markNotificationRead);
users.get('/my-donations', authenticate, userController.getMyDonations);
users.get('/profile', authenticate, userController.getProfile);
users.put('/profile', authenticate, userController.updateProfile);
users.post('/avatar', authenticate, upload.single('avatar'), userController.uploadAvatar);
users.post('/kyc', authenticate, requireEmailVerified, upload.fields([{ name: 'idFront', maxCount: 1 }, { name: 'idBack', maxCount: 1 }, { name: 'selfie', maxCount: 1 }]), userController.submitKyc);
users.get('/:userId', authenticate, requireOwnerOrAdmin, userController.getProfile);
router.use('/users', users);

// WITHDRAWALS
const wdrs = require('express').Router();
wdrs.post('/', authenticate, requireEmailVerified, validate(V.withdrawal), withdrawalController.request);
wdrs.get('/', authenticate, withdrawalController.list);
wdrs.get('/banks', withdrawalController.getBanks);
wdrs.post('/resolve-account', authenticate, withdrawalController.resolveAccount);
wdrs.get('/:id', authenticate, withdrawalController.getOne);
wdrs.patch('/:id/review', authenticate, requireAdmin, validate(V.review), withdrawalController.review);
router.use('/withdrawals', wdrs);



// ── Public routes (no auth) ──
router.get('/stats', publicController.stats);
router.get('/executives', publicController.executives);

// ADMIN
const admin = require('express').Router();
admin.use(authenticate, requireAdmin);
admin.get('/dashboard', adminController.getDashboard);
admin.get('/users', adminController.listUsers);
admin.patch('/users/:userId/status', adminController.setUserStatus);
admin.patch('/users/:userId/role', requireSuperAdmin, adminController.updateUserRole);
admin.patch('/users/:userId/kyc', adminController.reviewKyc);
admin.get('/users/:userId/kyc', adminController.getKyc);
admin.get('/users/:userId/kyc/:which', adminController.getKycFile);
admin.get('/campaigns', campaignController.list);
admin.get('/donations', donationController.list);
admin.get('/withdrawals', withdrawalController.list);
admin.get('/audit-logs', adminController.getAuditLogs);
admin.post('/reports', adminController.generateReport);
admin.get('/settings', adminController.getSettings);
admin.put('/settings', requireSuperAdmin, adminController.updateSettings);
admin.get('/gateways', requireSuperAdmin, adminController.listAvailableGateways);
admin.post('/gateways/switch', requireSuperAdmin, adminController.switchGateway);
router.use('/admin', admin);

// WEBHOOKS
const hooks = require('express').Router();
hooks.post('/paystack', webhookLimiter, webhookController.handlePaystack);
hooks.post('/flutterwave', webhookLimiter, webhookController.handleFlutterwave);
router.use('/webhooks', hooks);

// HEALTH
router.get('/health', (req, res) => res.json({ status: 'ok', service: 'COH Fundraising API', version: process.env.API_VERSION || 'v1', timestamp: new Date().toISOString(), uptime: Math.floor(process.uptime()), environment: process.env.NODE_ENV }));

module.exports = router;