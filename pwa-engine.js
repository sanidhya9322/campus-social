(() => {
    "use strict";

    const ACTIVE_TIME_TRIGGER_MS = 30000; // 30 seconds after load
    const BUSY_RETRY_MS = 15000;         // Retry if user is typing or in a modal
    const DISMISS_COOLDOWN_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
    const DISMISS_STORAGE_KEY = "cs_pwa_prompt_dismissed_at";

    let deferredPrompt = null;
    let promptTimer = null;

    // --- Helpers ---
    function isStandaloneMode() {
        return (
            window.matchMedia("(display-mode: standalone)").matches ||
            window.navigator.standalone === true
        );
    }

    function isIOSDevice() {
        const ua = window.navigator.userAgent || "";
        return /iphone|ipad|ipod/i.test(ua);
    }

    function isWithinDismissCooldown() {
        try {
            const dismissedAt = Number(localStorage.getItem(DISMISS_STORAGE_KEY) || 0);
            if (!dismissedAt) return false;
            return Date.now() - dismissedAt < DISMISS_COOLDOWN_MS;
        } catch {
            return false;
        }
    }

    function markDismissed() {
        try {
            localStorage.setItem(DISMISS_STORAGE_KEY, String(Date.now()));
        } catch {
            // Ignore storage errors in private browsing
        }
    }

    // Do not interrupt user while typing or using another modal
    function isUserBusy() {
        const active = document.activeElement;
        if (active && ["INPUT", "TEXTAREA", "SELECT"].includes(active.tagName)) {
            return true;
        }
        return Boolean(document.querySelector(".open[role='dialog']"));
    }

    function removeInstallModal() {
        const existing = document.getElementById("pwa-install-overlay");
        if (existing) existing.remove();
    }

    // --- 1. Service Worker Registration & Seamless Update Banner ---
    if ("serviceWorker" in navigator) {
        window.addEventListener("load", () => {
            navigator.serviceWorker
                .register("/sw.js")
                .then((reg) => {
                    // Check for updates periodically when user returns
                    reg.addEventListener("updatefound", () => {
                        const newWorker = reg.installing;
                        if (!newWorker) return;

                        newWorker.addEventListener("statechange", () => {
                            // Notify only when an updated SW is ready (not first install)
                            if (newWorker.state === "installed" && navigator.serviceWorker.controller) {
                                showUpdateBanner(newWorker);
                            }
                        });
                    });
                })
                .catch((err) => console.error("[PWA] SW registration failed:", err));
        });
    }

    function showUpdateBanner(waitingWorker) {
        if (document.getElementById("cs-sw-update-bar")) return;

        const bar = document.createElement("div");
        bar.id = "cs-sw-update-bar";
        bar.style.cssText = [
            "position:fixed",
            "bottom:76px",
            "left:50%",
            "transform:translateX(-50%)",
            "background:#0f172a",
            "color:#ffffff",
            "padding:10px 14px",
            "border-radius:10px",
            "display:flex",
            "align-items:center",
            "gap:12px",
            "font-size:13px",
            "font-family:system-ui,-apple-system,sans-serif",
            "box-shadow:0 10px 25px rgba(15,23,42,0.28)",
            "z-index:9998",
            "max-width:calc(100vw - 28px)"
        ].join(";");

        bar.innerHTML = `
            <span>✨ New Campus Social update ready</span>
            <button type="button" id="cs-sw-reload-btn" style="background:#2563eb;color:#fff;border:none;padding:6px 12px;border-radius:6px;font-size:12px;font-weight:700;cursor:pointer;white-space:nowrap;">Refresh</button>
        `;

        document.body.appendChild(bar);

        document.getElementById("cs-sw-reload-btn").addEventListener("click", () => {
            waitingWorker.postMessage({ type: "SKIP_WAITING" });
            window.location.reload();
        });
    }

    // --- 2. Android / Desktop Install Funnel ---
    window.addEventListener("beforeinstallprompt", (e) => {
        e.preventDefault();
        deferredPrompt = e;

        if (isStandaloneMode() || isWithinDismissCooldown()) return;
        scheduleInstallModal("native", ACTIVE_TIME_TRIGGER_MS);
    });

    window.addEventListener("appinstalled", () => {
        deferredPrompt = null;
        if (promptTimer) clearTimeout(promptTimer);
        removeInstallModal();
    });

    // --- 3. iOS Safari Fallback Install Hint ---
    window.addEventListener("load", () => {
        if (isIOSDevice() && !isStandaloneMode() && !isWithinDismissCooldown()) {
            scheduleInstallModal("ios", ACTIVE_TIME_TRIGGER_MS);
        }
    });

    function scheduleInstallModal(mode, delayMs) {
        if (promptTimer) clearTimeout(promptTimer);
        promptTimer = setTimeout(() => {
            if (isStandaloneMode() || isWithinDismissCooldown()) return;
            if (mode === "native" && !deferredPrompt) return;

            if (isUserBusy()) {
                scheduleInstallModal(mode, BUSY_RETRY_MS);
                return;
            }
            injectInstallModal(mode);
        }, delayMs);
    }

    function injectInstallModal(mode) {
        if (document.getElementById("pwa-install-overlay")) return;

        // Inject keyframe styles once
        if (!document.getElementById("pwa-install-styles")) {
            const style = document.createElement("style");
            style.id = "pwa-install-styles";
            style.textContent = `
                @keyframes csPwaFadeIn { from { opacity: 0; } to { opacity: 1; } }
                @keyframes csPwaSlideUp { from { transform: translateY(36px); opacity: 0; } to { transform: translateY(0); opacity: 1; } }
            `;
            document.head.appendChild(style);
        }

        const isIOS = mode === "ios";
        const actionBlock = isIOS
            ? `
                <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;padding:12px 14px;font-size:13px;color:#334155;text-align:left;line-height:1.55;margin-bottom:14px;">
                    1. Tap the <strong>Share (⬆️)</strong> button at the bottom of Safari.<br>
                    2. Scroll down &amp; tap <strong>Add to Home Screen</strong>.
                </div>
                <button type="button" id="pwa-dismiss-btn" style="width:100%;padding:13px;background:#2563eb;color:#fff;border:none;border-radius:10px;font-size:15px;font-weight:700;cursor:pointer;font-family:inherit;">Got It</button>
            `
            : `
                <button type="button" id="pwa-install-btn" style="width:100%;padding:14px;background:#2563eb;color:#fff;border:none;border-radius:10px;font-size:15px;font-weight:700;cursor:pointer;box-shadow:0 4px 14px rgba(37,99,235,0.35);font-family:inherit;">Install App — It's Free</button>
                <button type="button" id="pwa-dismiss-btn" style="width:100%;padding:11px;background:transparent;color:#64748b;border:none;font-size:14px;font-weight:600;margin-top:6px;cursor:pointer;font-family:inherit;">Maybe Later</button>
            `;

        const modalHTML = `
            <div id="pwa-install-overlay" role="dialog" aria-modal="true" aria-label="Install Campus Social App"
                style="position:fixed;inset:0;background:rgba(15,23,42,0.58);backdrop-filter:blur(4px);z-index:9999;display:flex;justify-content:center;align-items:flex-end;padding:18px;animation:csPwaFadeIn 0.25s ease-out;font-family:system-ui,-apple-system,sans-serif;">
                <div style="background:#ffffff;width:100%;max-width:400px;padding:24px 22px;border-radius:20px;box-shadow:0 14px 32px rgba(15,23,42,0.22);text-align:center;animation:csPwaSlideUp 0.28s ease-out;box-sizing:border-box;">
                    <div style="background:#2563eb;width:56px;height:56px;border-radius:15px;margin:0 auto 14px;display:flex;align-items:center;justify-content:center;font-size:28px;">🚀</div>
                    <h2 style="margin:0 0 8px;color:#0f172a;font-size:20px;">Install Campus Social</h2>
                    <p style="color:#475569;margin:0 0 18px;font-size:14px;line-height:1.5;">
                        Get 1-tap access to <strong>Notes &amp; PYQs</strong>, <strong>Rooms Finder</strong>, and the <strong>Offline Bunk Calculator</strong> right from your home screen.
                    </p>
                    ${actionBlock}
                </div>
            </div>
        `;

        document.body.insertAdjacentHTML("beforeend", modalHTML);

        const overlay = document.getElementById("pwa-install-overlay");
        const installBtn = document.getElementById("pwa-install-btn");
        const dismissBtn = document.getElementById("pwa-dismiss-btn");

        const handleDismiss = () => {
            markDismissed();
            removeInstallModal();
        };

        if (installBtn) {
            installBtn.addEventListener("click", async () => {
                removeInstallModal();
                if (!deferredPrompt) return;

                deferredPrompt.prompt();
                const { outcome } = await deferredPrompt.userChoice;
                if (outcome !== "accepted") {
                    markDismissed();
                }
                deferredPrompt = null;
            });
        }

        if (dismissBtn) {
            dismissBtn.addEventListener("click", handleDismiss);
        }

        overlay.addEventListener("click", (e) => {
            if (e.target === overlay) handleDismiss();
        });

        document.addEventListener("keydown", function onEsc(e) {
            if (e.key === "Escape") {
                handleDismiss();
                document.removeEventListener("keydown", onEsc);
            }
        });
    }
})();