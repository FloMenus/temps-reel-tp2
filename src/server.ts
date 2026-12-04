import express from "express";
import cors from "cors";
import { Server } from "socket.io";
import type { Participant, Poll, Vote } from "./types";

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

type Reply = { ok: boolean; room?: string; poll?: Poll; error?: string };

const ROOMS =["JS", "PHP", "Python"];

const participants = new Map<string, Participant>();

const polls: Poll[] = [];
let nextPollId = 1;

const votes: Vote[] = [];

function findOpenPoll(room: string) {
    return polls.find((p) => p.room === room && p.open);
}

function getResults(poll: Poll) {
    const results: Record<string, number> = {};
    for (const choice of poll.choices) {
        results[choice] = 0;
    }
    for (const vote of votes) {
        if (vote.pollId === poll.id) {
            results[vote.choice] = (results[vote.choice] ?? 0) + 1;
        }
    }
    return results;
}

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
        sendStats();

        const poll = findOpenPoll(room);
        if (poll) {
            socket.emit("poll:opened", { poll, results: getResults(poll) });
        }
    });

    socket.on("poll:vote", (data: { pollId: number; choice: string }, ack: (reply: Reply) => void) => {
        const poll = polls.find((p) => p.id === data.pollId);
        if (!poll) {
            return ack({ ok: false, error: "Sondage inconnu" });
        }
        if (!poll.open) {
            return ack({ ok: false, error: "Le sondage est clos" });
        }
        if (participant.room !== poll.room) {
            return ack({ ok: false, error: "Tu n'es pas dans la salle de ce sondage" });
        }
        if (!poll.choices.includes(data.choice)) {
            return ack({ ok: false, error: "Choix inconnu" });
        }
        if (votes.some((v) => v.pollId === poll.id && v.pseudo === pseudo)) {
            return ack({ ok: false, error: "Tu as déjà voté pour ce sondage" });
        }

        votes.push({ pollId: poll.id, pseudo, choice: data.choice });
        ack({ ok: true, poll });

        io.to(poll.room).emit("poll:results", { poll, results: getResults(poll) });
        sendPolls();
        sendStats();
    });

    socket.on("disconnect", () => {
        participants.delete(pseudo);
        if (participant.room) sendMembers(participant.room);
        sendStats();
        console.log("Parti :", pseudo);
    });
});

const admin = io.of("/admin");

function sendPolls() {
    admin.emit("polls", polls.map((poll) => ({ ...poll, results: getResults(poll) })));
}

function sendStats() {
    const stats = ROOMS.map((room) => {
        let present = 0;
        for (const p of participants.values()) {
            if (p.room === room) present++;
        }
        const poll = findOpenPoll(room);
        const voted = poll ? votes.filter((v) => v.pollId === poll.id).length : 0;
        return { room, present, voted, hasPoll: poll !== undefined };
    });
    admin.emit("stats", stats);
}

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
    sendPolls();
    sendStats();

    socket.on("poll:open", (data: { room: string; question: string; choices: string[] }, ack: (reply: Reply) => void) => {
        if (!ROOMS.includes(data.room)) {
            return ack({ ok: false, error: "Salle inconnue" });
        }
        if (typeof data.question !== "string" || data.question.trim() === "") {
            return ack({ ok: false, error: "La question est vide" });
        }
        if (!Array.isArray(data.choices)) {
            return ack({ ok: false, error: "Les choix sont manquants" });
        }
        const choices = data.choices
            .filter((c) => typeof c === "string")
            .map((c) => c.trim())
            .filter((c) => c !== "");
        if (choices.length < 2 || choices.length > 4) {
            return ack({ ok: false, error: "Il faut entre 2 et 4 choix" });
        }
        if (new Set(choices).size !== choices.length) {
            return ack({ ok: false, error: "Deux choix sont identiques" });
        }
        if (findOpenPoll(data.room)) {
            return ack({ ok: false, error: `Un sondage est déjà ouvert dans la salle ${data.room}` });
        }

        const poll: Poll = {
            id: nextPollId++,
            room: data.room,
            question: data.question.trim(),
            choices,
            open: true,
        };
        polls.push(poll);
        ack({ ok: true, poll });

        io.to(poll.room).emit("poll:opened", { poll, results: getResults(poll) });
        sendPolls();
        sendStats();
    });

    socket.on("poll:close", (room: string, ack: (reply: Reply) => void) => {
        const poll = findOpenPoll(room);
        if (!poll) {
            return ack({ ok: false, error: `Aucun sondage ouvert dans la salle ${room}` });
        }
        poll.open = false;
        ack({ ok: true, poll });

        io.to(room).emit("poll:closed", { poll, results: getResults(poll) });
        sendPolls();
        sendStats();
    });

    socket.on("disconnect", () => {
        console.log("Animateur parti :", socket.id);
    });
});
