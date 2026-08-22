# Ticket Booking System

A full-stack movie/concert ticket booking platform implementing:

- Customer, organiser, and admin role-based authentication
- Venue and seat-layout management
- Movie/concert event creation
- Per-category event pricing
- Visual seat map with AVAILABLE / HELD / BOOKED states
- 10-minute configurable seat holds
- Transactional row locking to prevent double-holds
- Automatic hold expiry with BullMQ + Redis
- Real-time seat updates with Socket.IO
- Booking and cancellation
- Category-specific FIFO waitlists
- Time-limited waitlist offers
- QR-code ticket generation
- Email delivery through Resend or console fallback
- Organiser booking/revenue dashboard
- Customer registration and category waitlist UI
- Docker Compose for PostgreSQL + Redis
- API documentation and Prisma database schema

## Stack

Frontend: React + Vite + TypeScript + Socket.IO client  
Backend: Node.js + Express + TypeScript + Prisma  
Database: PostgreSQL  
Jobs: Redis + BullMQ  
Realtime: Socket.IO  
QR: qrcode  
Email: Resend (optional; console fallback when not configured)

## Requirements

- Node.js 20+
- npm 10+
- Docker Desktop (recommended for local PostgreSQL and Redis)

## 1. Start infrastructure

```bash
docker compose up -d postgres redis
```

## 2. Backend

```bash
cd backend
cp .env.example .env
npm install
npx prisma generate
npx prisma migrate dev --name init
npm run seed
npm run dev
```

Backend runs on `http://localhost:4000`.

The seed creates:

- Admin: `admin@example.com` / `Admin@123`
- Organiser: `organiser@example.com` / `Organiser@123`
- Customer: `customer@example.com` / `Customer@123`
- A sample cinema venue
- A sample movie event
- Premium and Standard categories

## 3. Frontend

```bash
cd frontend
cp .env.example .env
npm install
npm run dev
```

Frontend runs on `http://localhost:5173`.

## 4. Environment variables

Backend `.env`:

```env
DATABASE_URL=postgresql://postgres:postgres@localhost:5432/ticket_booking
REDIS_URL=redis://localhost:6379
JWT_SECRET=change-this-in-production
PORT=4000
FRONTEND_URL=http://localhost:5173
HOLD_TTL_MINUTES=10
WAITLIST_OFFER_TTL_MINUTES=10
RESEND_API_KEY=
EMAIL_FROM=tickets@example.com
```

Frontend `.env`:

```env
VITE_API_URL=http://localhost:4000/api
VITE_SOCKET_URL=http://localhost:4000
```

If `RESEND_API_KEY` is empty, the backend logs email contents instead of sending them. This keeps local development free.

## Architecture

```text
React/Vite
   |
   | REST + Socket.IO
   v
Express API
   |
   +---- Prisma ---- PostgreSQL
   |
   +---- BullMQ ---- Redis
   |
   +---- QRCode
   |
   +---- Resend (optional)
```

## Seat-hold concurrency

A hold is created inside a PostgreSQL transaction. The target `event_seats` rows are locked using `SELECT ... FOR UPDATE`.

The transaction then:

1. Reloads the selected seat rows.
2. Treats expired HELD rows as available.
3. Rejects any currently HELD or BOOKED row.
4. Sets all selected rows to HELD with a UUID hold token and expiry timestamp.
5. Commits atomically.

Two concurrent requests for the same seat therefore cannot both succeed.

## Hold TTL

Each hold has `hold_expires_at`. A BullMQ delayed job is also created.

The worker re-checks the hold token and expiry. If the customer has not completed booking, the rows are changed from HELD to AVAILABLE and a Socket.IO event is emitted.

The expiry is also checked synchronously whenever a seat is read or modified. Therefore correctness does not depend solely on the scheduler being alive.

## Booking

Only the customer who owns an unexpired hold token can convert HELD seats to BOOKED. Booking, seat conversion, and booking-seat rows are committed in one transaction.

After commit, a QR code is generated using the booking reference and an email is sent asynchronously.

## Waitlist

Waitlists are FIFO within an event + seat category.

On cancellation:

1. The seat becomes AVAILABLE.
2. The backend finds the first waiting customer in that category.
3. A `WaitlistOffer` is created with a random token and expiry.
4. The customer receives an email containing the offer link.
5. A delayed BullMQ job expires the offer.
6. If the offer is not accepted, the next waiting customer receives the seat.

An offer is consumed transactionally, so it cannot be accepted twice.

## API overview

### Auth

- `POST /api/auth/register`
- `POST /api/auth/login`
- `GET /api/auth/me`

### Events

- `GET /api/events`
- `GET /api/events/:id`
- `POST /api/events` — organiser
- `GET /api/events/:id/seats`

### Holds

- `POST /api/events/:id/holds`
- `DELETE /api/holds/:token`

### Bookings

- `POST /api/bookings`
- `GET /api/bookings/me`
- `POST /api/bookings/:id/cancel`

### Waitlist

- `POST /api/events/:id/waitlist`
- `GET /api/events/:id/waitlist/me`
- `GET /api/waitlist/offers/:token`
- `POST /api/waitlist/offers/:token/accept`

### Organiser

- `GET /api/organiser/events/:id/summary`

### Admin

- `POST /api/admin/venues`
- `POST /api/admin/venues/:id/seats`

## Important security notes

For production:

- Replace development credentials.
- Use HTTPS.
- Put JWT in secure httpOnly cookies instead of localStorage.
- Configure a real Resend verified sender/domain.
- Add payment integration before treating booking as paid.
- Add rate limiting and audit logging.
- Add database backups and monitoring.

## Deployment

Frontend can be deployed to Vercel. Backend can be deployed to Render/Railway. PostgreSQL and Redis should be provisioned as managed services.

### Production deployment

Deploy the backend to Render or Railway with PostgreSQL and Redis add-ons. Deploy the frontend to Vercel with these environment variables:

- `VITE_API_URL` — backend API URL  
- `VITE_SOCKET_URL` — backend WebSocket URL  

Backend environment:

- `DATABASE_URL` — managed PostgreSQL  
- `REDIS_URL` — managed Redis  
- `JWT_SECRET` — strong random string  
- `FRONTEND_URL` — frontend URL  
- `RESEND_API_KEY` — verified Resend API key (optional; console fallback otherwise)  
- `HOLD_TTL_MINUTES` — seat hold duration (default 10)  
- `WAITLIST_OFFER_TTL_MINUTES` — offer window (default 10)  

Build commands:

- Backend: `npm install`, `npx prisma generate`, `npx prisma migrate deploy`, `npm run build`, `npm start`  
- Frontend: `npm install`, `npm run build`

Live demo URL once deployed (update here after provisioning).

## Demo flow

1. Login as customer.
2. Open the seeded movie.
3. Select seats and hold them.
4. Open the same event in another browser/incognito window.
5. Observe the held seats become unavailable in real time.
6. Wait for TTL or release the hold.
7. Cancel a booking.
8. Join the waitlist before cancellation in another customer account.
9. Observe the time-limited waitlist offer.
10. Accept the offer and verify BOOKED status and QR ticket.

## System design write-up

### Seat hold and TTL

Seats are modeled per event using `EventSeat`, rather than storing status on the venue seat itself. This means the same physical venue can host many shows while every show has independent availability. A customer hold stores a UUID token and `holdExpiresAt`. Hold creation runs inside a PostgreSQL transaction and locks selected rows with `FOR UPDATE`. Expired holds are treated as available before a new hold is accepted. A BullMQ delayed job is created for every hold and releases it after the configured TTL. Expiry is also checked synchronously during reads and mutations so correctness does not depend entirely on a background worker.

### Concurrency prevention

The critical operation is the transition from AVAILABLE to HELD. The backend never relies on the browser's seat-map state. It locks the relevant event-seat rows inside a database transaction, reloads their current status, validates ownership/expiry, and updates them atomically. A second transaction targeting the same seat must wait for the first transaction and then sees the new HELD or BOOKED state. Booking uses the same transaction approach and verifies the hold token and expiry before converting all seats to BOOKED. This prevents double-holds and partial multi-seat bookings.

### Waitlist assignment

A waitlist is scoped to an event and seat category and is processed FIFO using creation order. When a booking is cancelled, its seats become available and the system finds the earliest waiting customer for the matching category. A secure random offer token and expiry timestamp are created. The customer receives an email containing a time-limited link. The offer is accepted transactionally, converting the offered seat to BOOKED and removing the waitlist entry. A delayed job expires unused offers. On expiry, the seat is offered to the next waiting customer. This makes cancellation automatically useful instead of leaving released inventory idle.

### Realtime and ticket delivery

Socket.IO broadcasts seat-status changes to all clients connected to an event room. The frontend therefore updates held, released, booked, and cancelled seats without requiring a refresh. Once a booking transaction commits, a unique booking reference is generated and encoded into a QR code. The QR is attached to the confirmation email. Email delivery is isolated from the booking transaction so a temporary email-provider failure cannot roll back a valid booking.
