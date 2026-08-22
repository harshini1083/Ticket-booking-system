import express from "express";
import cors from "cors";
import { createServer } from "http";
import { Server } from "socket.io";
import { config } from "./config";
import { router } from "./routes";
import { startWorkers } from "./queue";

const app = express();
const httpServer = createServer(app);

app.use(cors({ origin: config.frontendUrl }));
app.use(express.json());

const io = new Server(httpServer, {
  cors: { origin: config.frontendUrl }
});

io.on("connection", socket => {
  socket.on("event:join", (eventId: string) => socket.join(`event:${eventId}`));
  socket.on("event:leave", (eventId: string) => socket.leave(`event:${eventId}`));
});

app.set("io", io);
app.get("/health", (_req, res) => res.json({ status: "ok" }));
app.use("/api", router);

startWorkers(io);

httpServer.listen(config.port, () => {
  console.log(`API listening on http://localhost:${config.port}`);
});
