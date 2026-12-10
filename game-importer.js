
const express = require("express");
const crypto = require("crypto");
const Packager = require("@turbowarp/packager");

const router = express.Router();

const MAX_PROJECT_SIZE = 40 * 1024 * 1024;
const MAX_HTML_SIZE = 15 * 1024 * 1024;

const CHANNELS = ["01", "02", "03"];

let importInProgress = false;

// =====================================================
// AUTHENTICATION
// =====================================================

module.exports = function createGameImporter({
    db,
    getAuthenticatedUser,
    adminUsername
}) {
    router.use((req, res, next) => {
        const user = getAuthenticatedUser(req);

        if (!user) {
            return res.status(401).json({
                success: false,
                message: "You must sign in to import games."
            });
        }

        req.coreUser = user;
        next();
    });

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

    router.post("/scratch", async (req, res) => {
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
            // Check for an existing import.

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

            // -----------------------------------------
            // GET SCRATCH PROJECT METADATA
            // -----------------------------------------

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

            // -----------------------------------------
            // DOWNLOAD PROJECT DATA
            // -----------------------------------------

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

            // -----------------------------------------
            // COMPILE WITH TURBOWARP
            // -----------------------------------------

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

            // -----------------------------------------
            // SAVE TO TURSO
            // -----------------------------------------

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
                               channel, created_at
                        FROM games
                        WHERE channel = ?
                        ORDER BY created_at DESC
                    `,
                    args: [String(channel)]
                });

            } else {
                result = await db.execute(`
                    SELECT id, project_id, title,
                           channel, created_at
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
                           channel, created_at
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
    // PLAY GAME
    // =================================================

    router.get("/games/:id/play", async (req, res) => {
        try {
            const result = await db.execute({
                sql: `
                    SELECT html
                    FROM games
                    WHERE id = ?
                    LIMIT 1
                `,
                args: [req.params.id]
            });

            if (result.rows.length === 0) {
                return res.status(404).send("Game not found.");
            }

            // Run imported game HTML in an isolated document.
            res.setHeader(
                "Content-Security-Policy",
                "sandbox allow-scripts allow-pointer-lock"
            );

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
