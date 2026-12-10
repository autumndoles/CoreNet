
const express = require("express");
const crypto = require("crypto");
const Packager = require("@turbowarp/packager");

const MAX_PROJECT_SIZE = 40 * 1024 * 1024;
const MAX_HTML_SIZE = 15 * 1024 * 1024;

const CHANNELS = ["01", "02", "03"];

let importInProgress = false;

module.exports = function createGameImporter({
    db,
    getAuthenticatedUser,
    adminUsername = "Austin"
}) {
    const router = express.Router();

    const normalizedAdmin = String(adminUsername)
        .trim()
        .toLowerCase();

    // =============================================
    // AUTHENTICATION
    // =============================================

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

    function requireAdmin(req, res, next) {
        const username = String(
            req.coreUser?.username || ""
        ).trim().toLowerCase();

        if (!normalizedAdmin || username !== normalizedAdmin) {
            return res.status(403).json({
                success: false,
                message: "Administrator access required."
            });
        }

        next();
    }

    // =============================================
    // READ LIMITED RESPONSE
    // =============================================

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

    // =============================================
    // SCRATCH URL VALIDATION
    // =============================================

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

    // =============================================
    // IMPORT SCRATCH PROJECT
    // =============================================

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
                Buffer.byteLength(html, "utf8") > MAX_HTML_SIZE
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
                        created_at,
                        removed_at,
                        removal_reason
                    )
                    VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL)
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
                    createdAt,
                    removedAt: null,
                    removalReason: null
                }
            });

        } catch (error) {
            console.error("Game import error:", error);

            return res.status(500).json({
                success: false,
                message: error.message || "Game import failed."
            });

        } finally {
            importInProgress = false;
        }
    });

    // =============================================
    // LIST LIBRARY (ADMIN ONLY)
    // =============================================

    router.get("/games", requireAdmin, async (req, res) => {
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
                               removed_at, removal_reason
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
                           removed_at, removal_reason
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

    // =============================================
    // GET GAME DETAILS (ADMIN ONLY)
    // =============================================

    router.get("/games/:id", requireAdmin, async (req, res) => {
        try {
            const result = await db.execute({
                sql: `
                    SELECT id, project_id, title,
                           channel, created_at,
                           removed_at, removal_reason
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

    // =============================================
    // REMOVE GAME (SOFT REMOVAL)
    // =============================================

    router.post("/games/:id/remove", requireAdmin, async (req, res) => {
        try {
            const reason = String(
                req.body?.reason || "Other"
            ).trim().slice(0, 300);

            const result = await db.execute({
                sql: `
                    UPDATE games
                    SET removed_at = ?,
                        removal_reason = ?
                    WHERE id = ?
                      AND removed_at IS NULL
                `,
                args: [
                    new Date().toISOString(),
                    reason,
                    req.params.id
                ]
            });

            if (Number(result.rowsAffected) === 0) {
                const existing = await db.execute({
                    sql: `
                        SELECT id, removed_at
                        FROM games
                        WHERE id = ?
                        LIMIT 1
                    `,
                    args: [req.params.id]
                });

                if (existing.rows.length === 0) {
                    return res.status(404).json({
                        success: false,
                        message: "Game not found."
                    });
                }

                return res.status(409).json({
                    success: false,
                    message: "This game is already removed."
                });
            }

            console.log(
                `Game removed: ${req.params.id} — ${reason}`
            );

            res.json({
                success: true,
                message: "Game removed from the active library."
            });

        } catch (error) {
            console.error("Game removal error:", error);

            res.status(500).json({
                success: false,
                message: "Unable to remove game."
            });
        }
    });

    // =============================================
    // RESTORE GAME
    // =============================================

    router.post("/games/:id/restore", requireAdmin, async (req, res) => {
        try {
            const result = await db.execute({
                sql: `
                    UPDATE games
                    SET removed_at = NULL,
                        removal_reason = NULL
                    WHERE id = ?
                      AND removed_at IS NOT NULL
                `,
                args: [req.params.id]
            });

            if (Number(result.rowsAffected) === 0) {
                const existing = await db.execute({
                    sql: `
                        SELECT id
                        FROM games
                        WHERE id = ?
                        LIMIT 1
                    `,
                    args: [req.params.id]
                });

                if (existing.rows.length === 0) {
                    return res.status(404).json({
                        success: false,
                        message: "Game not found."
                    });
                }

                return res.status(409).json({
                    success: false,
                    message: "This game is already active."
                });
            }

            console.log(`Game restored: ${req.params.id}`);

            res.json({
                success: true,
                message: "Game restored to the library."
            });

        } catch (error) {
            console.error("Game restore error:", error);

            res.status(500).json({
                success: false,
                message: "Unable to restore game."
            });
        }
    });

    // =============================================
    // PLAY GAME
    // =============================================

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

            res.setHeader("X-Content-Type-Options", "nosniff");
            res.setHeader("Cache-Control", "no-store");

            res.type("html").send(result.rows[0].html);

        } catch (error) {
            console.error("Game playback error:", error);

            res.status(500).send("Unable to load game.");
        }
    });

    return router;
};
