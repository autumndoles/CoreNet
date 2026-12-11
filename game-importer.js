
const express = require("express");
const crypto = require("crypto");
const Packager = require("@turbowarp/packager");

const router = express.Router();

const MAX_PROJECT_SIZE = 40 * 1024 * 1024;
const MAX_HTML_SIZE = 15 * 1024 * 1024;

const CHANNELS = ["01", "02", "03"];

const REMOVAL_REASONS = [
    "license",
    "inappropriate",
    "unavailable",
    "other"
];

let importInProgress = false;

// =====================================================
// GAME IMPORTER
// =====================================================

module.exports = function createGameImporter({
    db,
    getAuthenticatedUser,
    adminUsername
}) {

    // =================================================
    // DATABASE MIGRATIONS
    // =================================================

    const schemaReady = (async () => {
        const columns = await db.execute(
            "PRAGMA table_info(games)"
        );

        const existingColumns = columns.rows.map(
            column => column.name
        );

        const migrations = [
            {
                name: "removed_at",
                sql: "ALTER TABLE games ADD COLUMN removed_at TEXT"
            },
            {
                name: "removal_reason",
                sql: "ALTER TABLE games ADD COLUMN removal_reason TEXT"
            },
            {
                name: "removed_by",
                sql: "ALTER TABLE games ADD COLUMN removed_by TEXT"
            }
        ];

        for (const migration of migrations) {
            if (!existingColumns.includes(migration.name)) {
                await db.execute(migration.sql);
            }
        }

        await db.execute(`
            CREATE TABLE IF NOT EXISTS game_removal_history (
                id TEXT PRIMARY KEY,
                game_id TEXT NOT NULL,
                game_title TEXT NOT NULL,
                action TEXT NOT NULL,
                reason TEXT,
                performed_by TEXT NOT NULL,
                created_at TEXT NOT NULL
            )
        `);

        await db.execute(`
            CREATE TABLE IF NOT EXISTS broadcast_status (
                id INTEGER PRIMARY KEY CHECK (id = 1),
                active INTEGER NOT NULL DEFAULT 0,
                message TEXT NOT NULL DEFAULT '',
                updated_at TEXT,
                updated_by TEXT
            )
        `);

        await db.execute({
            sql: `
                INSERT OR IGNORE INTO broadcast_status (
                    id,
                    active,
                    message
                )
                VALUES (1, 0, '')
            `,
            args: []
        });

        console.log("CoreNet management database ready.");
    })();

    // =================================================
    // AUTHENTICATION
    // =================================================

    router.use((req, res, next) => {
        const user = getAuthenticatedUser(req);

        if (!user) {
            return res.status(401).json({
                success: false,
                message: "You must sign in."
            });
        }

        req.coreUser = user;
        next();
    });

    // =================================================
    // ADMIN CHECK
    // =================================================

    function requireAdmin(req, res, next) {
        const configuredAdmin = String(
            adminUsername ||
            process.env.CORENET_ADMIN_USERNAME ||
            "Austin"
        ).trim().toLowerCase();

        const currentUsername = String(
            req.coreUser.username || ""
        ).trim().toLowerCase();

        if (
            !configuredAdmin ||
            currentUsername !== configuredAdmin
        ) {
            return res.status(403).json({
                success: false,
                message: "Administrator access required."
            });
        }

        next();
    }

    // =================================================
    // DATABASE READY CHECK
    // =================================================

    async function waitForSchema(req, res, next) {
        try {
            await schemaReady;
            next();
        } catch (error) {
            console.error("CoreNet schema error:", error);

            res.status(500).json({
                success: false,
                message: "Database initialization failed."
            });
        }
    }

    router.use(waitForSchema);

    // =================================================
    // READ LIMITED RESPONSE
    // =================================================

    async function readLimited(response, maxSize) {
        const declaredSize = Number(
            response.headers.get("content-length")
        );

        if (
            Number.isFinite(declaredSize) &&
            declaredSize > maxSize
        ) {
            throw new Error("Downloaded file is too large.");
        }

        const chunks = [];
        let totalSize = 0;

        for await (const chunk of response.body) {
            totalSize += chunk.length;

            if (totalSize > maxSize) {
                throw new Error("Downloaded file is too large.");
            }

            chunks.push(Buffer.from(chunk));
        }

        return Buffer.concat(chunks);
    }

    // =================================================
    // SCRATCH URL VALIDATION
    // =================================================

    function getScratchProjectId(value) {
        if (typeof value !== "string" || value.length > 500) {
            return null;
        }

        try {
            const url = new URL(value);

            if (
                url.protocol !== "https:" ||
                url.hostname !== "scratch.mit.edu" ||
                url.username ||
                url.password ||
                url.port
            ) {
                return null;
            }

            const match = url.pathname.match(
                /^\/projects\/(\d+)\/?$/
            );

            return match ? match[1] : null;

        } catch {
            return null;
        }
    }

    // =================================================
    // IMPORT SCRATCH PROJECT
    // =================================================

    router.post("/scratch", requireAdmin, async (req, res) => {
        if (importInProgress) {
            return res.status(429).json({
                success: false,
                message: "Another game is currently being imported."
            });
        }

        const projectId = getScratchProjectId(req.body?.url);
        const channel = String(req.body?.channel || "");

        if (!projectId) {
            return res.status(400).json({
                success: false,
                message: "Enter a valid Scratch project URL."
            });
        }

        if (!CHANNELS.includes(channel)) {
            return res.status(400).json({
                success: false,
                message: "Invalid channel."
            });
        }

        importInProgress = true;

        try {
            const existing = await db.execute({
                sql: `
                    SELECT id
                    FROM games
                    WHERE project_id = ?
                    LIMIT 1
                `,
                args: [projectId]
            });

            if (existing.rows.length > 0) {
                return res.status(409).json({
                    success: false,
                    message: "This Scratch project has already been imported."
                });
            }

            const metadataResponse = await fetch(
                `https://api.scratch.mit.edu/projects/${projectId}`,
                {
                    signal: AbortSignal.timeout(15000)
                }
            );

            if (!metadataResponse.ok) {
                return res.status(404).json({
                    success: false,
                    message: "Scratch project could not be found or accessed."
                });
            }

            const metadataBuffer = await readLimited(
                metadataResponse,
                1024 * 1024
            );

            const metadata = JSON.parse(
                metadataBuffer.toString("utf8")
            );

            if (
                !metadata ||
                !metadata.project_token ||
                !metadata.title
            ) {
                return res.status(403).json({
                    success: false,
                    message: "This project is not publicly downloadable."
                });
            }

            const title = String(metadata.title).slice(0, 200);

            const downloadURL =
                `https://projects.scratch.mit.edu/${projectId}` +
                `?token=${encodeURIComponent(metadata.project_token)}`;

            const projectResponse = await fetch(
                downloadURL,
                {
                    signal: AbortSignal.timeout(60000)
                }
            );

            if (!projectResponse.ok) {
                throw new Error(
                    "Unable to download Scratch project data."
                );
            }

            const projectData = await readLimited(
                projectResponse,
                MAX_PROJECT_SIZE
            );

            console.log(`Importing: ${title} (${projectId})`);

            const loadedProject = await Packager.loadProject(
                projectData
            );

            const packager = new Packager.Packager();

            packager.project = loadedProject;

            const result = await packager.package();

            if (
                result.type !== "text/html" ||
                !result.data
            ) {
                throw new Error(
                    "TurboWarp did not produce an HTML game."
                );
            }

            const html = Buffer.from(result.data).toString("utf8");

            if (
                Buffer.byteLength(html, "utf8") >
                MAX_HTML_SIZE
            ) {
                throw new Error(
                    "The compiled game is too large for CoreNet storage."
                );
            }

            const gameId = crypto.randomUUID();
            const createdAt = new Date().toISOString();

            await db.execute({
                sql: `
                    INSERT INTO games (
                        id,
                        project_id,
                        title,
                        channel,
                        html,
                        imported_by,
                        created_at
                    )
                    VALUES (?, ?, ?, ?, ?, ?, ?)
                `,
                args: [
                    gameId,
                    projectId,
                    title,
                    channel,
                    html,
                    String(req.coreUser.id),
                    createdAt
                ]
            });

            console.log(`Game imported: ${title}`);

            return res.json({
                success: true,
                message: "Game imported successfully.",
                game: {
                    id: gameId,
                    projectId,
                    title,
                    channel,
                    createdAt
                }
            });

        } catch (error) {
            console.error("Game import error:", error);

            return res.status(500).json({
                success: false,
                message: error.message ||
                    "Game import failed."
            });

        } finally {
            importInProgress = false;
        }
    });

    // =================================================
    // LIST IMPORTED GAMES
    // =================================================

    router.get("/games", async (req, res) => {
        try {
            const channel = req.query.channel;

            let result;

            if (channel !== undefined) {
                if (!CHANNELS.includes(String(channel))) {
                    return res.status(400).json({
                        success: false,
                        message: "Invalid channel."
                    });
                }

                result = await db.execute({
                    sql: `
                        SELECT id, project_id, title,
                               channel, created_at,
                               removed_at, removal_reason,
                               removed_by
                        FROM games
                        WHERE channel = ?
                        ORDER BY created_at DESC
                    `,
                    args: [String(channel)]
                });

            } else {
                result = await db.execute(`
                    SELECT id, project_id, title,
                           channel, created_at,
                           removed_at, removal_reason,
                           removed_by
                    FROM games
                    ORDER BY created_at DESC
                `);
            }

            res.json({
                success: true,
                games: result.rows
            });

        } catch (error) {
            console.error("Game listing error:", error);

            res.status(500).json({
                success: false,
                message: "Unable to retrieve games."
            });
        }
    });

    // =================================================
    // GET GAME DETAILS
    // =================================================

    router.get("/games/:id", async (req, res) => {
        try {
            const result = await db.execute({
                sql: `
                    SELECT id, project_id, title,
                           channel, created_at,
                           removed_at, removal_reason,
                           removed_by
                    FROM games
                    WHERE id = ?
                    LIMIT 1
                `,
                args: [req.params.id]
            });

            if (result.rows.length === 0) {
                return res.status(404).json({
                    success: false,
                    message: "Game not found."
                });
            }

            res.json({
                success: true,
                game: result.rows[0]
            });

        } catch (error) {
            console.error("Game lookup error:", error);

            res.status(500).json({
                success: false,
                message: "Unable to retrieve game."
            });
        }
    });

    // =================================================
    // REMOVE GAME FROM LIBRARY
    // =================================================

    router.post(
        "/games/:id/remove",
        requireAdmin,
        async (req, res) => {
            try {
                const reason = String(
                    req.body?.reason || ""
                ).trim();

                const details = String(
                    req.body?.details || ""
                ).trim().slice(0, 500);

                if (!REMOVAL_REASONS.includes(reason)) {
                    return res.status(400).json({
                        success: false,
                        message: "Choose a valid removal reason."
                    });
                }

                const result = await db.execute({
                    sql: `
                        SELECT id, title, removed_at
                        FROM games
                        WHERE id = ?
                        LIMIT 1
                    `,
                    args: [req.params.id]
                });

                if (result.rows.length === 0) {
                    return res.status(404).json({
                        success: false,
                        message: "Game not found."
                    });
                }

                const game = result.rows[0];

                if (game.removed_at) {
                    return res.status(409).json({
                        success: false,
                        message: "This game is already removed."
                    });
                }

                const removedAt = new Date().toISOString();

                const fullReason = details
                    ? `${reason}: ${details}`
                    : reason;

                await db.execute({
                    sql: `
                        UPDATE games
                        SET removed_at = ?,
                            removal_reason = ?,
                            removed_by = ?
                        WHERE id = ?
                    `,
                    args: [
                        removedAt,
                        fullReason,
                        String(req.coreUser.username),
                        req.params.id
                    ]
                });

                await db.execute({
                    sql: `
                        INSERT INTO game_removal_history (
                            id,
                            game_id,
                            game_title,
                            action,
                            reason,
                            performed_by,
                            created_at
                        )
                        VALUES (?, ?, ?, ?, ?, ?, ?)
                    `,
                    args: [
                        crypto.randomUUID(),
                        game.id,
                        game.title,
                        "removed",
                        fullReason,
                        String(req.coreUser.username),
                        removedAt
                    ]
                });

                console.log(
                    `Game removed: ${game.title} (${fullReason})`
                );

                res.json({
                    success: true,
                    message: "Game removed from the library.",
                    gameId: game.id,
                    removedAt
                });

            } catch (error) {
                console.error("Game removal error:", error);

                res.status(500).json({
                    success: false,
                    message: "Unable to remove game."
                });
            }
        }
    );

    // =================================================
    // RESTORE GAME
    // =================================================

    router.post(
        "/games/:id/restore",
        requireAdmin,
        async (req, res) => {
            try {
                const result = await db.execute({
                    sql: `
                        SELECT id, title, removed_at
                        FROM games
                        WHERE id = ?
                        LIMIT 1
                    `,
                    args: [req.params.id]
                });

                if (result.rows.length === 0) {
                    return res.status(404).json({
                        success: false,
                        message: "Game not found."
                    });
                }

                const game = result.rows[0];

                if (!game.removed_at) {
                    return res.status(409).json({
                        success: false,
                        message: "This game is already active."
                    });
                }

                const restoredAt = new Date().toISOString();

                await db.execute({
                    sql: `
                        UPDATE games
                        SET removed_at = NULL,
                            removal_reason = NULL,
                            removed_by = NULL
                        WHERE id = ?
                    `,
                    args: [req.params.id]
                });

                await db.execute({
                    sql: `
                        INSERT INTO game_removal_history (
                            id,
                            game_id,
                            game_title,
                            action,
                            reason,
                            performed_by,
                            created_at
                        )
                        VALUES (?, ?, ?, ?, ?, ?, ?)
                    `,
                    args: [
                        crypto.randomUUID(),
                        game.id,
                        game.title,
                        "restored",
                        null,
                        String(req.coreUser.username),
                        restoredAt
                    ]
                });

                console.log(`Game restored: ${game.title}`);

                res.json({
                    success: true,
                    message: "Game restored to the library.",
                    gameId: game.id
                });

            } catch (error) {
                console.error("Game restoration error:", error);

                res.status(500).json({
                    success: false,
                    message: "Unable to restore game."
                });
            }
        }
    );

    // =================================================
    // REMOVAL HISTORY
    // =================================================

    router.get(
        "/removal-history",
        requireAdmin,
        async (req, res) => {
            try {
                const result = await db.execute(`
                    SELECT *
                    FROM game_removal_history
                    ORDER BY created_at DESC
                    LIMIT 200
                `);

                res.json({
                    success: true,
                    history: result.rows
                });

            } catch (error) {
                console.error("Removal history error:", error);

                res.status(500).json({
                    success: false,
                    message: "Unable to retrieve removal history."
                });
            }
        }
    );

    // =================================================
    // EMERGENCY BROADCAST STATUS
    // =================================================

    router.get("/broadcast", async (req, res) => {
        try {
            const result = await db.execute(`
                SELECT active, message, updated_at, updated_by
                FROM broadcast_status
                WHERE id = 1
            `);

            const status = result.rows[0];

            res.json({
                success: true,
                broadcast: {
                    active: Boolean(status?.active),
                    message: status?.message || "",
                    updatedAt: status?.updated_at || null,
                    updatedBy: status?.updated_by || null
                }
            });

        } catch (error) {
            console.error("Broadcast status error:", error);

            res.status(500).json({
                success: false,
                message: "Unable to retrieve broadcast status."
            });
        }
    });

    // =================================================
    // ACTIVATE / DEACTIVATE EMERGENCY BROADCAST
    // =================================================

    router.post(
        "/broadcast",
        requireAdmin,
        async (req, res) => {
            try {
                if (typeof req.body?.active !== "boolean") {
                    return res.status(400).json({
                        success: false,
                        message: "Broadcast active must be true or false."
                    });
                }

                const active = req.body.active;
                const message = String(
                    req.body?.message || ""
                ).trim().slice(0, 300);

                const updatedAt = new Date().toISOString();

                await db.execute({
                    sql: `
                        UPDATE broadcast_status
                        SET active = ?,
                            message = ?,
                            updated_at = ?,
                            updated_by = ?
                        WHERE id = 1
                    `,
                    args: [
                        active ? 1 : 0,
                        message,
                        updatedAt,
                        String(req.coreUser.username)
                    ]
                });

                console.log(
                    active
                        ? "CORENET EMERGENCY BROADCAST ACTIVATED"
                        : "CoreNet normal programming restored"
                );

                res.json({
                    success: true,
                    message: active
                        ? "Emergency broadcast activated."
                        : "Normal programming restored.",
                    broadcast: {
                        active,
                        message,
                        updatedAt
                    }
                });

            } catch (error) {
                console.error("Broadcast update error:", error);

                res.status(500).json({
                    success: false,
                    message: "Unable to update broadcast status."
                });
            }
        }
    );
// =============================================
// PERMANENTLY DELETE GAME (ADMIN ONLY)
// =============================================

router.delete("/games/:id", requireAdmin, async (req, res) => {
    try {
        const result = await db.execute({
            sql: `
                DELETE FROM games
                WHERE id = ?
            `,
            args: [req.params.id]
        });

        if (Number(result.rowsAffected) === 0) {
            return res.status(404).json({
                success: false,
                message: "Game not found."
            });
        }

        console.log(`Game permanently deleted: ${req.params.id}`);

        res.json({
            success: true,
            message: "Game permanently deleted."
        });

    } catch (error) {
        console.error("Permanent game deletion error:", error);

        res.status(500).json({
            success: false,
            message: "Unable to delete game."
        });
    }
});
    // =================================================
    // PLAY GAME
    // =================================================

    router.get("/games/:id/play", async (req, res) => {
        try {
            const result = await db.execute({
                sql: `
                    SELECT html, removed_at
                    FROM games
                    WHERE id = ?
                    LIMIT 1
                `,
                args: [req.params.id]
            });

            if (result.rows.length === 0) {
                return res.status(404).send("Game not found.");
            }

            if (result.rows[0].removed_at) {
                return res.status(410).send(
                    "This game is no longer available on CoreNet."
                );
            }

            const broadcast = await db.execute(`
                SELECT active
                FROM broadcast_status
                WHERE id = 1
            `);

            if (Boolean(broadcast.rows[0]?.active)) {
                return res.status(503).send(
                    "CoreNet programming is temporarily interrupted."
                );
            }

            res.setHeader(
                "X-Content-Type-Options",
                "nosniff"
            );

            res.setHeader(
                "Cache-Control",
                "no-store"
            );

            res.type("html").send(result.rows[0].html);

        } catch (error) {
            console.error("Game playback error:", error);

            res.status(500).send("Unable to load game.");
        }
    });

    return router;
};
