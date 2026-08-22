import { PrismaClient, Role, EventType, EventSeatStatus } from "@prisma/client";
import bcrypt from "bcryptjs";

const prisma = new PrismaClient();

async function main() {
  await prisma.waitlistOffer.deleteMany();
  await prisma.waitlist.deleteMany();
  await prisma.bookingSeat.deleteMany();
  await prisma.booking.deleteMany();
  await prisma.eventSeat.deleteMany();
  await prisma.eventCategoryPrice.deleteMany();
  await prisma.event.deleteMany();
  await prisma.seat.deleteMany();
  await prisma.seatCategory.deleteMany();
  await prisma.venue.deleteMany();
  await prisma.user.deleteMany();

  const password = async (p: string) => bcrypt.hash(p, 10);

  const [admin, organiser, customer] = await Promise.all([
    prisma.user.create({ data: { name: "Admin", email: "admin@example.com", passwordHash: await password("Admin@123"), role: Role.ADMIN } }),
    prisma.user.create({ data: { name: "Demo Organiser", email: "organiser@example.com", passwordHash: await password("Organiser@123"), role: Role.ORGANISER } }),
    prisma.user.create({ data: { name: "Demo Customer", email: "customer@example.com", passwordHash: await password("Customer@123"), role: Role.CUSTOMER } })
  ]);

  const venue = await prisma.venue.create({ data: { name: "City Cinema Hall" } });
  const premium = await prisma.seatCategory.create({ data: { name: "Premium", venueId: venue.id } });
  const standard = await prisma.seatCategory.create({ data: { name: "Standard", venueId: venue.id } });

  const seats = [];
  for (const row of ["A", "B", "C", "D", "E"]) {
    for (let n = 1; n <= 8; n++) {
      seats.push({
        row,
        number: n,
        venueId: venue.id,
        categoryId: row === "A" || row === "B" ? premium.id : standard.id
      });
    }
  }
  await prisma.seat.createMany({ data: seats });

  const event = await prisma.event.create({
    data: {
      title: "Demo Movie Night",
      type: EventType.MOVIE,
      description: "Seeded event for demonstrating seat holds, realtime updates and waitlists.",
      date: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
      venueId: venue.id,
      organiserId: organiser.id
    }
  });

  await prisma.eventCategoryPrice.createMany({
    data: [
      { eventId: event.id, categoryId: premium.id, price: 450 },
      { eventId: event.id, categoryId: standard.id, price: 250 }
    ]
  });

  const venueSeats = await prisma.seat.findMany({ where: { venueId: venue.id } });
  await prisma.eventSeat.createMany({
    data: venueSeats.map((s) => ({
      eventId: event.id,
      seatId: s.id,
      status: EventSeatStatus.AVAILABLE
    }))
  });

  console.log("Seed complete");
  console.log("Admin: admin@example.com / Admin@123");
  console.log("Organiser: organiser@example.com / Organiser@123");
  console.log("Customer: customer@example.com / Customer@123");
  console.log("Event:", event.id);
}

main().catch(console.error).finally(() => prisma.$disconnect());
