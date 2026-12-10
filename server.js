
const express = require("express");
const path = require("path");

const app = express();
const PORT = process.env.PORT || 3000;

// =====================================================
// CORENET CONFIGURATION
// =====================================================

const ROTATION_LENGTH = 30 * 60 * 1000;

app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));

// =====================================================
// INITIAL CHANNEL LINEUPS
// These are placeholders until the schedule manager
// is built.
// =====================================================

const channels = [
    {
        id: 1,
        name: "ARCADE",
        description: "Classic arcade action",
        games: [
            { title: "Game One", url: null },
            { title: "Game Two", url: null },
            { title: "Game Three", url: null }
        ]
    },
    {
        id: 2,
        name: "ADVENTURE",
        description: "Explore new worlds",
        games: [
            { title: "Adventure One", url: null },
            { title: "Adventure Two", url: null }
        ]
    },
    {
        id: 3,
        name: "CHAOS",
        description: "Anything can happen",
        games: [
            { title: "Chaos One", url: null },
            { title: "Chaos Two", url: null }
        ]
    }
];

// =====================================================
// SCHEDULE ENGINE
// Every channel advances to its next game at the same
// server-calculated 30-minute boundary.
// =====================================================

function getCurrentProgram(channel, now) {
    const slot = Math.floor(now / ROTATION_LENGTH);
    const gameIndex = slot % channel.games.length;

    const startTime = slot * ROTATION_LENGTH;
    const endTime = startTime + ROTATION_LENGTH;

    const game = channel.games[gameIndex];

    return {
        title: game.title,
        url: game.url,
        startsAt: new Date(startTime).toISOString(),
        endsAt: new Date(endTime).toISOString(),
        nextGame: channel.games[
            (gameIndex + 1) % channel.games.length
        ].title
    };
}

// =====================================================
// API: SERVER HEALTH
// =====================================================

app.get("/api/health", (req, res) => {
    res.json({
        success: true,
        service: "CoreNet",
        status: "online",
        serverTime: new Date().toISOString()
    });
});

// =====================================================
// API: CHANNEL GUIDE
// =====================================================

app.get("/api/channels", (req, res) => {
    const now = Date.now();

    const result = channels.map(channel => ({
        id: channel.id,
        name: channel.name,
        description: channel.description,
        currentProgram: getCurrentProgram(channel, now)
    }));

    res.json({
        success: true,
        serverTime: new Date(now).toISOString(),
        rotationMinutes: 30,
        channels: result
    });
});

// =====================================================
// API: INDIVIDUAL CHANNEL
// =====================================================

app.get("/api/channels/:id", (req, res) => {
    const channelId = Number(req.params.id);

    const channel = channels.find(
        item => item.id === channelId
    );

    if (!channel) {
        return res.status(404).json({
            success: false,
            message: "Channel not found."
        });
    }

    res.json({
        success: true,
        channel: {
            id: channel.id,
            name: channel.name,
            description: channel.description,
            currentProgram: getCurrentProgram(
                channel,
                Date.now()
            )
        }
    });
});

// =====================================================
// FALLBACK
// =====================================================

app.use((req, res) => {
    res.status(404).json({
        success: false,
        message: "CoreNet resource not found."
    });
});

// =====================================================
// START SERVER
// =====================================================

app.listen(PORT, "0.0.0.0", () => {
    console.log("--------------------------------");
    console.log("        CORENET ONLINE");
    console.log("--------------------------------");
    console.log(`Port: ${PORT}`);
    console.log("Channel rotation: 30 minutes");
    console.log("API: /api/health");
    console.log("API: /api/channels");
    console.log("--------------------------------");
});
