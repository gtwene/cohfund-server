// ═══════════════════════════════════════════════
//  FIRESTORE SECURITY RULES
//  Deploy with: firebase deploy --only firestore:rules
// ═══════════════════════════════════════════════
//
// firestore.rules:
//
// rules_version = '2';
// service cloud.firestore {
//   match /databases/{database}/documents {
//
//     function isAuthenticated() {
//       return request.auth != null;
//     }
//     function isAdmin() {
//       return isAuthenticated() &&
//         get(/databases/$(database)/documents/users/$(request.auth.uid)).data.role
//         in ['admin', 'super_admin'];
//     }
//     function isOwner(userId) {
//       return isAuthenticated() && request.auth.uid == userId;
//     }
//
//     // Users — only own data or admins
//     match /users/{userId} {
//       allow read: if isOwner(userId) || isAdmin();
//       allow write: if isAdmin();
//       allow update: if isOwner(userId) &&
//         request.resource.data.diff(resource.data).affectedKeys()
//           .hasOnly(['firstName','lastName','phone','bio','isAnonymous','notificationPreferences','updatedAt']);
//     }
//
//     // Campaigns — public read for active, write via Admin SDK only
//     match /campaigns/{campaignId} {
//       allow read: if resource.data.status == 'active' || isAdmin() ||
//         (isAuthenticated() && resource.data.ownerId == request.auth.uid);
//       allow write: if isAdmin();
//     }
//
//     // Donations — donors can see own, admins see all
//     match /donations/{donationId} {
//       allow read: if isAdmin() ||
//         (isAuthenticated() && resource.data.donorId == request.auth.uid);
//       allow write: if isAdmin();
//     }
//
//     // Withdrawals — owner + admins
//     match /withdrawals/{withdrawalId} {
//       allow read: if isAdmin() ||
//         (isAuthenticated() && resource.data.requestedBy == request.auth.uid);
//       allow write: if isAdmin();
//     }
//
//     // Campaign updates — public read
//     match /campaign_updates/{updateId} {
//       allow read: if true;
//       allow write: if isAdmin();
//     }
//
//     // Notifications — own only
//     match /notifications/{notifId} {
//       allow read, update: if isAuthenticated() && resource.data.userId == request.auth.uid;
//       allow write: if isAdmin();
//     }
//
//     // KYC — admin only
//     match /kyc_documents/{kycId} {
//       allow read, write: if isAdmin();
//     }
//
//     // Audit logs — super admin only
//     match /audit_logs/{logId} {
//       allow read, write: if isAdmin();
//     }
//
//     // Settings — super admin only
//     match /settings/{settingId} {
//       allow read: if isAuthenticated();
//       allow write: if isAdmin();
//     }
//
//     // Transactions — admin only
//     match /transactions/{txId} {
//       allow read, write: if isAdmin();
//     }
//
//     // Payment references — internal use only
//     match /payment_references/{refId} {
//       allow read, write: if isAdmin();
//     }
//   }
// }

// ═══════════════════════════════════════════════
//  RECOMMENDED FIRESTORE INDEXES (firestore.indexes.json)
// ═══════════════════════════════════════════════
const INDEXES = {
  indexes: [
    { collectionGroup: 'campaigns', fields: [{ fieldPath: 'status', order: 'ASCENDING' }, { fieldPath: 'createdAt', order: 'DESCENDING' }] },
    { collectionGroup: 'campaigns', fields: [{ fieldPath: 'status', order: 'ASCENDING' }, { fieldPath: 'category', order: 'ASCENDING' }, { fieldPath: 'createdAt', order: 'DESCENDING' }] },
    { collectionGroup: 'campaigns', fields: [{ fieldPath: 'status', order: 'ASCENDING' }, { fieldPath: 'isFeatured', order: 'ASCENDING' }, { fieldPath: 'createdAt', order: 'DESCENDING' }] },
    { collectionGroup: 'campaigns', fields: [{ fieldPath: 'ownerId', order: 'ASCENDING' }, { fieldPath: 'createdAt', order: 'DESCENDING' }] },
    { collectionGroup: 'donations', fields: [{ fieldPath: 'campaignId', order: 'ASCENDING' }, { fieldPath: 'status', order: 'ASCENDING' }, { fieldPath: 'paidAt', order: 'DESCENDING' }] },
    { collectionGroup: 'donations', fields: [{ fieldPath: 'donorId', order: 'ASCENDING' }, { fieldPath: 'createdAt', order: 'DESCENDING' }] },
    { collectionGroup: 'withdrawals', fields: [{ fieldPath: 'requestedBy', order: 'ASCENDING' }, { fieldPath: 'createdAt', order: 'DESCENDING' }] },
    { collectionGroup: 'withdrawals', fields: [{ fieldPath: 'campaignId', order: 'ASCENDING' }, { fieldPath: 'status', order: 'ASCENDING' }] },
    { collectionGroup: 'notifications', fields: [{ fieldPath: 'userId', order: 'ASCENDING' }, { fieldPath: 'createdAt', order: 'DESCENDING' }] },
    { collectionGroup: 'audit_logs', fields: [{ fieldPath: 'userId', order: 'ASCENDING' }, { fieldPath: 'createdAt', order: 'DESCENDING' }] },
    { collectionGroup: 'campaign_updates', fields: [{ fieldPath: 'campaignId', order: 'ASCENDING' }, { fieldPath: 'createdAt', order: 'DESCENDING' }] },
  ],
};

module.exports = INDEXES;
