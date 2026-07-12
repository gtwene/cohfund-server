const ROLES = { SUPER_ADMIN: 'super_admin', ADMIN: 'admin', CAMPAIGN_OWNER: 'campaign_owner', DONOR: 'donor', GUEST: 'guest' };
const CAMPAIGN_STATUS = { DRAFT: 'draft', PENDING_REVIEW: 'pending_review', ACTIVE: 'active', PAUSED: 'paused', COMPLETED: 'completed', CANCELLED: 'cancelled', REJECTED: 'rejected', EXPIRED: 'expired' };
const CAMPAIGN_CATEGORIES = { INFRASTRUCTURE: 'infrastructure', EDUCATION: 'education', TECHNOLOGY: 'technology', HEALTH: 'health', COMMUNITY: 'community', EMERGENCY: 'emergency', RESEARCH: 'research', ARTS_CULTURE: 'arts_culture' };
const DONATION_STATUS = { PENDING: 'pending', PROCESSING: 'processing', SUCCESS: 'success', FAILED: 'failed', REFUNDED: 'refunded', CANCELLED: 'cancelled' };
const WITHDRAWAL_STATUS = { PENDING: 'pending', UNDER_REVIEW: 'under_review', APPROVED: 'approved', PROCESSING: 'processing', COMPLETED: 'completed', REJECTED: 'rejected', FAILED: 'failed' };
const KYC_STATUS = { NOT_SUBMITTED: 'not_submitted', PENDING: 'pending', APPROVED: 'approved', REJECTED: 'rejected', RESUBMIT: 'resubmit' };
const PAYMENT_GATEWAYS = { PAYSTACK: 'paystack', FLUTTERWAVE: 'flutterwave', HUBTEL: 'hubtel' };
const TRANSACTION_TYPES = { DONATION: 'donation', WITHDRAWAL: 'withdrawal', REFUND: 'refund', FEE: 'fee' };
const NOTIFICATION_TYPES = {
  DONATION_RECEIVED: 'donation_received', CAMPAIGN_APPROVED: 'campaign_approved', CAMPAIGN_REJECTED: 'campaign_rejected',
  CAMPAIGN_MILESTONE: 'campaign_milestone', CAMPAIGN_EXPIRED: 'campaign_expired', WITHDRAWAL_APPROVED: 'withdrawal_approved',
  WITHDRAWAL_REJECTED: 'withdrawal_rejected', WITHDRAWAL_COMPLETED: 'withdrawal_completed', KYC_APPROVED: 'kyc_approved',
  KYC_REJECTED: 'kyc_rejected', PASSWORD_RESET: 'password_reset', WELCOME: 'welcome', UPDATE_POSTED: 'update_posted',
};
const AUDIT_ACTIONS = {
  USER_REGISTERED: 'user_registered', USER_LOGIN: 'user_login', USER_LOGOUT: 'user_logout', USER_UPDATED: 'user_updated',
  USER_DELETED: 'user_deleted', USER_SUSPENDED: 'user_suspended', CAMPAIGN_CREATED: 'campaign_created',
  CAMPAIGN_UPDATED: 'campaign_updated', CAMPAIGN_APPROVED: 'campaign_approved', CAMPAIGN_REJECTED: 'campaign_rejected',
  CAMPAIGN_DELETED: 'campaign_deleted', DONATION_MADE: 'donation_made', DONATION_REFUNDED: 'donation_refunded',
  WITHDRAWAL_REQUESTED: 'withdrawal_requested', WITHDRAWAL_APPROVED: 'withdrawal_approved',
  WITHDRAWAL_REJECTED: 'withdrawal_rejected', KYC_SUBMITTED: 'kyc_submitted', KYC_REVIEWED: 'kyc_reviewed',
  SETTINGS_UPDATED: 'settings_updated', ADMIN_ACTION: 'admin_action',
};
const PLATFORM_FEES = { PERCENTAGE: 5, MIN_AMOUNT_GHS: 1, MAX_AMOUNT_GHS: 50000, WITHDRAWAL_MIN_GHS: 50 };
const PAGINATION = { DEFAULT_PAGE: 1, DEFAULT_LIMIT: 20, MAX_LIMIT: 100 };
const CAMPAIGN_LIMITS = { TITLE_MAX: 100, STORY_MAX: 10000, MAX_IMAGES: 5, MAX_DURATION_DAYS: 365, MIN_GOAL_GHS: 100, MAX_GOAL_GHS: 10000000 };
const TOKEN_EXPIRY = { EMAIL_VERIFY: 24 * 60 * 60 * 1000, PASSWORD_RESET: 60 * 60 * 1000, INVITATION: 7 * 24 * 60 * 60 * 1000 };
module.exports = { ROLES, CAMPAIGN_STATUS, CAMPAIGN_CATEGORIES, DONATION_STATUS, WITHDRAWAL_STATUS, KYC_STATUS, PAYMENT_GATEWAYS, TRANSACTION_TYPES, NOTIFICATION_TYPES, AUDIT_ACTIONS, PLATFORM_FEES, PAGINATION, CAMPAIGN_LIMITS, TOKEN_EXPIRY };
