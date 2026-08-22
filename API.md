# API Documentation

Base URL: `/api`

## Authentication

### POST /auth/register

```json
{"name":"Jane","email":"jane@example.com","password":"password123"}
```

### POST /auth/login

```json
{"email":"customer@example.com","password":"Customer@123"}
```

Returns a JWT token.

## Events

### GET /events

Optional query:

- `q`
- `type=MOVIE|CONCERT`

### GET /events/:id

Returns event, venue and category prices.

### GET /events/:id/seats

Returns per-show seat status.

## Seat Holds

### POST /events/:id/holds

Authorization: customer

```json
{"eventSeatIds":["event-seat-id-1","event-seat-id-2"]}
```

Returns:

```json
{
  "holdToken":"uuid",
  "expiresAt":"timestamp",
  "eventSeatIds":["..."]
}
```

### DELETE /holds/:token

Releases a customer's hold.

## Booking

### POST /bookings

```json
{
  "eventId":"event-id",
  "holdToken":"uuid"
}
```

The backend validates ownership and expiry and atomically converts the held seats to BOOKED.

### GET /bookings/me

Returns the authenticated customer's history.

### POST /bookings/:id/cancel

Cancels a confirmed booking and starts waitlist assignment.

## Waitlist

### POST /events/:id/waitlist

```json
{"categoryId":"category-id"}
```

### GET /events/:id/waitlist/me

Returns the customer's waitlist entries.

### GET /waitlist/offers/:token

Returns an active offer.

### POST /waitlist/offers/:token/accept

Accepts the offer and creates a booking transactionally.

## Organiser

### POST /events

```json
{
  "title":"Concert",
  "type":"CONCERT",
  "description":"Live show",
  "date":"2026-09-01T18:30:00.000Z",
  "venueId":"venue-id",
  "prices":[
    {"categoryId":"premium-id","price":1000},
    {"categoryId":"standard-id","price":500}
  ]
}
```

### GET /organiser/events/:id/summary

Returns confirmed bookings, cancellations and revenue.

## Admin

### POST /admin/venues

```json
{
  "name":"Main Hall",
  "categories":["Premium","Standard"]
}
```

### POST /admin/venues/:id/seats

```json
{
  "seats":[
    {"row":"A","number":1,"categoryId":"category-id"}
  ]
}
```

## Realtime events

Socket.IO:

```text
event:join(eventId)
event:leave(eventId)
```

Server broadcasts:

```text
seats:updated
{
  "eventId":"...",
  "seatIds":["..."],
  "status":"HELD|AVAILABLE|BOOKED"
}
```
