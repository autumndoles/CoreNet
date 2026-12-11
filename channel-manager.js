
const express = require("express");

module.exports = function createChannelManager({
    db,
    getAuthenticatedUser,
    adminUsername
}) {
    const router = express.Router();

    function requireAdmin(req, res, next) {
        const user = getAuthenticatedUser(req);

        if (!user) {
            return res.status(401).json({
                success: false,
                message: "You must sign in."
            });
        }

        const configuredAdmin = String(
            adminUsername || "Austin"
        ).trim().toLowerCase();

        if (
            String(user.username || "").trim().toLowerCase() !==
            configuredAdmin
        ) {
            return res.status(403).json({
                success: false,
                message: "Administrator access required."
            });
        }

        req.coreUser = user;
        next();
    }

    router.use(requireAdmin);

    function formatChannel(row) {
        return {
            id: Number(row.id),
            channel: String(row.id).padStart(2, "0"),
            name: String(row.name),
            description: String(row.description || "")
        };
    }

    // LIST ACTIVE CHANNELS
    router.get("/", async (req, res) => {
        try {
            const result = await db.execute(`
                SELECT id, name, description
                FROM channels
                WHERE active = 1
                ORDER BY id ASC
            `);

            res.json({
                success: true,
                channels: result.rows.map(formatChannel)
            });

        } catch (error) {
            console.error("Channel listing error:", error);

            res.status(500).json({
                success: false,
                message: "Unable to load channels."
            });
        }
    });

    // CREATE CHANNEL
    router.post("/", async (req, res) => {
        try {
            const name = String(req.body?.name || "")
                .trim()
                .slice(0, 40);

            const description = String(
                req.body?.description || ""
            ).trim().slice(0, 120);

            if (!name) {
                return res.status(400).json({
                    success: false,
                    message: "A channel name is required."
                });
            }

            const result = await db.execute({
                sql: `
                    INSERT INTO channels (
                        name,
                        description,
                        active,
                        created_at
                    )
                    VALUES (?, ?, 1, ?)
                `,
                args: [
                    name,
                    description,
                    new Date().toISOString()
                ]
            });

            const channelId = Number(result.lastInsertRowid);

            res.json({
                success: true,
                message: "Channel created.",
                channel: {
                    id: channelId,
                    channel: String(channelId).padStart(2, "0"),
                    name,
                    description
                }
            });

        } catch (error) {
            console.error("Channel creation error:", error);

            res.status(500).json({
                success: false,
                message: "Unable to create channel."
            });
        }
    });

    // RENAME / EDIT CHANNEL
    router.patch("/:id", async (req, res) => {
        try {
            const id = Number(req.params.id);

            if (!Number.isSafeInteger(id) || id < 1) {
                return res.status(400).json({
                    success: false,
                    message: "Invalid channel number."
                });
            }

            const name = String(req.body?.name || "")
                .trim()
                .slice(0, 40);

            const description = String(
                req.body?.description || ""
            ).trim().slice(0, 120);

            if (!name) {
                return res.status(400).json({
                    success: false,
                    message: "A channel name is required."
                });
            }

            const result = await db.execute({
                sql: `
                    UPDATE channels
                    SET name = ?, description = ?
                    WHERE id = ? AND active = 1
                `,
                args: [name, description, id]
            });

            if (Number(result.rowsAffected) === 0) {
                return res.status(404).json({
                    success: false,
                    message: "Active channel not found."
                });
            }

            res.json({
                success: true,
                message: "Channel updated."
            });

        } catch (error) {
            console.error("Channel update error:", error);

            res.status(500).json({
                success: false,
                message: "Unable to update channel."
            });
        }
    });

    // RETIRE CHANNEL
    router.delete("/:id", async (req, res) => {
        try {
            const id = Number(req.params.id);

            if (!Number.isSafeInteger(id) || id < 1) {
                return res.status(400).json({
                    success: false,
                    message: "Invalid channel number."
                });
            }

            const channelResult = await db.execute({
                sql: `
                    SELECT id
                    FROM channels
                    WHERE id = ? AND active = 1
                    LIMIT 1
                `,
                args: [id]
            });

            if (channelResult.rows.length === 0) {
                return res.status(404).json({
                    success: false,
                    message: "Active channel not found."
                });
            }

            const gameResult = await db.execute({
                sql: `
                    SELECT id
                    FROM games
                    WHERE CAST(channel AS INTEGER) = ?
                    LIMIT 1
                `,
                args: [id]
            });

            if (gameResult.rows.length > 0) {
                return res.status(409).json({
                    success: false,
                    message:
                        "This channel still contains games. " +
                        "Delete or move those games before retiring it."
                });
            }

            await db.execute({
                sql: `
                    UPDATE channels
                    SET active = 0
                    WHERE id = ?
                `,
                args: [id]
            });

            res.json({
                success: true,
                message:
                    `Channel ${String(id).padStart(2, "0")} retired. ` +
                    "Its number will never be reused."
            });

        } catch (error) {
            console.error("Channel retirement error:", error);

            res.status(500).json({
                success: false,
                message: "Unable to retire channel."
            });
        }
    });

    return router;
};
