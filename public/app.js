
const channelList = document.getElementById("channelList");

const clock = document.getElementById("clock");
const dateDisplay = document.getElementById("date");

const playerSection = document.getElementById("playerSection");
const playerPlaceholder = document.getElementById("playerPlaceholder");
const gameFrame = document.getElementById("gameFrame");

const playerChannel = document.getElementById("playerChannel");
const playerTitle = document.getElementById("playerTitle");

const signInButton = document.getElementById("signInButton");

const CORE_ACCOUNTS_URL =
    "https://core-accounts.onrender.com";

let selectedChannel = null;
let refreshInterval = null;
let currentUser = null;
let activeGameId = null;

let emergencyBroadcast = {
    enabled: false,
    message: ""
};

// =====================================================
// CLOCK
// =====================================================

function updateClock() {
    const now = new Date();

    clock.textContent = now.toLocaleTimeString([], {
        hour12: false
    });

    dateDisplay.textContent = now.toLocaleDateString([], {
        weekday: "short",
        month: "short",
        day: "numeric",
        year: "numeric"
    }).toUpperCase();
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
// AUTHENTICATION
// =====================================================

function updateSignInButton() {
    if (currentUser) {
        signInButton.textContent =
            `ACCOUNT: ${currentUser.username}`;

        signInButton.title = "Click to sign out";
    } else {
        signInButton.textContent = "SIGN IN";
        signInButton.title = "Sign in with Core Accounts";
    }
}

async function loadCurrentUser() {
    try {
        const response = await fetch("/api/auth/me", {
            credentials: "same-origin"
        });

        const data = await response.json();

        if (data.success && data.authenticated) {
            currentUser = data.user;
        } else {
            currentUser = null;
        }

        updateSignInButton();

    } catch (error) {
        console.error("Authentication check failed:", error);
    }
}

async function completeHandoff() {
    const params = new URLSearchParams(
        window.location.search
    );

    const handoffToken = params.get("handoff");

    if (!handoffToken) {
        await loadCurrentUser();
        return;
    }

    const cleanURL = new URL(window.location.href);
    cleanURL.searchParams.delete("handoff");

    window.history.replaceState(
        {},
        document.title,
        cleanURL.pathname + cleanURL.search + cleanURL.hash
    );

    try {
        signInButton.textContent = "SIGNING IN...";

        const response = await fetch("/api/auth/handoff", {
            method: "POST",
            credentials: "same-origin",
            headers: {
                "Content-Type": "application/json"
            },
            body: JSON.stringify({
                token: handoffToken
            })
        });

        const data = await response.json();

        if (!response.ok || !data.success) {
            throw new Error(
                data.message || "Sign-in failed."
            );
        }

        currentUser = data.user;
        updateSignInButton();

    } catch (error) {
        console.error("Core Accounts handoff failed:", error);

        currentUser = null;
        updateSignInButton();

        alert(
            "CoreNet couldn't complete your sign-in. Please try again."
        );
    }
}

async function signOut() {
    try {
        await fetch("/api/auth/logout", {
            method: "POST",
            credentials: "same-origin"
        });

        currentUser = null;
        updateSignInButton();

    } catch (error) {
        console.error("Sign-out failed:", error);
        alert("Unable to sign out. Please try again.");
    }
}

signInButton.addEventListener("click", async () => {
    if (currentUser) {
        if (confirm("Sign out of CoreNet?")) {
            await signOut();
        }

        return;
    }

    window.location.href =
        `${CORE_ACCOUNTS_URL}/?returnTo=corenet`;
});

// =====================================================
// EMERGENCY BROADCAST DISPLAY
// =====================================================

function updateEmergencyBanner() {
    let banner = document.getElementById("emergencyBanner");

    if (!emergencyBroadcast.enabled) {
        if (banner) {
            banner.remove();
        }

        return;
    }

    if (!banner) {
        banner = document.createElement("div");
        banner.id = "emergencyBanner";
        banner.className = "emergency-banner";

        channelList.before(banner);
    }

    banner.textContent =
        `EMERGENCY BROADCAST: ${emergencyBroadcast.message}`;
}

function showEmergencyBroadcast(message) {
    activeGameId = null;

    gameFrame.hidden = true;
    gameFrame.src = "about:blank";

    playerPlaceholder.hidden = false;

    playerTitle.textContent = "EMERGENCY BROADCAST";

    playerPlaceholder.querySelector("h3").textContent =
        "EMERGENCY BROADCAST";

    playerPlaceholder.querySelector("p").textContent =
        message || "PLEASE STAND BY FOR FURTHER INFORMATION.";
}

// =====================================================
// LOAD CHANNEL GUIDE
// =====================================================

async function loadChannels() {
    try {
        const response = await fetch("/api/channels", {
            credentials: "same-origin"
        });

        if (!response.ok) {
            throw new Error("Unable to load channels.");
        }

        const data = await response.json();

        if (!data.success) {
            throw new Error("Invalid channel response.");
        }

        emergencyBroadcast = data.emergencyBroadcast || {
            enabled: false,
            message: ""
        };

        updateEmergencyBanner();
        renderChannels(data.channels);

        if (selectedChannel !== null) {
            const updatedChannel = data.channels.find(
                channel => channel.id === selectedChannel
            );

            if (updatedChannel) {
                updatePlayerInformation(updatedChannel);
                syncPlayerProgram(updatedChannel);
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
    if (!channels || !channels.length) {
        channelList.innerHTML = `
            <div class="loading">
                NO CHANNELS AVAILABLE.
            </div>
        `;
        return;
    }

    channelList.innerHTML = channels.map(channel => {
        const originalProgram = channel.currentProgram;

        const program = emergencyBroadcast.enabled
            ? {
                title: "EMERGENCY BROADCAST",
                endsAt: null,
                nextGame: emergencyBroadcast.message
            }
            : originalProgram;

        return `
            <div class="channel-row ${
                emergencyBroadcast.enabled ? "emergency-channel" : ""
            }">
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
                        ${
                            emergencyBroadcast.enabled
                                ? "SPECIAL ANNOUNCEMENT"
                                : `UNTIL ${formatTime(program.endsAt)}`
                        }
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
// PLAYER PROGRAM
// =====================================================

function showUnavailableProgram() {
    activeGameId = null;

    gameFrame.hidden = true;
    gameFrame.src = "about:blank";

    playerPlaceholder.hidden = false;

    playerPlaceholder.querySelector("h3").textContent =
        "NO PROGRAM AVAILABLE";

    playerPlaceholder.querySelector("p").textContent =
        "THIS CHANNEL DOES NOT HAVE A GAME SCHEDULED YET.";
}

function playProgram(program) {
    if (!program || !program.url || !program.gameId) {
        showUnavailableProgram();
        return;
    }

    if (activeGameId === program.gameId) {
        return;
    }

    activeGameId = program.gameId;

    playerPlaceholder.hidden = true;
    gameFrame.hidden = false;

    gameFrame.src = program.url;
}

gameFrame.addEventListener("load", () => {
    console.log("CoreNet game frame loaded:", gameFrame.src);
});

gameFrame.addEventListener("error", () => {
    console.error("CoreNet game frame failed:", gameFrame.src);

    playerPlaceholder.hidden = false;

    playerPlaceholder.querySelector("h3").textContent =
        "GAME FAILED TO LOAD";

    playerPlaceholder.querySelector("p").textContent =
        "PLEASE TRY AGAIN LATER.";
});

function syncPlayerProgram(channel) {
    if (emergencyBroadcast.enabled) {
        showEmergencyBroadcast(emergencyBroadcast.message);
        return;
    }

    playProgram(channel.currentProgram);
}

// =====================================================
// TUNE INTO A CHANNEL
// =====================================================

async function tuneChannel(channelId) {
    try {
        const response = await fetch(`/api/channels/${channelId}`, {
            credentials: "same-origin"
        });

        if (!response.ok) {
            throw new Error("Channel unavailable.");
        }

        const data = await response.json();

        if (!data.success) {
            throw new Error("Channel unavailable.");
        }

        emergencyBroadcast = data.emergencyBroadcast || {
            enabled: false,
            message: ""
        };

        updateEmergencyBanner();

        selectedChannel = channelId;

        updatePlayerInformation(data.channel);
        syncPlayerProgram(data.channel);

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

    playerTitle.textContent = emergencyBroadcast.enabled
        ? "EMERGENCY BROADCAST"
        : channel.currentProgram.title;
}

// =====================================================
// CLOSE PLAYER
// =====================================================

document.getElementById("closePlayer").addEventListener("click", () => {
    selectedChannel = null;
    activeGameId = null;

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
// AUTOMATIC GUIDE REFRESH
// =====================================================

loadChannels();

refreshInterval = setInterval(loadChannels, 15000);

// =====================================================
// START AUTHENTICATION
// =====================================================

completeHandoff();
