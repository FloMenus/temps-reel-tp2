import express from "express";
import cors from "cors";
import { Server } from "socket.io";
import type { Participant } from "./types";

const app = express();
app.use(cors());
app.use(express.json());
app.use(express.static("public"));

const PORT = Number(process.env.PORT) || 3000;

export const server = app.listen(PORT, () =>
    console.log(`http://localhost:${PORT}`));

const io = new Server(server, {
    cors: { origin: "*" },
});

type Reply = { ok: boolean; room?: string; error?: string };

const ROOMS =["JS", "PHP", "Python"];

const participants = new Map<string, Participant>();

function sendMembers(room: string) {
    const members: string[] = [];
    for (const p of participants.values()) {
        if (p.room === room) members.push(p.pseudo);
    }
    io.to(room).emit("room:members", members);
}

io.use((socket, next) => {
    const pseudo = socket.handshake.auth.pseudo;
    if (typeof pseudo !== "string" || pseudo.trim() === "") {
        return next(new Error("Pseudo manquant ou vide"));
    }
    if (participants.has(pseudo.trim())) {
        return next(new Error(`Le pseudo « ${pseudo.trim()} » est déjà pris`));
    }
    next();
});

io.on("connection", (socket) => {
    const pseudo: string = socket.handshake.auth.pseudo.trim();
    const participant: Participant = { pseudo, room: null };
    participants.set(pseudo, participant);
    console.log("Connecté :", pseudo, socket.id);

    socket.emit("session", participant);
    socket.emit("rooms", ROOMS);

    socket.on("room:join", (room: string, ack: (reply: Reply) => void) => {
        if (!ROOMS.includes(room)) {
            return ack({ ok: false, error: "Salle inconnue" });
        }
        const oldRoom = participant.room;
        if (oldRoom) {
            socket.leave(oldRoom);
        }
        socket.join(room);
        participant.room = room;
        ack({ ok: true, room });

        if (oldRoom) sendMembers(oldRoom);
        sendMembers(room);
    });

    socket.on("disconnect", () => {
        participants.delete(pseudo);
        if (participant.room) sendMembers(participant.room);
        console.log("Parti :", pseudo);
    });
});

const admin = io.of("/admin");

admin.use((socket, next) => {
    const token = socket.handshake.auth.token;
    if (!process.env.ADMIN_TOKEN || token !== process.env.ADMIN_TOKEN) {
        return next(new Error("Token animateur absent ou invalide"));
    }
    next();
});

admin.on("connection", (socket) => {
    console.log("Animateur connecté :", socket.id);
    socket.emit("rooms", ROOMS);

    socket.on("disconnect", () => {
        console.log("Animateur parti :", socket.id);
    });
});
