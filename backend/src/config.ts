import "dotenv/config";

export const config = {
  port: Number(process.env.PORT || 4000),
  databaseUrl: process.env.DATABASE_URL!,
  redisUrl: process.env.REDIS_URL || "redis://localhost:6379",
  jwtSecret: process.env.JWT_SECRET || "development-secret",
  frontendUrl: process.env.FRONTEND_URL || "http://localhost:5173",
  holdTtlMinutes: Number(process.env.HOLD_TTL_MINUTES || 10),
  offerTtlMinutes: Number(process.env.WAITLIST_OFFER_TTL_MINUTES || 10),
  resendApiKey: process.env.RESEND_API_KEY || "",
  emailFrom: process.env.EMAIL_FROM || "tickets@example.com"
};
