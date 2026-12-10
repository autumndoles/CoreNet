
const express = require("express");
const path = require("path");
const crypto = require("crypto");
const { createClient } = require("@libsql/client");

const app = express();
const PORT = process.env.PORT || 3000;

// =====================================================
// CORENET CONFIGURATION
// =====================================================

const ROTATION_LENGTH = 30 * 60 * 1000;

const CORE_ACCOUNTS_URL =
    process.env.CORE_ACCOUNTS_URL ||
    "https://core-accounts.onrender.com";

const CORENET_SESSION_SECRET =
    process.env.CORENET_SESSION_SECRET;
const CORENET_SESSION_SECRET =
    process.env.CORENET_SESSION_SECRET;
if (!CORENET_SESSION_SECRET) {
    console.warn(
        "WARNING: CORENET_SESSION_SECRET is not configured."
    );
}

const SESSION_DURATION = 7 * 24 * 60 * 60 * 1000;

app.use(express.json({ limit: "1mb" }));
app.use(express.static(path.join(__dirname, "public")));

// =====================================================
// CORENET DATABASE
// =====================================================

if (
    !process.env.TURSO_DATABASE_URL ||
    !process.env.TURSO_AUTH_TOKEN
) {
    throw new Error(
        "CoreNet Turso database environment variables are missing."
    );
}

const db = createClient({
    url: process.env.TURSO_DATABASE_URL,
    authToken: process.env.TURSO_AUTH_TOKEN
});

async function initializeDatabase() {
    await db.execute(`
        CREATE TABLE IF NOT EXISTS games (
            id TEXT PRIMARY KEY,
            project_id TEXT NOT NULL,
            title TEXT NOT NULL,
            channel TEXT NOT NULL,
            html TEXT NOT NULL,
            imported_by TEXT NOT NULL,
            created_at TEXT NOT NULL
        )
    `);

    await db.execute(`
        CREATE INDEX IF NOT EXISTS idx_games_channel
        ON games(channel)
    `);

    console.log("CoreNet database connected.");
    console.log("Games table ready.");
}

// =====================================================
// INITIAL CHANNEL LINEUPS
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
// SECURE SESSION HELPERS
// =====================================================

function signSession(payload) {
    const encoded = Buffer
        .from(JSON.stringify(payload))
        .toString("base64url");

    const signature = crypto
        .createHmac("sha256", CORENET_SESSION_SECRET)
        .update(encoded)
        .digest("base64url");

    return `${encoded}.${signature}`;
}

function verifySession(token) {
    if (!token || !CORENET_SESSION_SECRET) {
        return null;
    }

    const parts = token.split(".");

    if (parts.length !== 2) {
        return null;
    }

    const [encoded, suppliedSignature] = parts;

    const expectedSignature = crypto
        .createHmac("sha256", CORENET_SESSION_SECRET)
        .update(encoded)
        .digest();

    let actualSignature;

    try {
        actualSignature = Buffer.from(
            suppliedSignature,
            "base64url"
        );
    } catch {
        return null;
    }

    if (
        actualSignature.length !== expectedSignature.length ||
        !crypto.timingSafeEqual(
            actualSignature,
            expectedSignature
        )
    ) {
        return null;
    }

    try {
        const payload = JSON.parse(
            Buffer.from(encoded, "base64url").toString()
        );

        if (
            !payload.id ||
            !payload.username ||
            !payload.expiresAt ||
            Date.now() > payload.expiresAt
        ) {
            return null;
        }

        return payload;
    } catch {
        return null;
    }
}

function getCookie(req, name) {
    const cookies = req.headers.cookie || "";

    const entry = cookies
        .split(";")
        .map(item => item.trim())
        .find(item => item.startsWith(`${name}=`));

    if (!entry) return null;

    return decodeURIComponent(
        entry.substring(name.length + 1)
    );
}

function setSessionCookie(res, user) {
    const token = signSession({
        id: String(user.id),
        username: String(user.username),
        expiresAt: Date.now() + SESSION_DURATION
    });

    res.setHeader(
        "Set-Cookie",
        `corenet_session=${encodeURIComponent(token)}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${Math.floor(SESSION_DURATION / 1000)}`
    );
}

function getAuthenticatedUser(req) {
    const token = getCookie(req, "corenet_session");
    return verifySession(token);
}
// =====================================================
// GAME IMPORTER
// =====================================================

const createGameImporter = require("./game-importer");

app.use(
    "/api/import",
    createGameImporter({
        db,
        getAuthenticatedUser
    })
);
// =====================================================
// SCHEDULE ENGINE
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
// AUTH: EXCHANGE CORE ACCOUNTS HANDOFF
// =====================================================

app.post("/api/auth/handoff", async (req, res) => {
    try {
        const { token } = req.body || {};

        if (
            typeof token !== "string" ||
            token.length < 20 ||
            token.length > 500
        ) {
            return res.status(400).json({
                success: false,
                message: "Invalid handoff token."
            });
        }

        const response = await fetch(
            `${CORE_ACCOUNTS_URL}/api/handoff/exchange`,
            {
                method: "POST",
                headers: {
                    "Content-Type": "application/json"
                },
                body: JSON.stringify({ token }),
                signal: AbortSignal.timeout(10000)
            }
        );

        const data = await response.json();

        if (!response.ok || !data.success || !data.user) {
            return res.status(401).json({
                success: false,
                message: "Core Accounts sign-in could not be verified."
            });
        }

        const user = data.user;

        if (!user.id || !user.username) {
            return res.status(502).json({
                success: false,
                message: "Core Accounts returned incomplete account information."
            });
        }

        if (!CORENET_SESSION_SECRET) {
            return res.status(500).json({
                success: false,
                message: "CoreNet session configuration is missing."
            });
        }

        setSessionCookie(res, user);

        return res.json({
            success: true,
            user: {
                id: String(user.id),
                username: String(user.username)
            }
        });

    } catch (error) {
        console.error("CoreNet handoff error:", error);

        return res.status(502).json({
            success: false,
            message: "Unable to contact Core Accounts."
        });
    }
});

// =====================================================
// AUTH: CURRENT USER
// =====================================================

app.get("/api/auth/me", (req, res) => {
    const user = getAuthenticatedUser(req);

    if (!user) {
        return res.json({
            success: true,
            authenticated: false
        });
    }

    res.json({
        success: true,
        authenticated: true,
        user: {
            id: user.id,
            username: user.username
        }
    });
});

// =====================================================
// AUTH: LOGOUT
// =====================================================

app.post("/api/auth/logout", (req, res) => {
    res.setHeader(
        "Set-Cookie",
        "corenet_session=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0"
    );

    res.json({
        success: true
    });
});

// =====================================================
// API: SERVER HEALTH
// =====================================================

app.get("/api/health", (req, res) => {
    res.json({
        success: true,
        service: "CoreNet",
        status: "online",
        serverTime: new Date().toISOString(),
        database: "connected"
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

async function startServer() {
    try {
        await initializeDatabase();

        app.listen(PORT, "0.0.0.0", () => {
            console.log("--------------------------------");
            console.log("        CORENET ONLINE");
            console.log("--------------------------------");
            console.log(`Port: ${PORT}`);
            console.log("Channel rotation: 30 minutes");
            console.log("Authentication: enabled");
            console.log("Database: connected");
            console.log("API: /api/health");
            console.log("API: /api/channels");
            console.log("--------------------------------");
        });

    } catch (error) {
        console.error("CoreNet startup failed:", error);
        process.exit(1);
    }
}

startServer();
