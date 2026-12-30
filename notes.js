import { initializeApp } from "https://www.gstatic.com/firebasejs/10.8.1/firebase-app.js";
import {
    getFirestore,
    collection,
    addDoc,
    onSnapshot,
    query,
    orderBy,
    updateDoc,
    deleteDoc,
    doc,
    getDoc,
    arrayUnion,
    arrayRemove,
    increment,
    serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.8.1/firebase-firestore.js";
import { getAuth, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.8.1/firebase-auth.js";
import { getAnalytics } from "https://www.gstatic.com/firebasejs/10.8.1/firebase-analytics.js";

// --- Firebase Setup (Matches dashboard.js) ---
const firebaseConfig = {
    apiKey: "AIzaSyDzJgmqfAJldLXuwRLjdHbhRi7Xi0I9WGU",
    authDomain: "campus-socia.firebaseapp.com",
    databaseURL: "https://campus-socia-default-rtdb.firebaseio.com",
    projectId: "campus-socia",
    storageBucket: "campus-socia.firebasestorage.app",
    messagingSenderId: "72432391092",
    appId: "1:72432391092:web:d97a1701b402a0ccf758e1",
    measurementId: "G-BTNMN5KHZL"
};

const app = initializeApp(firebaseConfig);
const db = getFirestore(app);
const auth = getAuth(app);
getAnalytics(app);

const adminEmails = [
    "sanidhyapethe@gmail.com",
    "chaitaliholey6@gmail.com"
];

// --- App State ---
let currentUser = null;
let allResources = [];
const userCache = {};

// --- DOM References ---
const gridEl = document.getElementById("resources-grid");
const countEl = document.getElementById("results-count");
const searchInput = document.getElementById("search-input");
const filterUniversity = document.getElementById("filter-university");
const filterBranch = document.getElementById("filter-branch");
const filterSemester = document.getElementById("filter-semester");
const filterCategory = document.getElementById("filter-category");
const sortBy = document.getElementById("sort-by");
const resetFiltersBtn = document.getElementById("reset-filters-btn");

const uploadModal = document.getElementById("upload-modal");
const openModalBtn = document.getElementById("open-upload-modal-btn");
const heroUploadBtn = document.getElementById("hero-upload-btn");
const closeModalBtn = document.getElementById("close-upload-modal-btn");
const uploadForm = document.getElementById("upload-resource-form");
const submitBtn = document.getElementById("submit-resource-btn");

// --- Security & Utility Helpers ---
function escapeHTML(str) {
    if (!str) return "";
    const div = document.createElement("div");
    div.textContent = str;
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

function canUserUpload() {
    const COOLDOWN_MS = 30000; // 30 sec anti-spam cooldown
    const lastUpload = Number(localStorage.getItem("last_resource_upload") || 0);
    if (Date.now() - lastUpload < COOLDOWN_MS) {
        const waitSec = Math.ceil((COOLDOWN_MS - (Date.now() - lastUpload)) / 1000);
        alert(`⏳ Please wait ${waitSec} seconds before uploading another resource.`);
        return false;
    }
    return true;
}

async function getFreshUserData(uid) {
    if (!uid) return { fullName: "Campus Student", branch: "", year: "" };
    if (userCache[uid]) return userCache[uid];

    try {
        const snap = await getDoc(doc(db, "users", uid));
        if (snap.exists()) {
            userCache[uid] = snap.data();
            return userCache[uid];
        }
    } catch (err) {
        console.error("User fetch error:", err);
    }
    return { fullName: "Campus Student", branch: "Student", year: "" };
}

function getCategoryBadgeClass(category) {
    switch (category) {
        case "Notes": return "badge-notes";
        case "PYQs": return "badge-pyqs";
        case "Practicals": return "badge-practicals";
        case "Assignments": return "badge-assignments";
        default: return "badge-meta";
    }
}

// --- Modal Controls ---
function openModal() { uploadModal.classList.add("open"); }
function closeModal() { uploadModal.classList.remove("open"); }

openModalBtn.addEventListener("click", openModal);
heroUploadBtn.addEventListener("click", openModal);
closeModalBtn.addEventListener("click", closeModal);
uploadModal.addEventListener("click", (e) => {
    if (e.target === uploadModal) closeModal();
});

// --- Auth Guard & Init ---
onAuthStateChanged(auth, (user) => {
    if (!user) {
        window.location.href = "index.html";
        return;
    }
    currentUser = user;
    subscribeToResources();
});

// --- Real-Time Firestore Listener ---
function subscribeToResources() {
    const q = query(collection(db, "academic_resources"), orderBy("createdAt", "desc"));

    onSnapshot(q, async (snapshot) => {
        const items = [];
        for (const docSnap of snapshot.docs) {
            const data = docSnap.data();
            const authorInfo = await getFreshUserData(data.authorId);
            items.push({
                id: docSnap.id,
                ...data,
                authorName: authorInfo.fullName || "Campus Student",
                authorBranch: authorInfo.branch || ""
            });
        }
        allResources = items;
        renderFilteredResources();
    }, (error) => {
        console.error("Error loading resources:", error);
        gridEl.innerHTML = `<div class="ah-empty">❌ Could not load resources. Check Firestore rules for <b>academic_resources</b>.</div>`;
    });
}

// --- Filter, Sort & Render ---
function renderFilteredResources() {
    const searchTerm = searchInput.value.trim().toLowerCase();
    const uni = filterUniversity.value;
    const branch = filterBranch.value;
    const sem = filterSemester.value;
    const cat = filterCategory.value;
    const sortMode = sortBy.value;

    let filtered = allResources.filter((item) => {
        const matchesUni = uni === "ALL" || item.university === uni;
        const matchesBranch = branch === "ALL" || item.branch === branch;
        const matchesSem = sem === "ALL" || item.semester === sem;
        const matchesCat = cat === "ALL" || item.category === cat;

        const haystack = `${item.title || ""} ${item.subject || ""} ${item.description || ""}`.toLowerCase();
        const matchesSearch = !searchTerm || haystack.includes(searchTerm);

        return matchesUni && matchesBranch && matchesSem && matchesCat && matchesSearch;
    });

    if (sortMode === "helpful") {
        filtered.sort((a, b) => (b.upvotes || 0) - (a.upvotes || 0));
    }

    countEl.textContent = `Showing ${filtered.length} of ${allResources.length} resources`;

    if (filtered.length === 0) {
        gridEl.innerHTML = `
            <div class="ah-empty">
                <p style="font-size: 16px; margin: 0 0 8px;">No study resources match your filters yet.</p>
                <p style="font-size: 13px; margin: 0;">Be the first to upload notes or PYQs for this subject!</p>
            </div>
        `;
        return;
    }

    const isAdmin = currentUser && adminEmails.includes(currentUser.email);

    gridEl.innerHTML = filtered.map((item) => {
        const upvotedBy = Array.isArray(item.upvotedBy) ? item.upvotedBy : [];
        const hasUpvoted = currentUser && upvotedBy.includes(currentUser.uid);
        const canDelete = currentUser && (item.authorId === currentUser.uid || isAdmin);
        const safeUrl = isValidHttpsUrl(item.fileUrl) ? item.fileUrl : "#";

        return `
            <article class="ah-card">
                <div>
                    <div class="ah-badges">
                        <span class="ah-badge ${getCategoryBadgeClass(item.category)}">${escapeHTML(item.category)}</span>
                        <span class="ah-badge badge-meta">${escapeHTML(item.university)}</span>
                        <span class="ah-badge badge-meta">${escapeHTML(item.branch)} • ${escapeHTML(item.semester)}</span>
                    </div>
                    <h3 class="ah-card-title" style="margin-top: 10px;">${escapeHTML(item.title)}</h3>
                    <p class="ah-card-subject">📘 ${escapeHTML(item.subject)}</p>
                    ${item.description ? `<p class="ah-card-desc">${escapeHTML(item.description)}</p>` : ""}
                </div>

                <div class="ah-card-footer">
                    <div class="ah-uploader">
                        Uploaded by <strong>${escapeHTML(item.authorName)}</strong>
                        ${item.authorBranch ? `(${escapeHTML(item.authorBranch)})` : ""}
                    </div>
                    <div class="ah-card-actions">
                        <div class="ah-action-left">
                            <button
                                class="ah-upvote-btn ${hasUpvoted ? "upvoted" : ""}"
                                onclick="window.toggleUpvote('${item.id}', ${hasUpvoted})"
                            >
                                👍 ${item.upvotes || 0}
                            </button>
                            <button
                                class="ah-icon-btn"
                                style="color: #e11d48;"
                                onclick="window.reportResource('${item.id}')"
                                title="Report broken or spam link"
                            >
                                ⚠️ Report
                            </button>
                            ${canDelete ? `
                                <button
                                    class="ah-icon-btn"
                                    style="color: #dc2626;"
                                    onclick="window.deleteResource('${item.id}')"
                                    title="Delete resource"
                                >
                                    🗑️ Delete
                                </button>
                            ` : ""}
                        </div>
                        <a href="${escapeHTML(safeUrl)}" target="_blank" rel="noopener noreferrer" class="ah-open-link">
                            Open PDF ↗
                        </a>
                    </div>
                </div>
            </article>
        `;
    }).join("");
}

// --- Filter Event Listeners ---
[searchInput, filterUniversity, filterBranch, filterSemester, filterCategory, sortBy].forEach((el) => {
    el.addEventListener("input", renderFilteredResources);
    el.addEventListener("change", renderFilteredResources);
});

resetFiltersBtn.addEventListener("click", () => {
    searchInput.value = "";
    filterUniversity.value = "ALL";
    filterBranch.value = "ALL";
    filterSemester.value = "ALL";
    filterCategory.value = "ALL";
    sortBy.value = "newest";
    renderFilteredResources();
});

// --- Upload Form Submission ---
uploadForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!currentUser) return;
    if (!canUserUpload()) return;

    const title = document.getElementById("res-title").value.trim();
    const subject = document.getElementById("res-subject").value.trim();
    const university = document.getElementById("res-university").value;
    const category = document.getElementById("res-category").value;
    const branch = document.getElementById("res-branch").value;
    const semester = document.getElementById("res-semester").value;
    const fileUrl = document.getElementById("res-link").value.trim();
    const description = document.getElementById("res-desc").value.trim();

    if (!isValidHttpsUrl(fileUrl)) {
        alert("⚠️ Please enter a valid secure link starting with https:// (e.g., Google Drive share link).");
        return;
    }

    submitBtn.disabled = true;
    submitBtn.textContent = "Publishing...";

    try {
        await addDoc(collection(db, "academic_resources"), {
            title,
            subject,
            university,
            category,
            branch,
            semester,
            fileUrl,
            description,
            authorId: currentUser.uid,
            upvotes: 0,
            upvotedBy: [],
            createdAt: serverTimestamp()
        });

        localStorage.setItem("last_resource_upload", String(Date.now()));
        uploadForm.reset();
        closeModal();
        alert("✅ Resource published to Academic Hub!");
    } catch (error) {
        console.error("Upload failed:", error);
        alert("❌ Upload failed: " + error.message);
    } finally {
        submitBtn.disabled = false;
        submitBtn.textContent = "Publish to Academic Hub";
    }
});

// --- Global Interactive Actions ---
window.toggleUpvote = async (resourceId, hasUpvoted) => {
    if (!currentUser) return;
    const ref = doc(db, "academic_resources", resourceId);
    try {
        if (hasUpvoted) {
            await updateDoc(ref, {
                upvotedBy: arrayRemove(currentUser.uid),
                upvotes: increment(-1)
            });
        } else {
            await updateDoc(ref, {
                upvotedBy: arrayUnion(currentUser.uid),
                upvotes: increment(1)
            });
        }
    } catch (error) {
        console.error("Upvote error:", error);
    }
};

window.deleteResource = async (resourceId) => {
    if (!confirm("Delete this study resource permanently?")) return;
    try {
        await deleteDoc(doc(db, "academic_resources", resourceId));
    } catch (error) {
        console.error("Delete error:", error);
        alert("❌ Could not delete resource.");
    }
};

window.reportResource = async (resourceId) => {
    if (!currentUser) return;
    if (!confirm("Report this resource as broken link or spam to admins?")) return;
    try {
        await addDoc(collection(db, "reported_content"), {
            reportedPostId: resourceId,
            reportedFromCollection: "academic_resources",
            reportedBy: currentUser.uid,
            timestamp: new Date()
        });
        alert("✅ Reported to admins. Thank you for keeping Academic Hub clean!");
    } catch (error) {
        console.error("Report error:", error);
        alert("❌ Could not submit report.");
    }
};