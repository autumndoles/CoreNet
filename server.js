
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

const CORENET_ADMIN_USERNAME =
    (process.env.CORENET_ADMIN_USERNAME || "Austin")
        .trim()
        .toLowerCase();

const SESSION_DURATION = 7 * 24 * 60 * 60 * 1000;

if (!CORENET_SESSION_SECRET) {
    console.warn(
        "WARNING: CORENET_SESSION_SECRET is not configured."
    );
}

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
        
    // CHANNEL STORAGE

    await db.execute(`
        CREATE TABLE IF NOT EXISTS channels (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            description TEXT NOT NULL DEFAULT '',
            active INTEGER NOT NULL DEFAULT 1,
            created_at TEXT NOT NULL
        )
    `);

    const defaultChannels = [
        {
            id: 1,
            name: "ARCADE",
            description: "Classic arcade action"
        },
        {
            id: 2,
            name: "ADVENTURE",
            description: "Explore new worlds"
        },
        {
            id: 3,
            name: "CHAOS",
            description: "Anything can happen"
        }
    ];

    for (const channel of defaultChannels) {
        await db.execute({
            sql: `
                INSERT OR IGNORE INTO channels (
                    id,
                    name,
                    description,
                    active,
                    created_at
                )
                VALUES (?, ?, ?, 1, ?)
            `,
            args: [
                channel.id,
                channel.name,
                channel.description,
                new Date().toISOString()
            ]
        });
    }

    console.log("Channel database ready.");

    `);

    // DATABASE MIGRATIONS

    const columns = await db.execute(
        "PRAGMA table_info(games)"
    );

    const columnNames = columns.rows.map(
        column => String(column.name)
    );

    if (!columnNames.includes("removed_at")) {
        await db.execute(`
            ALTER TABLE games
            ADD COLUMN removed_at TEXT
        `);

        console.log("Database migration: removed_at added.");
    }

    if (!columnNames.includes("removal_reason")) {
        await db.execute(`
            ALTER TABLE games
            ADD COLUMN removal_reason TEXT
        `);

        console.log("Database migration: removal_reason added.");
    }

    await db.execute(`
        CREATE INDEX IF NOT EXISTS idx_games_channel
        ON games(channel)
    `);

    // EMERGENCY BROADCAST STORAGE

    await db.execute(`
        CREATE TABLE IF NOT EXISTS emergency_broadcast (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            enabled INTEGER NOT NULL DEFAULT 0,
            message TEXT NOT NULL DEFAULT '',
            updated_at TEXT NOT NULL
        )
    `);

    await db.execute({
        sql: `
            INSERT OR IGNORE INTO emergency_broadcast
            (id, enabled, message, updated_at)
            VALUES (1, 0, '', ?)
        `,
        args: [new Date().toISOString()]
    });

    console.log("CoreNet database connected.");
    console.log("Games table ready.");
    console.log("Emergency broadcast table ready.");
}


// =====================================================
// CHANNEL DEFINITIONS
// =====================================================

async function getActiveChannels() {
    const result = await db.execute(`
        SELECT id, name, description
        FROM channels
        WHERE active = 1
        ORDER BY id ASC
    `);

    return result.rows.map(row => ({
        id: Number(row.id),
        name: String(row.name),
        description: String(row.description || "")
    }));
}

function normalizeChannelId(value) {
    const match = String(value || "").match(/^\s*(\d+)/);

    if (!match) return null;

    return Number(match[1]);
}

// =====================================================
// LOAD ACTIVE GAMES FROM TURSO
// =====================================================

async function getGamesForChannels(channels) {
    const result = await db.execute(`
        SELECT id, title, channel
        FROM games
        WHERE removed_at IS NULL
        ORDER BY created_at ASC
    `);

    const gamesByChannel = new Map();

    for (const channel of channels) {
        gamesByChannel.set(channel.id, []);
    }

    for (const row of result.rows) {
        const channelId = normalizeChannelId(row.channel);

        if (!gamesByChannel.has(channelId)) {
            continue;
        }

        gamesByChannel.get(channelId).push({
            id: String(row.id),
            title: String(row.title),
            url:
                "/api/import/games/" +
                encodeURIComponent(String(row.id)) +
                "/play"
        });
    }

    return gamesByChannel;
}


    const gamesByChannel = new Map();

    for (const channel of channels) {
        gamesByChannel.set(channel.id, []);
    }

    for (const row of result.rows) {
        const channelId = normalizeChannelId(row.channel);

        if (!gamesByChannel.has(channelId)) {
            continue;
        }

        gamesByChannel.get(channelId).push({
            id: String(row.id),
            title: String(row.title),
            url:
                "/api/import/games/" +
                encodeURIComponent(String(row.id)) +
                "/play"
        });
    }

    return gamesByChannel;
}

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
            expectedSignature,
            actualSignature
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

    try {
        return decodeURIComponent(
            entry.substring(name.length + 1)
        );
    } catch {
        return null;
    }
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

function isAdmin(req) {
    const user = getAuthenticatedUser(req);

    return Boolean(
        user &&
        String(user.username).trim().toLowerCase() ===
            CORENET_ADMIN_USERNAME
    );
}

// =====================================================
// EMERGENCY BROADCAST HELPERS
// =====================================================

async function getEmergencyBroadcast() {
    const result = await db.execute(`
        SELECT enabled, message, updated_at
        FROM emergency_broadcast
        WHERE id = 1
    `);

    const row = result.rows[0];

    return {
        enabled: Boolean(row && Number(row.enabled)),
        message: String(row?.message || ""),
        updatedAt: row?.updated_at || null
    };
}

// =====================================================
// ADMIN: EMERGENCY BROADCAST
// =====================================================

app.get("/api/emergency", async (req, res) => {
    try {
        res.json({
            success: true,
            emergencyBroadcast: await getEmergencyBroadcast()
        });
    } catch (error) {
        console.error("Emergency status error:", error);

        res.status(500).json({
            success: false,
            message: "Unable to load emergency broadcast status."
        });
    }
});

app.post("/api/admin/emergency", async (req, res) => {
    try {
        if (!isAdmin(req)) {
            return res.status(403).json({
                success: false,
                message: "Administrator access required."
            });
        }

        const { enabled, message } = req.body || {};

        if (typeof enabled !== "boolean") {
            return res.status(400).json({
                success: false,
                message: "A valid enabled value is required."
            });
        }

        if (typeof message !== "string") {
            return res.status(400).json({
                success: false,
                message: "A broadcast message is required."
            });
        }

        const cleanMessage = message.trim();

        if (cleanMessage.length > 500) {
            return res.status(400).json({
                success: false,
                message: "Broadcast messages cannot exceed 500 characters."
            });
        }

        if (enabled && !cleanMessage) {
            return res.status(400).json({
                success: false,
                message: "Enter a message before activating the broadcast."
            });
        }

        const updatedAt = new Date().toISOString();

        await db.execute({
            sql: `
                UPDATE emergency_broadcast
                SET enabled = ?, message = ?, updated_at = ?
                WHERE id = 1
            `,
            args: [
                enabled ? 1 : 0,
                cleanMessage,
                updatedAt
            ]
        });

        res.json({
            success: true,
            emergencyBroadcast: {
                enabled,
                message: cleanMessage,
                updatedAt
            }
        });

    } catch (error) {
        console.error("Emergency broadcast update error:", error);

        res.status(500).json({
            success: false,
            message: "Unable to update emergency broadcast."
        });
    }
});

// =====================================================
// ADMIN: PERMANENT GAME DELETION
// =====================================================

app.delete("/api/import/games/:id", async (req, res) => {
    try {
        if (!isAdmin(req)) {
            return res.status(403).json({
                success: false,
                message: "Administrator access required."
            });
        }

        const gameId = String(req.params.id || "").trim();

        if (!gameId) {
            return res.status(400).json({
                success: false,
                message: "A game ID is required."
            });
        }

        const result = await db.execute({
            sql: "DELETE FROM games WHERE id = ?",
            args: [gameId]
        });

        if (Number(result.rowsAffected) === 0) {
            return res.status(404).json({
                success: false,
                message: "Game not found."
            });
        }

        res.json({
            success: true,
            message: "Game permanently deleted."
        });

    } catch (error) {
        console.error("Permanent game deletion error:", error);

        res.status(500).json({
            success: false,
            message: "Unable to permanently delete this game."
        });
    }
});

// =====================================================
// GAME IMPORTER
// =====================================================

const createGameImporter = require("./game-importer");

app.use(
    "/api/import",
    createGameImporter({
        db,
        getAuthenticatedUser,
        adminUsername: CORENET_ADMIN_USERNAME
    })
);

// =====================================================
// CHANNEL MANAGER
// =====================================================

const createChannelManager = require("./channel-manager");

app.use(
    "/api/admin/channels",
    createChannelManager({
        db,
        getAuthenticatedUser,
        adminUsername: CORENET_ADMIN_USERNAME
    })
);

// =====================================================
// SCHEDULE ENGINE
// =====================================================

function getCurrentProgram(channel, games, now) {
    const slot = Math.floor(now / ROTATION_LENGTH);

    const startTime = slot * ROTATION_LENGTH;
    const endTime = startTime + ROTATION_LENGTH;

    if (!games || games.length === 0) {
        return {
            title: "NO PROGRAM SCHEDULED",
            url: null,
            gameId: null,
            startsAt: new Date(startTime).toISOString(),
            endsAt: new Date(endTime).toISOString(),
            nextGame: "NO UPCOMING PROGRAM"
        };
    }

    const gameIndex = slot % games.length;
    const game = games[gameIndex];

    const nextGame = games[
        (gameIndex + 1) % games.length
    ];

    return {
        title: game.title,
        url: game.url,
        gameId: game.id,
        startsAt: new Date(startTime).toISOString(),
        endsAt: new Date(endTime).toISOString(),
        nextGame: nextGame.title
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

app.get("/api/channels", async (req, res) => {
    try {
        const now = Date.now();

        const [
            channels,
            emergencyBroadcast
        ] = await Promise.all([
            getActiveChannels(),
            getEmergencyBroadcast()
        ]);

        const gamesByChannel = await getGamesForChannels(channels);

        const result = channels.map(channel => ({
            id: channel.id,
            name: channel.name,
            description: channel.description,
            currentProgram: getCurrentProgram(
                channel,
                gamesByChannel.get(channel.id),
                now
            )
        }));

        res.json({
            success: true,
            serverTime: new Date(now).toISOString(),
            rotationMinutes: ROTATION_LENGTH / 60000,
            emergencyBroadcast,
            channels: result
        });

    } catch (error) {
        console.error("Channel guide error:", error);

        res.status(500).json({
            success: false,
            message: "Unable to load the channel guide."
        });
    }
});

// =====================================================
// API: INDIVIDUAL CHANNEL
// =====================================================

app.get("/api/channels/:id", async (req, res) => {
    try {
        const channelId = Number(req.params.id);

        const channels = await getActiveChannels();

        const channel = channels.find(
            item => item.id === channelId
        );

        if (!channel) {
            return res.status(404).json({
                success: false,
                message: "Channel not found."
            });
        }

        const [
            gamesByChannel,
            emergencyBroadcast
        ] = await Promise.all([
            getGamesForChannels(channels),
            getEmergencyBroadcast()
        ]);

        res.json({
            success: true,
            emergencyBroadcast,
            channel: {
                id: channel.id,
                name: channel.name,
                description: channel.description,
                currentProgram: getCurrentProgram(
                    channel,
                    gamesByChannel.get(channel.id),
                    Date.now()
                )
            }
        });

    } catch (error) {
        console.error("Individual channel error:", error);

        res.status(500).json({
            success: false,
            message: "Unable to load this channel."
        });
    }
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
            console.log("Dynamic game lineup: enabled");
            console.log(`Admin account: ${CORENET_ADMIN_USERNAME}`);
            console.log("Soft game removal: enabled");
            console.log("Permanent game deletion: enabled");
            console.log("Emergency broadcast: enabled");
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
