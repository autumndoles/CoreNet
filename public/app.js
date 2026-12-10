
const channelList = document.getElementById("channelList");

const clock = document.getElementById("clock");
const dateDisplay = document.getElementById("date");

const playerSection = document.getElementById("playerSection");
const playerPlaceholder = document.getElementById("playerPlaceholder");
const gameFrame = document.getElementById("gameFrame");

const playerChannel = document.getElementById("playerChannel");
const playerTitle = document.getElementById("playerTitle");

let selectedChannel = null;
let refreshInterval = null;

// =====================================================
// CLOCK
// =====================================================

function updateClock() {
    const now = new Date();

    clock.textContent = now.toLocaleTimeString([], {
        hour12: false
    });

    dateDisplay.textContent = now.toLocaleDateString(
        [],
        {
            weekday: "short",
            month: "short",
            day: "numeric",
            year: "numeric"
        }
    ).toUpperCase();
}

updateClock();
setInterval(updateClock, 1000);

// =====================================================
// TIME FORMATTER
// =====================================================

function formatTime(dateString) {
    if (!dateString) return "--:--";

    return new Date(dateString).toLocaleTimeString([], {
        hour: "numeric",
        minute: "2-digit"
    });
}

// =====================================================
// LOAD CHANNEL GUIDE
// =====================================================

async function loadChannels() {
    try {
        const response = await fetch("/api/channels");

        if (!response.ok) {
            throw new Error("Unable to load channels.");
        }

        const data = await response.json();

        if (!data.success) {
            throw new Error("Invalid channel response.");
        }

        renderChannels(data.channels);

        if (selectedChannel !== null) {
            const updatedChannel = data.channels.find(
                channel => channel.id === selectedChannel
            );

            if (updatedChannel) {
                updatePlayerInformation(updatedChannel);
            }
        }

    } catch (error) {
        console.error("CoreNet guide error:", error);

        channelList.innerHTML = `
            <div class="loading">
                CONNECTION LOST - RETRYING...
            </div>
        `;
    }
}

// =====================================================
// RENDER CHANNELS
// =====================================================

function renderChannels(channels) {
    if (!channels.length) {
        channelList.innerHTML = `
            <div class="loading">
                NO CHANNELS AVAILABLE.
            </div>
        `;
        return;
    }

    channelList.innerHTML = channels.map(channel => {
        const program = channel.currentProgram;

        return `
            <div class="channel-row">
                <div class="channel-number">
                    <span class="number">
                        ${String(channel.id).padStart(2, "0")}
                    </span>

                    <div>
                        <div class="channel-name">
                            ${escapeHTML(channel.name)}
                        </div>

                        <div class="channel-description">
                            ${escapeHTML(channel.description)}
                        </div>
                    </div>
                </div>

                <div>
                    <div class="program-title">
                        ${escapeHTML(program.title)}
                    </div>

                    <div class="program-time">
                        UNTIL ${formatTime(program.endsAt)}
                    </div>
                </div>

                <div class="next-program">
                    ${escapeHTML(program.nextGame)}
                </div>

                <div>
                    <button
                        class="tune-button"
                        data-channel="${channel.id}">
                        TUNE IN
                    </button>
                </div>
            </div>
        `;
    }).join("");

    channelList.querySelectorAll(".tune-button").forEach(button => {
        button.addEventListener("click", () => {
            tuneChannel(Number(button.dataset.channel));
        });
    });
}

// =====================================================
// HTML ESCAPING
// =====================================================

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
// TUNE INTO A CHANNEL
// =====================================================

async function tuneChannel(channelId) {
    try {
        const response = await fetch(`/api/channels/${channelId}`);

        if (!response.ok) {
            throw new Error("Channel unavailable.");
        }

        const data = await response.json();

        if (!data.success) {
            throw new Error("Channel unavailable.");
        }

        selectedChannel = channelId;

        updatePlayerInformation(data.channel);

        const gameUrl = data.channel.currentProgram.url;

        if (gameUrl) {
            playerPlaceholder.hidden = true;
            gameFrame.hidden = false;
            gameFrame.src = gameUrl;
        } else {
            gameFrame.hidden = true;
            gameFrame.src = "about:blank";

            playerPlaceholder.hidden = false;
            playerPlaceholder.querySelector("h3").textContent =
                "PROGRAM NOT AVAILABLE";

            playerPlaceholder.querySelector("p").textContent =
                "THIS CHANNEL'S GAME HAS NOT BEEN ADDED YET.";
        }

        playerSection.scrollIntoView({
            behavior: "smooth",
            block: "start"
        });

    } catch (error) {
        console.error("Tuning error:", error);
        alert("Unable to tune into this channel.");
    }
}

// =====================================================
// PLAYER INFORMATION
// =====================================================

function updatePlayerInformation(channel) {
    playerChannel.textContent =
        `${String(channel.id).padStart(2, "0")} - ${channel.name}`;

    playerTitle.textContent =
        channel.currentProgram.title;
}

// =====================================================
// CLOSE PLAYER
// =====================================================

document.getElementById("closePlayer").addEventListener("click", () => {
    selectedChannel = null;

    gameFrame.src = "about:blank";
    gameFrame.hidden = true;

    playerPlaceholder.hidden = false;

    playerPlaceholder.querySelector("h3").textContent =
        "NO CHANNEL SELECTED";

    playerPlaceholder.querySelector("p").textContent =
        "SELECT A CHANNEL FROM THE GUIDE TO BEGIN.";

    playerChannel.textContent = "--";
    playerTitle.textContent = "NO PROGRAM";
});

// =====================================================
// SIGN IN BUTTON
// Authentication integration comes next.
// =====================================================

document.getElementById("signInButton").addEventListener("click", () => {
    alert("Core Accounts sign-in is coming soon!");
});

// =====================================================
// AUTOMATIC GUIDE REFRESH
// =====================================================

loadChannels();

refreshInterval = setInterval(loadChannels, 15000);
