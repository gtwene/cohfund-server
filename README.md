# COH Fundraising Committee — Backend API

A production-grade, fully secured REST API for the College of Humanities Fundraising Committee crowdfunding platform. Built with Node.js, Express, Firebase Admin SDK, and a pluggable payment gateway architecture.

---

## Tech Stack

| Layer | Technology |
|---|---|
| Runtime | Node.js 18+ |
| Framework | Express.js |
| Database | Firebase Firestore |
| Auth | JWT (Access + Refresh tokens) |
| Storage | Firebase Storage |
| Payment (default) | Paystack |
| Payment (alt) | Flutterwave, Hubtel |
| Email | Nodemailer (SendGrid) |
| Image processing | Sharp |
| Jobs | node-cron |
| Security | Helmet, CORS, HPP, rate limiting, HMAC |

---

## Project Structure

```
cohfund-server/
├── server.js                 # Entry point
├── app.js                    # Express config + middleware
├── config/
│   ├── firebase.js           # Firebase Admin SDK init
│   ├── constants.js          # Roles, statuses, limits
│   └── firestore-rules.js    # Firestore security rules
├── routes/
│   └── index.js              # All routes
├── controllers/
│   └── index.js              # All controllers
├── services/
│   ├── authService.js        # Auth, tokens, email verify
│   ├── campaignService.js    # Campaign CRUD + approval
│   ├── donationService.js    # Donations + webhook
│   ├── withdrawalService.js  # Withdrawals + payouts
│   ├── userService.js        # Profile, KYC, admin
│   ├── adminService.js       # Dashboard, reports, settings
│   ├── notificationService.js
│   ├── emailService.js       # All email templates
│   ├── auditService.js       # Audit trail
│   └── storageService.js     # Firebase Storage
├── payment-gateways/
│   ├── base.js               # Abstract gateway interface
│   ├── index.js              # GatewayFactory
│   ├── paystack.js           # Paystack (default)
│   ├── flutterwave.js        # Flutterwave (alt)
│   └── hubtel.js             # Hubtel MoMo (alt)
├── middleware/
│   ├── auth.js               # JWT auth + role guards
│   └── index.js              # Rate limiters, error handler, upload
├── utils/
│   ├── logger.js             # Winston logger
│   ├── response.js           # Standardised API responses
│   ├── encryption.js         # AES-256-GCM, HMAC, tokens
│   └── helpers.js            # Pagination, currency, slugify
├── jobs/
│   └── index.js              # Cron jobs
├── .env.example
└── package.json
```

---

## Quick Start

### 1. Install dependencies
```bash
npm install
```

### 2. Set up environment
```bash
cp .env.example .env
# Fill in your Firebase, Paystack, and email credentials
```

### 3. Firebase setup
- Create a Firebase project at https://console.firebase.google.com
- Enable Firestore Database
- Enable Firebase Storage
- Create a service account and download the JSON key
- Copy `project_id`, `client_email`, and `private_key` into `.env`

### 4. Paystack setup
- Sign up at https://paystack.com
- Get your secret key from Settings > API Keys & Webhooks
- Add webhook URL: `https://your-domain.com/api/v1/webhooks/paystack`

### 5. Run the server
```bash
# Development
npm run dev

# Production
npm start
```

---

## API Endpoints

### Auth  `/api/v1/auth`
| Method | Path | Auth | Description |
|---|---|---|---|
| POST | `/register` | No | Register new user |
| POST | `/login` | No | Login |
| POST | `/refresh-token` | No | Refresh JWT tokens |
| GET | `/verify-email/:token` | No | Verify email |
| POST | `/forgot-password` | No | Request password reset |
| POST | `/reset-password/:token` | No | Reset password |
| POST | `/change-password` | Yes | Change password |
| GET | `/me` | Yes | Get current user |

### Campaigns  `/api/v1/campaigns`
| Method | Path | Auth | Description |
|---|---|---|---|
| GET | `/` | Optional | List campaigns (filterable) |
| POST | `/` | Yes | Create campaign |
| GET | `/:id` | Optional | Get campaign |
| PUT | `/:id` | Yes | Update campaign |
| DELETE | `/:id` | Yes | Delete campaign |
| PATCH | `/:id/review` | Admin | Approve/reject |
| POST | `/:id/cover` | Yes | Upload cover image |
| POST | `/:id/updates` | Yes | Post campaign update |
| GET | `/:id/updates` | No | Get campaign updates |
| GET | `/:id/donors` | No | Get donor wall |

### Donations  `/api/v1/donations`
| Method | Path | Auth | Description |
|---|---|---|---|
| POST | `/initiate` | Optional | Initiate donation |
| GET | `/verify/:reference` | No | Verify after payment |
| GET | `/` | Admin | List all donations |
| POST | `/:reference/refund` | Admin | Refund donation |

### Withdrawals  `/api/v1/withdrawals`
| Method | Path | Auth | Description |
|---|---|---|---|
| POST | `/` | Yes | Request withdrawal |
| GET | `/` | Yes | List withdrawals |
| GET | `/banks` | No | Get supported banks |
| POST | `/resolve-account` | Yes | Verify bank account |
| PATCH | `/:id/review` | Admin | Approve/reject |

### Users  `/api/v1/users`
| Method | Path | Auth | Description |
|---|---|---|---|
| GET | `/dashboard` | Yes | Campaign owner dashboard |
| GET | `/profile` | Yes | Get own profile |
| PUT | `/profile` | Yes | Update profile |
| POST | `/avatar` | Yes | Upload avatar |
| POST | `/kyc` | Yes | Submit KYC |
| GET | `/my-donations` | Yes | Donation history |
| GET | `/notifications` | Yes | Notifications |

### Admin  `/api/v1/admin`
| Method | Path | Auth | Description |
|---|---|---|---|
| GET | `/dashboard` | Admin | Platform stats |
| GET | `/users` | Admin | List all users |
| PATCH | `/users/:id/status` | Admin | Suspend/activate |
| PATCH | `/users/:id/role` | Super Admin | Change role |
| PATCH | `/users/:id/kyc` | Admin | Review KYC |
| GET | `/audit-logs` | Admin | Audit trail |
| POST | `/reports` | Admin | Generate report |
| GET | `/settings` | Admin | Platform settings |
| PUT | `/settings` | Super Admin | Update settings |
| POST | `/gateways/switch` | Super Admin | Switch payment gateway |

### Webhooks  `/api/v1/webhooks`
| Method | Path | Description |
|---|---|---|
| POST | `/paystack` | Paystack payment events |
| POST | `/flutterwave` | Flutterwave payment events |

---

## Security Features

- **JWT** with short-lived access tokens (7d) + refresh tokens (30d)
- **AES-256-GCM** encryption for sensitive fields
- **HMAC-SHA512** webhook signature verification
- **Helmet** security headers
- **CORS** whitelist-only
- **Rate limiting** — general (100/15min), auth (10/15min), donations (30/hr)
- **Speed limiting** — progressive delay after 50 req/15min
- **HPP** — HTTP Parameter Pollution protection
- **Input validation** — Joi schema validation on all routes
- **Audit trail** — every significant action logged to Firestore
- **Role-based access control** — 4 roles: donor, campaign_owner, admin, super_admin
- **KYC gate** on withdrawals
- **Email verification** gate on campaign creation and withdrawals
- **Maintenance mode** — via platform settings

---

## Switching Payment Gateway

To switch from Paystack to Flutterwave, call:
```
POST /api/v1/admin/gateways/switch
{ "gateway": "flutterwave" }
```

Or set `ACTIVE_PAYMENT_GATEWAY=flutterwave` in `.env`.

To add a new gateway, extend `BaseGateway` in `payment-gateways/base.js` and register it in `payment-gateways/index.js`.

---

## Environment Variables

See `.env.example` for the full list.

---

## Deployment (Heroku)

```bash
heroku create cohfund-api
heroku config:set $(cat .env | grep -v ^# | xargs)
git push heroku main
```

Set your Paystack webhook URL to: `https://cohfund-api.herokuapp.com/api/v1/webhooks/paystack`
