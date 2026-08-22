import { Router } from "express";
import { z } from "zod";
import { Role, EventSeatStatus } from "@prisma/client";
import crypto from "crypto";
import { prisma } from "./db";
import { Prisma } from "@prisma/client";
import { auth, AuthRequest, hashPassword, requireRole, signToken, verifyPassword } from "./auth";
import { config } from "./config";
import { holdQueue, assignNextWaitlist } from "./queue";
import QRCode from "qrcode";
import { sendEmail } from "./email";

export const router = Router();

router.post("/auth/register", async (req, res) => {
  const schema = z.object({ name: z.string().min(2), email: z.email(), password: z.string().min(8) });
  const body = schema.parse(req.body);
  const exists = await prisma.user.findUnique({ where: { email: body.email.toLowerCase() } });
  if (exists) return res.status(409).json({ error: "Email already registered" });
  const user = await prisma.user.create({
    data: { name: body.name, email: body.email.toLowerCase(), passwordHash: await hashPassword(body.password) }
  });
  res.status(201).json({ token: signToken(user), user: { id: user.id, name: user.name, email: user.email, role: user.role } });
});

router.post("/auth/login", async (req, res) => {
  const body = z.object({ email: z.email(), password: z.string() }).parse(req.body);
  const user = await prisma.user.findUnique({ where: { email: body.email.toLowerCase() } });
  if (!user || !(await verifyPassword(body.password, user.passwordHash))) return res.status(401).json({ error: "Invalid credentials" });
  res.json({ token: signToken(user), user: { id: user.id, name: user.name, email: user.email, role: user.role } });
});

router.get("/auth/me", auth, async (req: AuthRequest, res) => {
  const user = await prisma.user.findUnique({ where: { id: req.user!.id }, select: { id: true, name: true, email: true, role: true } });
  res.json(user);
});

router.get("/events", async (req, res) => {
  const q = String(req.query.q || "");
  const type = req.query.type as any;
  const events = await prisma.event.findMany({
    where: {
      ...(q ? { title: { contains: q, mode: "insensitive" } } : {}),
      ...(type ? { type } : {})
    },
    include: { venue: true, categoryPrices: { include: { category: true } } },
    orderBy: { date: "asc" }
  });
  res.json(events);
});

router.get("/events/:id", async (req, res) => {
  const event = await prisma.event.findUnique({
    where: { id: req.params.id },
    include: { venue: true, categoryPrices: { include: { category: true } } }
  });
  if (!event) return res.status(404).json({ error: "Event not found" });
  res.json(event);
});

router.get("/events/:id/seats", async (req, res) => {
  const now = new Date();
  const event = await prisma.event.findUnique({
    where: { id: req.params.id },
    include: {
      eventSeats: {
        include: { seat: { include: { category: true } } }
      }
    }
  });
  if (!event) return res.status(404).json({ error: "Event not found" });

  const expired = event.eventSeats.filter(s => s.status === "HELD" && s.holdExpiresAt && s.holdExpiresAt <= now);
  if (expired.length) {
    await prisma.eventSeat.updateMany({
      where: { id: { in: expired.map(s => s.id) } },
      data: { status: "AVAILABLE", holdToken: null, holdExpiresAt: null }
    });
  }

  res.json(event.eventSeats.map(s => ({
    id: s.id,
    row: s.seat.row,
    number: s.seat.number,
    category: s.seat.category.name,
    categoryId: s.seat.categoryId,
    status: expired.some(e => e.id === s.id) ? "AVAILABLE" : s.status
  })).sort((a,b) => a.row.localeCompare(b.row) || a.number - b.number));
});

router.post("/events", auth, requireRole(Role.ORGANISER), async (req: AuthRequest, res) => {
  const body = z.object({
    title: z.string().min(2),
    type: z.enum(["MOVIE", "CONCERT"]),
    description: z.string().optional(),
    date: z.coerce.date(),
    venueId: z.string(),
    prices: z.array(z.object({ categoryId: z.string(), price: z.number().nonnegative() })).min(1)
  }).parse(req.body);

  const venue = await prisma.venue.findUnique({ where: { id: body.venueId }, include: { seats: true } });
  if (!venue) return res.status(404).json({ error: "Venue not found" });

  const event = await prisma.$transaction(async tx => {
    const e = await tx.event.create({
      data: {
        title: body.title,
        type: body.type,
        description: body.description,
        date: body.date,
        venueId: body.venueId,
        organiserId: req.user!.id,
        categoryPrices: { create: body.prices }
      }
    });
    await tx.eventSeat.createMany({ data: venue.seats.map(s => ({ eventId: e.id, seatId: s.id })) });
    return e;
  });
  res.status(201).json(event);
});

router.post("/events/:id/holds", auth, async (req: AuthRequest, res) => {
  const body = z.object({ eventSeatIds: z.array(z.string()).min(1).max(12) }).parse(req.body);
  const token = crypto.randomUUID();
  const expiresAt = new Date(Date.now() + config.holdTtlMinutes * 60_000);

  try {
    const held = await prisma.$transaction(async tx => {
      const rows = await Promise.all(body.eventSeatIds.map(id =>
        tx.eventSeat.findUnique({ where: { id }, include: { seat: true } })
      ));
      if (rows.some(r => !r || r.eventId !== req.params.id)) throw new Error("Invalid seat");
      const ids = rows.map(r => r!.id);

      // Lock every requested row. PostgreSQL serializes simultaneous attempts.
      const lockedIds = Prisma.join(ids);
      await tx.$queryRaw`SELECT id FROM "EventSeat" WHERE id IN (${lockedIds}) FOR UPDATE`;

      const current = await tx.eventSeat.findMany({ where: { id: { in: ids } } });
      const now = new Date();
      const unavailable = current.filter(s =>
        s.status === EventSeatStatus.BOOKED ||
        (s.status === EventSeatStatus.HELD && !!s.holdExpiresAt && s.holdExpiresAt > now)
      );
      if (unavailable.length) throw new Error("One or more seats are unavailable");

      await tx.eventSeat.updateMany({
        where: { id: { in: ids } },
        data: { status: EventSeatStatus.HELD, holdToken: token, holdExpiresAt: expiresAt }
      });
      return ids;
    });

    await holdQueue.add("expire", { eventId: req.params.id, holdToken: token }, {
      delay: config.holdTtlMinutes * 60_000,
      removeOnComplete: true,
      removeOnFail: 100
    });

    req.app.get("io").to(`event:${req.params.id}`).emit("seats:updated", {
      eventId: req.params.id, seatIds: held, status: "HELD", expiresAt
    });

    res.status(201).json({ holdToken: token, expiresAt, eventSeatIds: held });
  } catch (e: any) {
    res.status(409).json({ error: e.message || "Unable to hold seats" });
  }
});

router.delete("/holds/:token", auth, async (req: AuthRequest, res) => {
  const rows = await prisma.eventSeat.findMany({ where: { holdToken: req.params.token, status: "HELD" } });
  if (!rows.length) return res.status(404).json({ error: "Hold not found" });
  await prisma.eventSeat.updateMany({
    where: { id: { in: rows.map(r => r.id) }, status: "HELD", holdToken: req.params.token },
    data: { status: "AVAILABLE", holdToken: null, holdExpiresAt: null }
  });
  req.app.get("io").to(`event:${rows[0].eventId}`).emit("seats:updated", {
    eventId: rows[0].eventId, seatIds: rows.map(r => r.id), status: "AVAILABLE"
  });
  res.json({ released: rows.map(r => r.id) });
});

router.post("/bookings", auth, async (req: AuthRequest, res) => {
  const body = z.object({ eventId: z.string(), holdToken: z.string() }).parse(req.body);
  let booking: any;

  try {
    booking = await prisma.$transaction(async tx => {
      const now = new Date();
      const rows = await tx.eventSeat.findMany({
        where: { eventId: body.eventId, holdToken: body.holdToken, status: "HELD" },
        include: { seat: true }
      });
      if (!rows.length || rows.some(r => !r.holdExpiresAt || r.holdExpiresAt <= now)) throw new Error("Hold expired");
      const event = await tx.event.findUnique({
        where: { id: body.eventId },
        include: { categoryPrices: true }
      });
      if (!event) throw new Error("Event not found");

      const prices = new Map(event.categoryPrices.map(p => [p.categoryId, Number(p.price)]));
      const total = rows.reduce((sum, r) => sum + (prices.get(r.seat.categoryId) || 0), 0);
      const reference = `TB-${crypto.randomBytes(5).toString("hex").toUpperCase()}`;

      const b = await tx.booking.create({
        data: {
          reference,
          eventId: body.eventId,
          customerId: req.user!.id,
          totalAmount: total,
          seats: { create: rows.map(r => ({ eventSeatId: r.id })) }
        }
      });

      await tx.eventSeat.updateMany({
        where: { id: { in: rows.map(r => r.id) }, status: "HELD", holdToken: body.holdToken },
        data: { status: "BOOKED", holdToken: null, holdExpiresAt: null }
      });
      return { ...b, seatIds: rows.map(r => r.id) };
    });
  } catch (e: any) {
    return res.status(409).json({ error: e.message || "Booking failed" });
  }

  const user = await prisma.user.findUnique({ where: { id: req.user!.id } });
  if (user) {
    const qr = await QRCode.toDataURL(booking.reference);
    await sendEmail(
      user.email,
      `Ticket confirmed: ${booking.reference}`,
      `<h2>Booking confirmed</h2><p>Reference: <strong>${booking.reference}</strong></p><p>Total: ₹${Number(booking.totalAmount).toFixed(2)}</p><p>Your QR ticket is attached.</p>`,
      { filename: `${booking.reference}.png`, content: qr.split(",")[1] }
    );
  }

  req.app.get("io").to(`event:${body.eventId}`).emit("seats:updated", {
    eventId: body.eventId, seatIds: booking.seatIds, status: "BOOKED"
  });

  res.status(201).json(booking);
});

router.get("/bookings/me", auth, async (req: AuthRequest, res) => {
  const bookings = await prisma.booking.findMany({
    where: { customerId: req.user!.id },
    include: { event: { include: { venue: true } }, seats: { include: { eventSeat: { include: { seat: true } } } } },
    orderBy: { createdAt: "desc" }
  });
  res.json(bookings);
});

router.post("/bookings/:id/cancel", auth, async (req: AuthRequest, res) => {
  const booking = await prisma.booking.findFirst({
    where: { id: req.params.id, customerId: req.user!.id, status: "CONFIRMED" },
    include: { seats: true }
  });
  if (!booking) return res.status(404).json({ error: "Booking not found" });

  await prisma.$transaction(async tx => {
    await tx.booking.update({ where: { id: booking.id }, data: { status: "CANCELLED", cancelledAt: new Date() } });
    await tx.eventSeat.updateMany({
      where: { id: { in: booking.seats.map(s => s.eventSeatId) } },
      data: { status: "AVAILABLE", holdToken: null, holdExpiresAt: null }
    });
  });

  for (const s of booking.seats) await assignNextWaitlist(s.eventSeatId);

  req.app.get("io").to(`event:${booking.eventId}`).emit("seats:updated", {
    eventId: booking.eventId, seatIds: booking.seats.map(s => s.eventSeatId), status: "AVAILABLE"
  });

  res.json({ message: "Booking cancelled" });
});

router.post("/events/:id/waitlist", auth, async (req: AuthRequest, res) => {
  const body = z.object({ categoryId: z.string() }).parse(req.body);
  const existing = await prisma.waitlist.findFirst({
    where: { eventId: req.params.id, categoryId: body.categoryId, customerId: req.user!.id, status: { in: ["WAITING", "OFFERED"] } }
  });
  if (existing) return res.status(409).json({ error: "Already on waitlist" });

  const entry = await prisma.waitlist.create({
    data: { eventId: req.params.id, categoryId: body.categoryId, customerId: req.user!.id }
  });
  res.status(201).json(entry);
});

router.get("/events/:id/waitlist/me", auth, async (req: AuthRequest, res) => {
  const entries = await prisma.waitlist.findMany({
    where: { eventId: req.params.id, customerId: req.user!.id },
    include: { category: true, offer: true },
    orderBy: { createdAt: "desc" }
  });
  res.json(entries);
});

router.get("/waitlist/offers/:token", auth, async (req: AuthRequest, res) => {
  const offer = await prisma.waitlistOffer.findUnique({
    where: { token: req.params.token },
    include: { eventSeat: { include: { seat: { include: { category: true } } } }, waitlist: { include: { event: true } } }
  });
  if (!offer || offer.customerId !== req.user!.id) return res.status(404).json({ error: "Offer not found" });
  if (offer.status !== "ACTIVE" || offer.expiresAt <= new Date()) return res.status(410).json({ error: "Offer expired" });
  res.json(offer);
});

router.post("/waitlist/offers/:token/accept", auth, async (req: AuthRequest, res) => {
  const token = req.params.token;
  let booking: any;
  try {
    booking = await prisma.$transaction(async tx => {
      const offer = await tx.waitlistOffer.findUnique({
        where: { token },
        include: { eventSeat: true, waitlist: true }
      });
      if (!offer || offer.customerId !== req.user!.id || offer.status !== "ACTIVE" || offer.expiresAt <= new Date()) {
        throw new Error("Offer expired or invalid");
      }

      const seat = await tx.eventSeat.findUnique({ where: { id: offer.eventSeatId } });
      if (!seat || seat.status !== "AVAILABLE") throw new Error("Seat is no longer available");

      const event = await tx.event.findUnique({
        where: { id: seat.eventId },
        include: { categoryPrices: true }
      });
      const price = Number(event!.categoryPrices.find(p => p.categoryId === offer.waitlist.categoryId)?.price || 0);
      const reference = `TB-${crypto.randomBytes(5).toString("hex").toUpperCase()}`;

      const b = await tx.booking.create({
        data: {
          reference,
          eventId: seat.eventId,
          customerId: req.user!.id,
          totalAmount: price,
          seats: { create: { eventSeatId: seat.id } }
        }
      });

      await tx.eventSeat.update({
        where: { id: seat.id },
        data: { status: "BOOKED", holdToken: null, holdExpiresAt: null }
      });
      await tx.waitlistOffer.update({ where: { id: offer.id }, data: { status: "ACCEPTED" } });
      await tx.waitlist.update({ where: { id: offer.waitlistId }, data: { status: "FULFILLED" } });
      return b;
    });
  } catch (e: any) {
    return res.status(409).json({ error: e.message });
  }

  const user = await prisma.user.findUnique({ where: { id: req.user!.id } });
  if (user) {
    const qr = await QRCode.toDataURL(booking.reference);
    await sendEmail(user.email, `Waitlist ticket confirmed: ${booking.reference}`,
      `<h2>Your waitlist booking is confirmed</h2><p>Reference: ${booking.reference}</p>`,
      { filename: `${booking.reference}.png`, content: qr.split(",")[1] });
  }

  res.status(201).json(booking);
});

router.get("/organiser/events/:id/summary", auth, requireRole(Role.ORGANISER, Role.ADMIN), async (req: AuthRequest, res) => {
  const event = await prisma.event.findUnique({ where: { id: req.params.id }, include: { categoryPrices: true, bookings: true } });
  if (!event) return res.status(404).json({ error: "Event not found" });
  if (req.user!.role === Role.ORGANISER && event.organiserId !== req.user!.id) return res.status(403).json({ error: "Forbidden" });

  const confirmed = event.bookings.filter(b => b.status === "CONFIRMED");
  res.json({
    eventId: event.id,
    title: event.title,
    confirmedBookings: confirmed.length,
    cancelledBookings: event.bookings.length - confirmed.length,
    revenue: confirmed.reduce((s, b) => s + Number(b.totalAmount), 0)
  });
});

router.post("/admin/venues", auth, requireRole(Role.ADMIN), async (req, res) => {
  const body = z.object({
    name: z.string().min(2),
    categories: z.array(z.string().min(1)).min(1)
  }).parse(req.body);

  const venue = await prisma.$transaction(async tx => {
    const v = await tx.venue.create({ data: { name: body.name } });
    for (const name of body.categories) await tx.seatCategory.create({ data: { venueId: v.id, name } });
    return v;
  });
  res.status(201).json(venue);
});

router.post("/admin/venues/:id/seats", auth, requireRole(Role.ADMIN), async (req, res) => {
  const body = z.object({
    seats: z.array(z.object({ row: z.string().min(1), number: z.number().int().positive(), categoryId: z.string() }))
  }).parse(req.body);
  const venue = await prisma.venue.findUnique({ where: { id: req.params.id } });
  if (!venue) return res.status(404).json({ error: "Venue not found" });
  await prisma.seat.createMany({ data: body.seats.map(s => ({ ...s, venueId: req.params.id })) });
  res.status(201).json({ created: body.seats.length });
});
