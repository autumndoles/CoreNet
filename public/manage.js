
const importForm = document.getElementById("importForm");
const scratchUrl = document.getElementById("scratchUrl");
const channel = document.getElementById("channel");
const importButton = document.getElementById("importButton");
const importStatus = document.getElementById("importStatus");
const gameList = document.getElementById("gameList");
const refreshButton = document.getElementById("refreshButton");

const emergencyMessage = document.getElementById("emergencyMessage");
const emergencyStatus = document.getElementById("emergencyStatus");
const emergencyFeedback = document.getElementById("emergencyFeedback");
const activateEmergency = document.getElementById("activateEmergency");
const deactivateEmergency = document.getElementById("deactivateEmergency");

async function apiRequest(url, options = {}) {
    const response = await fetch(url, {
        credentials: "same-origin",
        ...options,
        headers: {
            ...(options.headers || {}),
            ...(options.body ? {
                "Content-Type": "application/json"
            } : {})
        }
    });

    const data = await response.json();

    if (!response.ok) {
        throw new Error(data.message || "Request failed.");
    }

    return data;
}

function showStatus(message, type = "") {
    importStatus.textContent = message;
    importStatus.className = `message ${type}`;
}

function showEmergencyFeedback(message, type = "") {
    emergencyFeedback.textContent = message;
    emergencyFeedback.className = `message ${type}`;
}

function makeElement(tag, className, text) {
    const element = document.createElement(tag);
    element.className = className;
    element.textContent = text;
    return element;
}

// =====================================================
// CHECK ADMIN ACCESS
// =====================================================

async function checkAdmin() {
    try {
        const result = await apiRequest("/api/import/games");

        if (!result.success) {
            throw new Error("Administrator access required.");
        }

        return true;

    } catch (error) {
        document.querySelector(".container").innerHTML = `
            <div class="page-heading">
                <h1>ACCESS DENIED</h1>
                <p>${escapeHTML(error.message)}</p>
                <p>Please sign in with the CoreNet administrator account.</p>
                <a href="/" style="color:#46d9e9">RETURN TO CORENET</a>
            </div>
        `;

        return false;
    }
}

function escapeHTML(value) {
    return String(value ?? "").replace(/[&<>"']/g, character => ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#039;"
    })[character]);
}

// =====================================================
// LOAD GAME LIBRARY
// =====================================================

async function loadGames() {
    gameList.replaceChildren(
        makeElement("p", "muted", "Loading games...")
    );

    try {
        const result = await apiRequest("/api/import/games");

        gameList.replaceChildren();

        if (!result.games || result.games.length === 0) {
            gameList.appendChild(
                makeElement("p", "muted", "No games have been imported yet.")
            );
            return;
        }

        for (const game of result.games) {
            const card = makeElement("div", "game-card", "");
            const details = makeElement("div", "", "");

            details.appendChild(
                makeElement("div", "game-title", game.title)
            );

            details.appendChild(
                makeElement(
                    "div",
                    "game-info",
                    `CHANNEL ${game.channel} | PROJECT ${game.project_id}`
                )
            );

            if (game.removed_at) {
                details.appendChild(
                    makeElement("div", "removed-label", "REMOVED")
                );
            }

            const actions = makeElement("div", "game-actions", "");

            const play = document.createElement("a");
            play.href =
                `/api/import/games/${encodeURIComponent(game.id)}/play`;
            play.target = "_blank";
            play.rel = "noopener";
            play.textContent = "PLAY";

            if (game.removed_at) {
                play.textContent = "UNAVAILABLE";
                play.removeAttribute("href");
            }

            const deleteButton = document.createElement("button");
            deleteButton.type = "button";
            deleteButton.className = "delete-button";
            deleteButton.textContent = "DELETE";

            deleteButton.addEventListener("click", async () => {
                const confirmed = confirm(
                    `Permanently delete "${game.title}"?\n\n` +
                    "This deletes the compiled game from CoreNet and cannot be undone."
                );

                if (!confirmed) return;

                deleteButton.disabled = true;
                deleteButton.textContent = "DELETING...";

                try {
                    await apiRequest(
                        `/api/import/games/${encodeURIComponent(game.id)}`,
                        { method: "DELETE" }
                    );

                    await loadGames();

                } catch (error) {
                    alert(error.message);
                    deleteButton.disabled = false;
                    deleteButton.textContent = "DELETE";
                }
            });

            actions.appendChild(play);
            actions.appendChild(deleteButton);

            card.appendChild(details);
            card.appendChild(actions);

            gameList.appendChild(card);
        }

    } catch (error) {
        gameList.replaceChildren(
            makeElement("p", "message error", error.message)
        );
    }
}

// =====================================================
// IMPORT GAME
// =====================================================

importForm.addEventListener("submit", async event => {
    event.preventDefault();

    importButton.disabled = true;
    importButton.textContent = "IMPORTING...";

    showStatus(
        "Downloading and compiling the Scratch project. This may take a while..."
    );

    try {
        const result = await apiRequest("/api/import/scratch", {
            method: "POST",
            body: JSON.stringify({
                url: scratchUrl.value.trim(),
                channel: channel.value
            })
        });

        showStatus(
            `SUCCESS! ${result.game.title} was added to channel ${result.game.channel}.`,
            "success"
        );

        scratchUrl.value = "";
        await loadGames();

    } catch (error) {
        showStatus(error.message, "error");

    } finally {
        importButton.disabled = false;
        importButton.textContent = "IMPORT GAME";
    }
});

// =====================================================
// EMERGENCY BROADCAST
// =====================================================

async function loadEmergencyStatus() {
    try {
        const result = await apiRequest("/api/emergency");
        const state = result.emergencyBroadcast;

        emergencyStatus.textContent =
            state.enabled ? "ACTIVE" : "STANDBY";

        emergencyStatus.className =
            state.enabled ? "status emergency-active" : "status";

        if (state.message) {
            emergencyMessage.value = state.message;
        }

        showEmergencyFeedback(
            state.enabled
                ? "Emergency Broadcast is currently active on all channels."
                : "Normal programming is active.",
            state.enabled ? "error" : "success"
        );

    } catch (error) {
        showEmergencyFeedback(error.message, "error");
    }
}

activateEmergency.addEventListener("click", async () => {
    const message = emergencyMessage.value.trim();

    if (!message) {
        showEmergencyFeedback(
            "Enter an announcement before activating.",
            "error"
        );
        return;
    }

    if (!confirm(
        "Activate Emergency Broadcast on ALL THREE channels?"
    )) {
        return;
    }

    activateEmergency.disabled = true;

    try {
        await apiRequest("/api/admin/emergency", {
            method: "POST",
            body: JSON.stringify({
                enabled: true,
                message
            })
        });

        await loadEmergencyStatus();

    } catch (error) {
        showEmergencyFeedback(error.message, "error");

    } finally {
        activateEmergency.disabled = false;
    }
});

deactivateEmergency.addEventListener("click", async () => {
    if (!confirm("End Emergency Broadcast and resume normal programming?")) {
        return;
    }

    deactivateEmergency.disabled = true;

    try {
        await apiRequest("/api/admin/emergency", {
            method: "POST",
            body: JSON.stringify({
                enabled: false,
                message: emergencyMessage.value.trim()
            })
        });

        await loadEmergencyStatus();

    } catch (error) {
        showEmergencyFeedback(error.message, "error");

    } finally {
        deactivateEmergency.disabled = false;
    }
});

// =====================================================
// REFRESH
// =====================================================

refreshButton.addEventListener("click", loadGames);

// =====================================================
// START
// =====================================================

(async function start() {
    const allowed = await checkAdmin();

    if (allowed) {
        await Promise.all([
            loadGames(),
            loadEmergencyStatus()
        ]);
    }
})();
