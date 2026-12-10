
const importForm = document.getElementById("importForm");
const scratchUrl = document.getElementById("scratchUrl");
const channel = document.getElementById("channel");
const importButton = document.getElementById("importButton");
const importStatus = document.getElementById("importStatus");
const gameList = document.getElementById("gameList");
const refreshButton = document.getElementById("refreshButton");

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
                <p>${error.message}</p>
                <p>Please sign in with the CoreNet administrator account.</p>
                <a href="/" style="color:#46d9e9">RETURN TO CORENET</a>
            </div>
        `;

        return false;
    }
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
                makeElement(
                    "p",
                    "muted",
                    "No games have been imported yet."
                )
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

            const actions = makeElement("div", "game-actions", "");

            const play = document.createElement("a");
            play.href =
                `/api/import/games/${encodeURIComponent(game.id)}/play`;
            play.target = "_blank";
            play.rel = "noopener";
            play.textContent = "PLAY";

            actions.appendChild(play);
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
        const result = await apiRequest(
            "/api/import/scratch",
            {
                method: "POST",
                body: JSON.stringify({
                    url: scratchUrl.value.trim(),
                    channel: channel.value
                })
            }
        );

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
// REFRESH
// =====================================================

refreshButton.addEventListener("click", loadGames);

// =====================================================
// START
// =====================================================

(async function start() {
    const allowed = await checkAdmin();

    if (allowed) {
        await loadGames();
    }
})();
