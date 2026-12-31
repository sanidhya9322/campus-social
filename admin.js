import { initializeApp } from "https://www.gstatic.com/firebasejs/10.8.1/firebase-app.js";
import {
    getFirestore,
    collection,
    getDoc,
    getDocs,
    getCountFromServer,
    doc,
    setDoc,
    updateDoc,
    deleteDoc,
    writeBatch,
    serverTimestamp,
    query,
    where,
    orderBy,
    onSnapshot
} from "https://www.gstatic.com/firebasejs/10.8.1/firebase-firestore.js";
import { getAuth, onAuthStateChanged, signOut } from "https://www.gstatic.com/firebasejs/10.8.1/firebase-auth.js";

const firebaseConfig = {
    apiKey: "AIzaSyDzJgmqfAJldLXuwRLjdHbhRi7Xi0I9WGU",
    authDomain: "campus-socia.firebaseapp.com",
    projectId: "campus-socia",
    storageBucket: "campus-socia.firebasestorage.app",
    messagingSenderId: "72432391092",
    appId: "1:72432391092:web:d97a1701b402a0ccf758e1"
};

const app = initializeApp(firebaseConfig);
const db = getFirestore(app);
const auth = getAuth(app);

// Strict Admin Email Whitelist
const ADMIN_EMAILS = [
    "sanidhyapethe@gmail.com",
    "chaitaliholey6@gmail.com"
];

// Allowed collections that can be deleted from Moderation Queue
const MODERATABLE_COLLECTIONS = new Set([
    "campus_posts",
    "club_posts",
    "campus_events",
    "campus_gigs",
    "marketplace_items",
    "academic_resources",
    "campus_rooms"
]);

// --- State ---
let isAdminInitialized = false;
let allAdminRooms = [];
let unsubReports = null;
let unsubRooms = null;
let toastTimer = null;

// --- DOM References ---
const logoutBtn = document.getElementById("logout-btn");
const pollQuestionEl = document.getElementById("poll-question");
const pollOpt1El = document.getElementById("poll-opt1");
const pollOpt2El = document.getElementById("poll-opt2");
const updatePollBtn = document.getElementById("update-poll-btn");
const noticeTextEl = document.getElementById("notice-text");
const updateNoticeBtn = document.getElementById("update-notice-btn");
const reportsListEl = document.getElementById("reports-list");
const roomSearchEl = document.getElementById("admin-room-search");
const roomFilterEl = document.getElementById("admin-room-filter");
const roomsListEl = document.getElementById("admin-rooms-list");
const toastEl = document.getElementById("admin-toast");

// Bulk Importer DOM References
const bulkUniversityEl = document.getElementById("bulk-university");
const bulkCategoryEl = document.getElementById("bulk-category");
const bulkBranchEl = document.getElementById("bulk-branch");
const bulkSemesterEl = document.getElementById("bulk-semester");
const bulkJsonEl = document.getElementById("bulk-pdf-json");
const bulkStatusEl = document.getElementById("bulk-import-status");
const bulkClearBtn = document.getElementById("bulk-clear-btn");
const bulkImportBtn = document.getElementById("bulk-import-btn");

// --- Security & Utility Helpers ---
function escapeHTML(str) {
    if (str === null || str === undefined) return "";
    const div = document.createElement("div");
    div.textContent = String(str);
    return div.innerHTML;
}

function isValidHttpsUrl(urlString) {
    try {
        const parsed = new URL(urlString);
        return parsed.protocol === "https:";
    } catch {
        return false;
    }
}

function getThumbUrl(url) {
    if (!isValidHttpsUrl(url)) return "";
    const marker = "/image/upload/";
    if (url.includes("res.cloudinary.com") && url.includes(marker)) {
        return url.replace(marker, `${marker}f_auto,q_auto,w_200,h_150,c_fill/`);
    }
    return url;
}

function setText(id, value) {
    const el = document.getElementById(id);
    if (el) el.textContent = String(value);
}

function showToast(message, type = "info") {
    if (!toastEl) {
        alert(message);
        return;
    }
    if (toastTimer) clearTimeout(toastTimer);
    toastEl.textContent = message;
    toastEl.className = "admin-toast visible";
    if (type === "success") toastEl.classList.add("toast-success");
    if (type === "error") toastEl.classList.add("toast-error");
    toastTimer = setTimeout(() => toastEl.classList.remove("visible"), 3200);
}

// Date generator matching dashboard.js format (poll_YYYY_MM_DD)
function getTodayDateString() {
    const today = new Date();
    const yyyy = today.getFullYear();
    const mm = String(today.getMonth() + 1).padStart(2, "0");
    const dd = String(today.getDate()).padStart(2, "0");
    return `${yyyy}_${mm}_${dd}`;
}

function sanitizeIndianMobile(raw) {
    const digits = String(raw || "").replace(/\D/g, "");
    let cleaned = digits;
    if (cleaned.length === 12 && cleaned.startsWith("91")) cleaned = cleaned.slice(2);
    else if (cleaned.length === 11 && cleaned.startsWith("0")) cleaned = cleaned.slice(1);
    return /^[6-9]\d{9}$/.test(cleaned) ? cleaned : null;
}

function formatINR(amount) {
    const num = Number(amount);
    if (!Number.isFinite(num) || num <= 0) return "Contact";
    return `₹${num.toLocaleString("en-IN")}`;
}

function cleanupListeners() {
    if (unsubReports) {
        unsubReports();
        unsubReports = null;
    }
    if (unsubRooms) {
        unsubRooms();
        unsubRooms = null;
    }
}

window.addEventListener("beforeunload", cleanupListeners);

// --- Auth Guard ---
onAuthStateChanged(auth, (user) => {
    if (!user || !ADMIN_EMAILS.includes(user.email)) {
        cleanupListeners();
        alert("Unauthorized Access. Redirecting to feed.");
        window.location.href = "dashboard.html";
        return;
    }

    if (!isAdminInitialized) {
        isAdminInitialized = true;
        initAdminDashboard();
    }
});

// --- Logout ---
if (logoutBtn) {
    logoutBtn.addEventListener("click", async () => {
        cleanupListeners();
        await signOut(auth);
        window.location.href = "index.html";
    });
}

// --- Boot All Admin Modules (Only After Admin Verification) ---
function initAdminDashboard() {
    loadStats();
    prefillLivePollAndNotice();
    subscribeToReports();
    subscribeToRooms();
}

// 1. Fetch Platform Counts (Cost-Optimized Aggregation Queries)
async function loadStats() {
    try {
        const [usersCountSnap, notesCountSnap] = await Promise.all([
            getCountFromServer(collection(db, "users")),
            getCountFromServer(collection(db, "academic_resources"))
        ]);

        setText("stat-users", usersCountSnap.data().count);
        setText("stat-notes", notesCountSnap.data().count);
    } catch (error) {
        console.error("Stats fetch error:", error);
        setText("stat-users", "—");
        setText("stat-notes", "—");
    }
}

// 2. Pre-fill Today's Live Poll & Global Notice so Admin sees current live values
async function prefillLivePollAndNotice() {
    try {
        const todayId = `poll_${getTodayDateString()}`;
        const [pollSnap, noticeSnap] = await Promise.all([
            getDoc(doc(db, "polls", todayId)),
            getDoc(doc(db, "app_settings", "global_notice"))
        ]);

        if (pollSnap.exists()) {
            const p = pollSnap.data();
            if (pollQuestionEl && !pollQuestionEl.value) pollQuestionEl.value = p.question || "";
            if (pollOpt1El && !pollOpt1El.value) pollOpt1El.value = p.optionA || "";
            if (pollOpt2El && !pollOpt2El.value) pollOpt2El.value = p.optionB || "";
        }

        if (noticeSnap.exists()) {
            const n = noticeSnap.data();
            if (noticeTextEl && !noticeTextEl.value) noticeTextEl.value = n.content || "";
        }
    } catch (error) {
        console.error("Prefill error:", error);
    }
}

// 3. Update Daily Poll
if (updatePollBtn) {
    updatePollBtn.addEventListener("click", async () => {
        const q = pollQuestionEl.value.trim();
        const a = pollOpt1El.value.trim();
        const b = pollOpt2El.value.trim();

        if (!q || !a || !b) {
            showToast("Please fill the poll question and both options.", "error");
            return;
        }

        updatePollBtn.disabled = true;
        const originalText = updatePollBtn.textContent;
        updatePollBtn.textContent = "Pushing Poll...";

        try {
            const todayString = getTodayDateString();
            await setDoc(doc(db, "polls", `poll_${todayString}`), {
                question: q,
                optionA: a,
                optionB: b,
                votesA: 0,
                votesB: 0,
                votedUsers: [],
                updatedAt: new Date()
            });
            showToast("Poll updated live for today!", "success");
        } catch (error) {
            console.error("Poll update failed:", error);
            showToast("Failed to update poll: " + error.message, "error");
        } finally {
            updatePollBtn.disabled = false;
            updatePollBtn.textContent = originalText;
        }
    });
}

// 4. Update Global Campus Notice
if (updateNoticeBtn) {
    updateNoticeBtn.addEventListener("click", async () => {
        const text = noticeTextEl.value.trim();
        if (!text) {
            showToast("Notice text cannot be empty.", "error");
            return;
        }

        updateNoticeBtn.disabled = true;
        const originalText = updateNoticeBtn.textContent;
        updateNoticeBtn.textContent = "Updating...";

        try {
            await setDoc(doc(db, "app_settings", "global_notice"), {
                content: text,
                updatedAt: new Date()
            });
            showToast("Global campus notice updated!", "success");
        } catch (error) {
            console.error("Notice update failed:", error);
            showToast("Failed to update notice: " + error.message, "error");
        } finally {
            updateNoticeBtn.disabled = false;
            updateNoticeBtn.textContent = originalText;
        }
    });
}

// 5. Real-Time Moderation Queue (Reports)
function subscribeToReports() {
    if (!reportsListEl) return;

    const reportsRef = collection(db, "reported_content");
    unsubReports = onSnapshot(reportsRef, (snapshot) => {
        setText("stat-reports", snapshot.size);

        if (snapshot.empty) {
            reportsListEl.innerHTML = "<p style='color: #10b981; font-weight: bold; margin: 0;'>🎉 Zero pending reports. Campus is safe!</p>";
            return;
        }

        reportsListEl.innerHTML = snapshot.docs.map((reportDoc) => {
            const data = reportDoc.data();
            const collectionName = data.reportedFromCollection || "unknown";
            const postId = data.reportedPostId || "";

            return `
                <div style="border: 1px solid var(--border, #e2e8f0); padding: 15px; border-radius: 8px; background: white; display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap;">
                    <div>
                        <p style="margin: 0; font-weight: bold;">Collection: <span style="color: #e11d48;">${escapeHTML(collectionName)}</span></p>
                        <p style="margin: 5px 0 0 0; font-size: 13px; color: gray;">Item ID: ${escapeHTML(postId)}</p>
                    </div>
                    <div style="display: flex; gap: 10px;">
                        <button type="button" data-report-action="dismiss" data-report-id="${escapeHTML(reportDoc.id)}"
                            style="background: var(--surface, #f8fafc); color: var(--text-main, #0f172a); border: 1px solid var(--border, #e2e8f0); padding: 8px 15px; border-radius: 6px; cursor: pointer; font-weight: 600;">
                            Ignore
                        </button>
                        <button type="button" data-report-action="delete" data-report-id="${escapeHTML(reportDoc.id)}" data-collection="${escapeHTML(collectionName)}" data-post-id="${escapeHTML(postId)}"
                            style="background: #e11d48; color: white; border: none; padding: 8px 15px; border-radius: 6px; cursor: pointer; font-weight: 600;">
                            Delete Content
                        </button>
                    </div>
                </div>
            `;
        }).join("");
    }, (error) => {
        console.error("Reports listener error:", error);
        reportsListEl.innerHTML = "<p style='color: #dc2626; margin: 0;'>Could not load reports. Check Firestore rules.</p>";
    });
}

// Delegated click handler for Moderation Queue
if (reportsListEl) {
    reportsListEl.addEventListener("click", async (e) => {
        const btn = e.target.closest("button[data-report-action]");
        if (!btn) return;

        const action = btn.dataset.reportAction;
        const reportId = btn.dataset.reportId;
        if (!reportId) return;

        if (action === "dismiss") {
            if (!confirm("Dismiss this report?")) return;
            btn.disabled = true;
            try {
                await deleteDoc(doc(db, "reported_content", reportId));
                showToast("Report dismissed.", "info");
            } catch (error) {
                console.error("Dismiss error:", error);
                showToast("Could not dismiss report.", "error");
                btn.disabled = false;
            }
        } else if (action === "delete") {
            const collectionName = btn.dataset.collection;
            const postId = btn.dataset.postId;

            if (!MODERATABLE_COLLECTIONS.has(collectionName) || !postId) {
                showToast("Invalid collection or item ID in report.", "error");
                return;
            }

            if (!confirm(`🚨 Permanently delete this item from "${collectionName}"?`)) return;

            btn.disabled = true;
            try {
                await deleteDoc(doc(db, collectionName, postId));
                await deleteDoc(doc(db, "reported_content", reportId));
                showToast("Reported content deleted successfully.", "success");
                loadStats(); // Refresh counts if a note was deleted
            } catch (error) {
                console.error("Delete reported content error:", error);
                showToast("Error deleting content. Check Firebase Admin Rules.", "error");
                btn.disabled = false;
            }
        }
    });
}

// 6. Real-Time Rooms, PG & Mess Management Hub
function subscribeToRooms() {
    if (!roomsListEl) return;

    const q = query(collection(db, "campus_rooms"), orderBy("createdAt", "desc"));
    unsubRooms = onSnapshot(q, (snapshot) => {
        allAdminRooms = snapshot.docs.map((docSnap) => ({
            id: docSnap.id,
            ...docSnap.data()
        }));

        const total = allAdminRooms.length;
        const pending = allAdminRooms.filter((r) => !r.isVerified).length;
        const featured = allAdminRooms.filter((r) => Boolean(r.isFeatured)).length;

        setText("stat-rooms", total);
        setText("stat-pending-rooms", pending);
        setText("stat-featured-rooms", featured);

        renderAdminRooms();
    }, (error) => {
        console.error("Admin rooms listener error:", error);
        roomsListEl.innerHTML = "<p style='color: #dc2626; margin: 0;'>Could not load room listings. Check Firestore rules for <b>campus_rooms</b>.</p>";
    });
}

function renderAdminRooms() {
    if (!roomsListEl) return;

    const searchTerm = (roomSearchEl ? roomSearchEl.value : "").trim().toLowerCase();
    const filterMode = roomFilterEl ? roomFilterEl.value : "ALL";

    const filtered = allAdminRooms.filter((room) => {
        if (filterMode === "PENDING" && room.isVerified) return false;
        if (filterMode === "VERIFIED" && !room.isVerified) return false;
        if (filterMode === "FEATURED" && !room.isFeatured) return false;
        if (filterMode === "OCCUPIED" && room.isAvailable !== false) return false;

        if (searchTerm) {
            const haystack = `${room.title || ""} ${room.area || ""} ${room.city || ""} ${room.nearestCollege || ""} ${room.contactPhone || ""} ${room.type || ""}`.toLowerCase();
            if (!haystack.includes(searchTerm)) return false;
        }
        return true;
    });

    if (filtered.length === 0) {
        roomsListEl.innerHTML = "<p style='color: #64748b; margin: 0;'>No room listings match this filter.</p>";
        return;
    }

    roomsListEl.innerHTML = filtered.map((room) => {
        const isAvailable = room.isAvailable !== false;
        const isVerified = Boolean(room.isVerified);
        const isFeatured = Boolean(room.isFeatured);
        const phone = sanitizeIndianMobile(room.contactPhone);
        const firstPhoto = Array.isArray(room.photos) && room.photos.length > 0 ? getThumbUrl(room.photos[0]) : "";

        const waMsg = encodeURIComponent(
            `Hello! I am contacting from CampusSocial.in Admin Team to verify your listing "${room.title}" (${room.area}, ${room.city}).`
        );

        return `
            <div style="border: 1px solid ${isFeatured ? "#f59e0b" : "var(--border, #e2e8f0)"}; background: ${isFeatured ? "#fffbeb" : "#fff"}; padding: 14px 16px; border-radius: 10px; display: flex; justify-content: space-between; align-items: flex-start; gap: 14px; flex-wrap: wrap;">
                <div style="display: flex; gap: 12px; flex: 1; min-width: 250px; align-items: flex-start;">
                    ${firstPhoto ? `
                        <img src="${escapeHTML(firstPhoto)}" alt="Room thumbnail" loading="lazy"
                            style="width: 72px; height: 58px; object-fit: cover; border-radius: 8px; border: 1px solid #e2e8f0; flex-shrink: 0;">
                    ` : ""}
                    <div style="min-width: 0;">
                        <div style="display: flex; gap: 6px; flex-wrap: wrap; margin-bottom: 6px;">
                            <span style="font-size: 11px; font-weight: 700; padding: 3px 8px; border-radius: 999px; background: #e0e7ff; color: #3730a3;">${escapeHTML(room.type)}</span>
                            <span style="font-size: 11px; font-weight: 700; padding: 3px 8px; border-radius: 999px; background: #f1f5f9; color: #334155;">${escapeHTML(room.gender)}</span>
                            <span style="font-size: 11px; font-weight: 700; padding: 3px 8px; border-radius: 999px; background: ${isAvailable ? "#dcfce7; color: #166534;" : "#fee2e2; color: #991b1b;"}">${isAvailable ? "Available" : "Occupied"}</span>
                            ${isVerified
                                ? `<span style="font-size: 11px; font-weight: 700; padding: 3px 8px; border-radius: 999px; background: #dbeafe; color: #1d4ed8;">✅ Verified</span>`
                                : `<span style="font-size: 11px; font-weight: 700; padding: 3px 8px; border-radius: 999px; background: #fef3c7; color: #b45309;">⏳ Pending</span>`
                            }
                            ${isFeatured
                                ? `<span style="font-size: 11px; font-weight: 700; padding: 3px 8px; border-radius: 999px; background: #fef3c7; color: #92400e; border: 1px solid #f59e0b;">⭐ Featured</span>`
                                : ""
                            }
                        </div>

                        <h4 style="margin: 0 0 4px; font-size: 15px; color: #0f172a; word-break: break-word;">${escapeHTML(room.title)}</h4>

                        <p style="margin: 0; font-size: 13px; color: #475569;">
                            <strong>${escapeHTML(formatINR(room.rent))}/mo</strong> • ${escapeHTML(room.area)}, ${escapeHTML(room.city)} (Near ${escapeHTML(room.nearestCollege)})
                        </p>

                        ${phone ? `
                            <p style="margin: 6px 0 0; font-size: 12px; color: #64748b;">
                                📞 ${escapeHTML(phone)} •
                                <a href="tel:+91${escapeHTML(phone)}" style="color: #2563eb; text-decoration: none; font-weight: 600;">Call to Verify</a> •
                                <a href="https://wa.me/91${escapeHTML(phone)}?text=${waMsg}" target="_blank" rel="noopener noreferrer" style="color: #16a34a; text-decoration: none; font-weight: 600;">WhatsApp Owner</a>
                            </p>
                        ` : ""}
                    </div>
                </div>

                <div style="display: flex; gap: 8px; flex-wrap: wrap; align-items: center;">
                    <button type="button" data-room-action="toggle-verify" data-room-id="${escapeHTML(room.id)}" data-val="${isVerified}"
                        style="padding: 7px 11px; border-radius: 6px; border: 1px solid ${isVerified ? "#93c5fd" : "#cbd5e1"}; background: ${isVerified ? "#eff6ff" : "#f8fafc"}; color: ${isVerified ? "#1d4ed8" : "#334155"}; font-size: 12px; font-weight: 600; cursor: pointer;">
                        ${isVerified ? "✅ Verified" : "Verify"}
                    </button>

                    <button type="button" data-room-action="toggle-feature" data-room-id="${escapeHTML(room.id)}" data-val="${isFeatured}"
                        style="padding: 7px 11px; border-radius: 6px; border: 1px solid ${isFeatured ? "#f59e0b" : "#cbd5e1"}; background: ${isFeatured ? "#fef3c7" : "#f8fafc"}; color: ${isFeatured ? "#92400e" : "#334155"}; font-size: 12px; font-weight: 600; cursor: pointer;">
                        ${isFeatured ? "⭐ Featured" : "Make Featured"}
                    </button>

                    <button type="button" data-room-action="toggle-avail" data-room-id="${escapeHTML(room.id)}" data-val="${isAvailable}"
                        style="padding: 7px 11px; border-radius: 6px; border: 1px solid #cbd5e1; background: #f8fafc; color: #334155; font-size: 12px; font-weight: 600; cursor: pointer;">
                        ${isAvailable ? "Mark Full" : "Mark Available"}
                    </button>

                    <button type="button" data-room-action="delete" data-room-id="${escapeHTML(room.id)}"
                        style="padding: 7px 11px; border-radius: 6px; border: none; background: #dc2626; color: #fff; font-size: 12px; font-weight: 600; cursor: pointer;">
                        Delete
                    </button>
                </div>
            </div>
        `;
    }).join("");
}

// Room Filters & Delegated Click Actions
if (roomSearchEl) roomSearchEl.addEventListener("input", renderAdminRooms);
if (roomFilterEl) roomFilterEl.addEventListener("change", renderAdminRooms);

if (roomsListEl) {
    roomsListEl.addEventListener("click", async (e) => {
        const btn = e.target.closest("button[data-room-action]");
        if (!btn) return;

        const action = btn.dataset.roomAction;
        const roomId = btn.dataset.roomId;
        if (!roomId) return;

        btn.disabled = true;
        try {
            if (action === "toggle-verify") {
                const current = btn.dataset.val === "true";
                await updateDoc(doc(db, "campus_rooms", roomId), { isVerified: !current });
                showToast(!current ? "Listing verified!" : "Verification removed.", "success");
            } else if (action === "toggle-feature") {
                const current = btn.dataset.val === "true";
                await updateDoc(doc(db, "campus_rooms", roomId), { isFeatured: !current });
                showToast(!current ? "Listing promoted to Featured!" : "Removed from Featured.", "success");
            } else if (action === "toggle-avail") {
                const current = btn.dataset.val === "true";
                await updateDoc(doc(db, "campus_rooms", roomId), { isAvailable: !current });
                showToast(!current ? "Marked as Available." : "Marked as Full / Occupied.", "info");
            } else if (action === "delete") {
                if (confirm("🚨 Permanently delete this room/PG listing?")) {
                    await deleteDoc(doc(db, "campus_rooms", roomId));
                    showToast("Room listing deleted.", "info");
                }
            }
        } catch (error) {
            console.error("Admin room action error:", error);
            showToast("Action failed: " + error.message, "error");
        } finally {
            btn.disabled = false;
        }
    });
}

// 7. Bulk Academic Resources Importer (Quota-Safe Targeted Duplicate Check + Batch Write)
function updateBulkPreviewStatus() {
    if (!bulkJsonEl || !bulkStatusEl) return;

    const rawText = bulkJsonEl.value.trim();
    if (!rawText) {
        bulkStatusEl.style.color = "#64748b";
        bulkStatusEl.textContent = "Ready to import.";
        return;
    }

    try {
        const parsed = JSON.parse(rawText);
        if (!Array.isArray(parsed)) {
            bulkStatusEl.style.color = "#dc2626";
            bulkStatusEl.textContent = "⚠️ Paste a valid JSON array starting with [ and ending with ].";
            return;
        }
        const uni = bulkUniversityEl ? bulkUniversityEl.value : "";
        const cat = bulkCategoryEl ? bulkCategoryEl.value : "";
        const br = bulkBranchEl ? bulkBranchEl.value : "";
        const sem = bulkSemesterEl ? bulkSemesterEl.value : "";

        bulkStatusEl.style.color = "#4f46e5";
        bulkStatusEl.textContent = `📋 ${parsed.length} items ready → ${uni} • ${cat} • ${br} • ${sem}`;
    } catch {
        bulkStatusEl.style.color = "#dc2626";
        bulkStatusEl.textContent = "⚠️ Invalid JSON format. Re-copy the full output from console.";
    }
}

if (bulkJsonEl) {
    bulkJsonEl.addEventListener("input", updateBulkPreviewStatus);
}
[bulkUniversityEl, bulkCategoryEl, bulkBranchEl, bulkSemesterEl].forEach((el) => {
    if (el) el.addEventListener("change", updateBulkPreviewStatus);
});

if (bulkClearBtn && bulkJsonEl) {
    bulkClearBtn.addEventListener("click", () => {
        bulkJsonEl.value = "";
        updateBulkPreviewStatus();
    });
}

if (bulkImportBtn && bulkJsonEl) {
    bulkImportBtn.addEventListener("click", async () => {
        const user = auth.currentUser;
        if (!user || !ADMIN_EMAILS.includes(user.email)) {
            showToast("Admin login required.", "error");
            return;
        }

        const rawText = bulkJsonEl.value.trim();
        if (!rawText) {
            showToast("Pehle copied PDF list paste karo.", "error");
            return;
        }

        let items;
        try {
            items = JSON.parse(rawText);
            if (!Array.isArray(items) || items.length === 0) {
                throw new Error("List empty hai ya valid array nahi hai.");
            }
        } catch (err) {
            showToast("Invalid JSON format: " + err.message, "error");
            return;
        }

        const university = bulkUniversityEl.value;
        const category = bulkCategoryEl.value;
        const branch = bulkBranchEl.value;
        const semester = bulkSemesterEl.value;

        if (!confirm(`Import ${items.length} items into:\n${university} • ${category} • ${branch} • ${semester}?`)) {
            return;
        }

        bulkImportBtn.disabled = true;
        if (bulkClearBtn) bulkClearBtn.disabled = true;
        const origLabel = bulkImportBtn.textContent;
        bulkImportBtn.textContent = "Checking duplicates...";
        if (bulkStatusEl) {
            bulkStatusEl.style.color = "#64748b";
            bulkStatusEl.textContent = `Checking existing ${branch} (${semester}) links...`;
        }

        try {
            // Sirf selected Branch + Semester read karo (poore collection ke bajaye 95%+ reads save honge)
            const existingQuery = query(
                collection(db, "academic_resources"),
                where("branch", "==", branch),
                where("semester", "==", semester)
            );
            const existingSnap = await getDocs(existingQuery);
            const existingKeys = new Set();
            existingSnap.forEach((d) => {
                const data = d.data();
                const u = typeof data.fileUrl === "string" ? data.fileUrl.trim() : "";
                if (u) existingKeys.add(`${data.branch || ""}|${data.semester || ""}|${u}`);
            });

            const validItems = [];
            let skippedDuplicates = 0;
            let skippedInvalid = 0;
            const seenInBatch = new Set();

            for (const item of items) {
                if (!item || typeof item !== "object") {
                    skippedInvalid++;
                    continue;
                }

                const title = String(item.title || "").trim();
                const subject = String(item.subject || title).trim();
                const fileUrl = String(item.fileUrl || "").trim();
                const description = String(item.description || "").trim();

                if (title.length < 3 || !isValidHttpsUrl(fileUrl)) {
                    skippedInvalid++;
                    continue;
                }
                const dedupeKey = `${branch}|${semester}|${fileUrl}`;
                if (existingKeys.has(dedupeKey) || seenInBatch.has(dedupeKey)) {
                    skippedDuplicates++;
                    continue;
                }

                seenInBatch.add(dedupeKey);
                validItems.push({ title, subject, fileUrl, description });
            }

            if (validItems.length === 0) {
                const msg = `Koi naya valid PDF nahi mila (Duplicates: ${skippedDuplicates}, Invalid: ${skippedInvalid}).`;
                if (bulkStatusEl) {
                    bulkStatusEl.style.color = "#d97706";
                    bulkStatusEl.textContent = msg;
                }
                showToast(msg, "info");
                return;
            }

            // Firestore batch limit is 500 writes — commit in safe chunks of 400
            const CHUNK_SIZE = 400;
            let importedCount = 0;

            for (let i = 0; i < validItems.length; i += CHUNK_SIZE) {
                const chunk = validItems.slice(i, i + CHUNK_SIZE);
                const batch = writeBatch(db);

                chunk.forEach((item) => {
                    const newRef = doc(collection(db, "academic_resources"));
                    batch.set(newRef, {
                        title: item.title.slice(0, 120),
                        subject: item.subject.slice(0, 80),
                        university,
                        category,
                        branch,
                        semester,
                        fileUrl: item.fileUrl,
                        description: item.description.slice(0, 240),
                        uploadType: "link",
                        fileName: "",
                        fileSize: 0,
                        cloudinaryPublicId: "",
                        cloudinaryResourceType: "",
                        authorId: user.uid,
                        upvotes: 0,
                        upvotedBy: [],
                        createdAt: serverTimestamp()
                    });
                });

                bulkImportBtn.textContent = `Importing ${importedCount + chunk.length}/${validItems.length}...`;
                await batch.commit();
                importedCount += chunk.length;
            }

            const summary = `✅ Imported ${importedCount} PDFs into ${branch} (${semester})! Skipped: ${skippedDuplicates} duplicates, ${skippedInvalid} invalid.`;
            if (bulkStatusEl) {
                bulkStatusEl.style.color = "#16a34a";
                bulkStatusEl.textContent = summary;
            }
            bulkJsonEl.value = "";
            showToast(`Imported ${importedCount} PDFs successfully!`, "success");
            loadStats(); // Refresh top KPI counter
        } catch (error) {
            console.error("Bulk import error:", error);
            if (bulkStatusEl) {
                bulkStatusEl.style.color = "#dc2626";
                bulkStatusEl.textContent = "❌ Import failed: " + error.message;
            }
            showToast("Import failed: " + error.message, "error");
        } finally {
            bulkImportBtn.disabled = false;
            if (bulkClearBtn) bulkClearBtn.disabled = false;
            bulkImportBtn.textContent = origLabel;
        }
    });
}