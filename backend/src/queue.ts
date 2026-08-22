import { Queue, Worker } from "bullmq";
import IORedis from "ioredis";
import { prisma } from "./db";
import { config } from "./config";
import { sendEmail } from "./email";
import crypto from "crypto";

const connection = new IORedis(config.redisUrl, { maxRetriesPerRequest: null });

export const holdQueue = new Queue("hold-expiry", { connection });
export const offerQueue = new Queue("offer-expiry", { connection });

export function startWorkers(io: any) {
  new Worker("hold-expiry", async (job) => {
    const { eventId, holdToken } = job.data;
    const now = new Date();

    const released = await prisma.$transaction(async (tx) => {
      const seats = await tx.eventSeat.findMany({
        where: { eventId, holdToken, status: "HELD" }
      });
      const valid = seats.filter((s) => s.holdExpiresAt && s.holdExpiresAt <= now);
      if (!valid.length) return [];

      await tx.eventSeat.updateMany({
        where: { id: { in: valid.map((s) => s.id) }, status: "HELD", holdToken },
        data: { status: "AVAILABLE", holdToken: null, holdExpiresAt: null }
      });
      return valid.map((s) => s.id);
    });

    if (released.length) io.to(`event:${eventId}`).emit("seats:updated", { eventId, seatIds: released, status: "AVAILABLE" });
  }, { connection });

  new Worker("offer-expiry", async (job) => {
    const { token } = job.data;
    const now = new Date();

    const result = await prisma.$transaction(async (tx) => {
      const offer = await tx.waitlistOffer.findUnique({
        where: { token },
        include: { waitlist: true, eventSeat: true }
      });
      if (!offer || offer.status !== "ACTIVE" || offer.expiresAt > now) return null;

      await tx.waitlistOffer.update({ where: { id: offer.id }, data: { status: "EXPIRED" } });
      await tx.waitlist.update({ where: { id: offer.waitlistId }, data: { status: "WAITING" } });
      return offer;
    });

    if (result) {
      await assignNextWaitlist(result.eventSeatId);
    }
  }, { connection });
}

export async function assignNextWaitlist(eventSeatId: string) {
  const result = await prisma.$transaction(async (tx) => {
    const seat = await tx.eventSeat.findUnique({
      where: { id: eventSeatId },
      include: { seat: true }
    });
    if (!seat || seat.status !== "AVAILABLE") return null;

    const waitlist = await tx.waitlist.findFirst({
      where: {
        eventId: seat.eventId,
        categoryId: seat.seat.categoryId,
        status: "WAITING"
      },
      orderBy: { createdAt: "asc" },
      include: { customer: true }
    });
    if (!waitlist) return null;

    const token = crypto.randomUUID();
    const expiresAt = new Date(Date.now() + config.offerTtlMinutes * 60_000);

    await tx.waitlist.update({ where: { id: waitlist.id }, data: { status: "OFFERED" } });
    await tx.waitlistOffer.create({
      data: {
        waitlistId: waitlist.id,
        eventSeatId,
        customerId: waitlist.customerId,
        token,
        expiresAt
      }
    });

    return { waitlist, token, expiresAt };
  });

  if (result) {
    const link = `${config.frontendUrl}/waitlist-offer/${result.token}`;
    await sendEmail(
      result.waitlist.customer.email,
      "A ticket is available for you",
      `<h2>Your waitlist ticket is available</h2><p>You have ${config.offerTtlMinutes} minutes to complete the booking.</p><p><a href="${link}">Complete booking</a></p>`
    );
    await offerQueue.add("expire", { token: result.token }, { delay: config.offerTtlMinutes * 60_000, removeOnComplete: true });
  }
}
