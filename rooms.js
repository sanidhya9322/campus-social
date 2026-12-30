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
    serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.8.1/firebase-firestore.js";
import { getAuth, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.8.1/firebase-auth.js";
import { getAnalytics } from "https://www.gstatic.com/firebasejs/10.8.1/firebase-analytics.js";

// --- Firebase Configuration ---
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

// --- Cloudinary Unsigned Configuration ---
const CLOUDINARY_CLOUD_NAME = "c7hts2qe";
const CLOUDINARY_UPLOAD_PRESET = "campussocial_notes";
const CLOUDINARY_IMAGE_URL = `https://api.cloudinary.com/v1_1/${CLOUDINARY_CLOUD_NAME}/image/upload`;

const MAX_PHOTOS = 3;
const MAX_RAW_PHOTO_BYTES = 12 * 1024 * 1024; // 12 MB raw before compression
const COMPRESS_MAX_DIM = 1280;
const COMPRESS_QUALITY = 0.8;
const POST_COOLDOWN_MS = 45000; // 45 sec anti-spam cooldown

const ADMIN_EMAILS = [
    "sanidhyapethe@gmail.com",
    "chaitaliholey6@gmail.com"
];

// --- Initialize Firebase ---
const app = initializeApp(firebaseConfig);
const db = getFirestore(app);
const auth = getAuth(app);
getAnalytics(app);

// --- App State ---
let currentUser = null;
let allRooms = [];
let unsubscribeRooms = null;
let selectedPhotos = []; // Array of { file, previewUrl }
let isSubmitting = false;
let toastTimer = null;

const userCache = new Map();
const userInFlight = new Map();

// --- DOM References ---
const gridEl = document.getElementById("rooms-grid");
const countEl = document.getElementById("rooms-count");
const searchInput = document.getElementById("search-rooms");
const filterCity = document.getElementById("filter-city");
const filterType = document.getElementById("filter-type");
const filterGender = document.getElementById("filter-gender");
const filterMaxRent = document.getElementById("filter-max-rent");
const sortRooms = document.getElementById("sort-rooms");
const resetFiltersBtn = document.getElementById("reset-room-filters-btn");

const roomModal = document.getElementById("room-modal");
const openModalBtn = document.getElementById("open-room-modal-btn");
const heroPostBtn = document.getElementById("hero-post-room-btn");
const closeModalBtn = document.getElementById("close-room-modal-btn");
const roomForm = document.getElementById("room-form");
const submitBtn = document.getElementById("submit-room-btn");

const photoDropZone = document.getElementById("photo-drop-zone");
const photoInput = document.getElementById("room-photos-input");
const photoPreviewGrid = document.getElementById("photo-preview-grid");

const formErrorEl = document.getElementById("room-form-error");
const progressWrap = document.getElementById("room-progress-wrap");
const progressStatus = document.getElementById("room-progress-status");
const progressPct = document.getElementById("room-progress-pct");
const progressBar = document.getElementById("room-progress-bar");

const lightbox = document.getElementById("photo-lightbox");
const lightboxImg = document.getElementById("lightbox-img");
const lightboxClose = document.getElementById("lightbox-close");
const toastEl = document.getElementById("rm-toast");

// --- Security & Formatting Helpers ---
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

function sanitizeIndianMobile(raw) {
    const digits = String(raw || "").replace(/\D/g, "");
    let cleaned = digits;
    if (cleaned.length === 12 && cleaned.startsWith("91")) {
        cleaned = cleaned.slice(2);
    } else if (cleaned.length === 11 && cleaned.startsWith("0")) {
        cleaned = cleaned.slice(1);
    }
    return /^[6-9]\d{9}$/.test(cleaned) ? cleaned : null;
}

function formatINR(amount) {
    const num = Number(amount);
    if (!Number.isFinite(num) || num <= 0) return "Contact for price";
    return `₹${num.toLocaleString("en-IN")}`;
}

function getOptimizedCloudinaryUrl(url, width = 720) {
    if (!isValidHttpsUrl(url)) return "";
    const marker = "/image/upload/";
    if (url.includes("res.cloudinary.com") && url.includes(marker)) {
        return url.replace(marker, `${marker}f_auto,q_auto,w_${width}/`);
    }
    return url;
}

function formatPostedDate(timestamp) {
    if (!timestamp || typeof timestamp.toDate !== "function") return "Just now";
    return timestamp.toDate().toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
}

function showToast(message, type = "info") {
    if (toastTimer) clearTimeout(toastTimer);
    toastEl.textContent = message;
    toastEl.className = "rm-toast visible";
    if (type === "error") toastEl.classList.add("toast-error");
    if (type === "success") toastEl.classList.add("toast-success");
    toastTimer = setTimeout(() => toastEl.classList.remove("visible"), 3200);
}

function showFormError(msg) {
    formErrorEl.textContent = msg;
    formErrorEl.classList.add("visible");
}

function clearFormError() {
    formErrorEl.textContent = "";
    formErrorEl.classList.remove("visible");
}

function canUserPostListing() {
    const last = Number(localStorage.getItem("last_room_post") || 0);
    const elapsed = Date.now() - last;
    if (elapsed < POST_COOLDOWN_MS) {
        const waitSec = Math.ceil((POST_COOLDOWN_MS - elapsed) / 1000);
        showFormError(`Please wait ${waitSec} seconds before posting another listing.`);
        return false;
    }
    return true;
}

async function getFreshUserData(uid) {
    if (!uid) return { fullName: "Campus Student", branch: "" };
    if (userCache.has(uid)) return userCache.get(uid);
    if (userInFlight.has(uid)) return userInFlight.get(uid);

    const req = (async () => {
        try {
            const snap = await getDoc(doc(db, "users", uid));
            const data = snap.exists() ? snap.data() : { fullName: "Campus Student", branch: "" };
            userCache.set(uid, data);
            return data;
        } catch (err) {
            console.error("User fetch error:", err);
            return { fullName: "Campus Student", branch: "" };
        } finally {
            userInFlight.delete(uid);
        }
    })();

    userInFlight.set(uid, req);
    return req;
}

// --- Client-Side Image Compression (Saves Bandwidth & Cloudinary Quota) ---
function compressImageFile(file) {
    return new Promise((resolve) => {
        if (!file || file.size <= 350 * 1024) {
            resolve(file);
            return;
        }

        const reader = new FileReader();
        reader.onerror = () => resolve(file);
        reader.onload = (event) => {
            const img = new Image();
            img.onerror = () => resolve(file);
            img.onload = () => {
                let { width, height } = img;
                if (width > COMPRESS_MAX_DIM || height > COMPRESS_MAX_DIM) {
                    const ratio = Math.min(COMPRESS_MAX_DIM / width, COMPRESS_MAX_DIM / height);
                    width = Math.round(width * ratio);
                    height = Math.round(height * ratio);
                }

                const canvas = document.createElement("canvas");
                canvas.width = width;
                canvas.height = height;
                const ctx = canvas.getContext("2d");
                if (!ctx) {
                    resolve(file);
                    return;
                }
                ctx.drawImage(img, 0, 0, width, height);

                canvas.toBlob((blob) => {
                    if (!blob || blob.size >= file.size) {
                        resolve(file);
                        return;
                    }
                    const safeBase = (file.name || "room").replace(/\.[^/.]+$/, "");
                    resolve(new File([blob], `${safeBase}.jpg`, { type: "image/jpeg" }));
                }, "image/jpeg", COMPRESS_QUALITY);
            };
            img.src = event.target.result;
        };
        reader.readAsDataURL(file);
    });
}

function uploadImageToCloudinary(file, onProgress) {
    return new Promise((resolve, reject) => {
        const formData = new FormData();
        formData.append("file", file);
        formData.append("upload_preset", CLOUDINARY_UPLOAD_PRESET);

        const xhr = new XMLHttpRequest();
        xhr.open("POST", CLOUDINARY_IMAGE_URL);
        xhr.timeout = 60000;

        xhr.upload.addEventListener("progress", (e) => {
            if (e.lengthComputable && typeof onProgress === "function") {
                onProgress(e.loaded / e.total);
            }
        });

        xhr.addEventListener("load", () => {
            let data = null;
            try {
                data = JSON.parse(xhr.responseText);
            } catch {
                reject(new Error(`Invalid Cloudinary response (HTTP ${xhr.status}).`));
                return;
            }
            if (xhr.status >= 200 && xhr.status < 300 && data && data.secure_url) {
                resolve(data.secure_url);
            } else {
                const msg = (data && data.error && data.error.message) || `Photo upload failed (HTTP ${xhr.status}).`;
                reject(new Error(msg));
            }
        });

        xhr.addEventListener("error", () => reject(new Error("Network error while uploading photo.")));
        xhr.addEventListener("timeout", () => reject(new Error("Photo upload timed out. Try smaller photos.")));
        xhr.send(formData);
    });
}

// --- Photo Picker UI ---
function addSelectedPhotos(fileList) {
    clearFormError();
    const incoming = Array.from(fileList || []);
    if (incoming.length === 0) return;

    for (const file of incoming) {
        if (selectedPhotos.length >= MAX_PHOTOS) {
            showFormError(`Maximum ${MAX_PHOTOS} photos allowed per listing.`);
            break;
        }
        if (!file.type || !file.type.startsWith("image/")) {
            showFormError("Sirf JPG, PNG, ya WebP images select karein.");
            continue;
        }
        if (file.size > MAX_RAW_PHOTO_BYTES) {
            showFormError(`"${file.name}" 12 MB se badi hai. Chhoti image select karein.`);
            continue;
        }
        selectedPhotos.push({
            file,
            previewUrl: URL.createObjectURL(file)
        });
    }

    photoInput.value = "";
    renderPhotoPreviews();
}

function clearSelectedPhotos() {
    selectedPhotos.forEach((item) => URL.revokeObjectURL(item.previewUrl));
    selectedPhotos = [];
    photoInput.value = "";
    renderPhotoPreviews();
}

function renderPhotoPreviews() {
    photoPreviewGrid.innerHTML = selectedPhotos.map((item, idx) => `
        <div class="rm-preview-item">
            <img src="${item.previewUrl}" alt="Selected room photo ${idx + 1}">
            <button type="button" class="rm-preview-remove" data-remove-idx="${idx}" aria-label="Remove photo">✕</button>
        </div>
    `).join("");
}

photoPreviewGrid.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-remove-idx]");
    if (!btn || isSubmitting) return;
    const idx = Number(btn.dataset.removeIdx);
    if (Number.isInteger(idx) && selectedPhotos[idx]) {
        URL.revokeObjectURL(selectedPhotos[idx].previewUrl);
        selectedPhotos.splice(idx, 1);
        renderPhotoPreviews();
    }
});

photoDropZone.addEventListener("click", () => {
    if (!isSubmitting) photoInput.click();
});
photoDropZone.addEventListener("keydown", (e) => {
    if (!isSubmitting && (e.key === "Enter" || e.key === " ")) {
        e.preventDefault();
        photoInput.click();
    }
});
photoInput.addEventListener("change", (e) => addSelectedPhotos(e.target.files));

["dragenter", "dragover"].forEach((ev) => {
    photoDropZone.addEventListener(ev, (e) => {
        e.preventDefault();
        if (!isSubmitting) photoDropZone.classList.add("drag-over");
    });
});
["dragleave", "drop"].forEach((ev) => {
    photoDropZone.addEventListener(ev, (e) => {
        e.preventDefault();
        photoDropZone.classList.remove("drag-over");
    });
});
photoDropZone.addEventListener("drop", (e) => {
    if (!isSubmitting && e.dataTransfer) addSelectedPhotos(e.dataTransfer.files);
});

// --- Modal & Lightbox Controls ---
function openModal() {
    clearFormError();
    roomModal.classList.add("open");
}

function closeModal(force = false) {
    if (isSubmitting && !force) return;
    roomModal.classList.remove("open");
    clearFormError();
}

function openLightbox(url) {
    if (!isValidHttpsUrl(url)) return;
    lightboxImg.src = url;
    lightbox.classList.add("open");
}

function closeLightbox() {
    lightbox.classList.remove("open");
    lightboxImg.src = "";
}

openModalBtn.addEventListener("click", openModal);
heroPostBtn.addEventListener("click", openModal);
closeModalBtn.addEventListener("click", () => closeModal());
roomModal.addEventListener("click", (e) => {
    if (e.target === roomModal) closeModal();
});
lightboxClose.addEventListener("click", closeLightbox);
lightbox.addEventListener("click", (e) => {
    if (e.target === lightbox) closeLightbox();
});
document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
        if (lightbox.classList.contains("open")) closeLightbox();
        else if (roomModal.classList.contains("open")) closeModal();
    }
});

// --- Upload Progress State ---
function setSubmittingState(active) {
    isSubmitting = active;
    submitBtn.disabled = active;
    closeModalBtn.disabled = active;
    if (!active) {
        submitBtn.textContent = "Publish Listing";
        progressWrap.classList.remove("visible");
        progressBar.style.width = "0%";
        progressPct.textContent = "0%";
    }
}

function updateProgress(status, pct) {
    progressWrap.classList.add("visible");
    const clamped = Math.max(0, Math.min(100, Math.round(pct)));
    progressStatus.textContent = status;
    progressPct.textContent = `${clamped}%`;
    progressBar.style.width = `${clamped}%`;
}

// --- Auth Guard & Realtime Subscription ---
onAuthStateChanged(auth, (user) => {
    if (!user) {
        window.location.href = "index.html";
        return;
    }
    currentUser = user;
    subscribeToRooms();
});

window.addEventListener("beforeunload", () => {
    if (unsubscribeRooms) unsubscribeRooms();
});

function subscribeToRooms() {
    if (unsubscribeRooms) unsubscribeRooms();
    const q = query(collection(db, "campus_rooms"), orderBy("createdAt", "desc"));

    unsubscribeRooms = onSnapshot(q, async (snapshot) => {
        const docs = snapshot.docs;
        const authorIds = [...new Set(docs.map((d) => d.data().authorId).filter(Boolean))];
        await Promise.all(authorIds.map((uid) => getFreshUserData(uid)));

        allRooms = docs.map((docSnap) => {
            const data = docSnap.data();
            const author = userCache.get(data.authorId) || { fullName: "Campus Student", branch: "" };
            return {
                id: docSnap.id,
                ...data,
                authorName: author.fullName || "Campus Student",
                authorBranch: author.branch || ""
            };
        });

        renderRooms();
    }, (error) => {
        console.error("Error loading rooms:", error);
        countEl.textContent = "Error loading listings";
        gridEl.innerHTML = `<div class="rm-empty">Could not load listings. Please check Firestore rules for <b>campus_rooms</b>.</div>`;
    });
}

// --- Filter, Sort & Render ---
function renderRooms() {
    const queryText = searchInput.value.trim().toLowerCase();
    const city = filterCity.value;
    const type = filterType.value;
    const gender = filterGender.value;
    const maxRentVal = filterMaxRent.value;
    const sortMode = sortRooms.value;

    const filtered = allRooms.filter((item) => {
        const matchCity = city === "ALL" || item.city === city;
        const matchType = type === "ALL" || item.type === type;
        const matchGender = gender === "ALL" || item.gender === gender || item.gender === "Both / Co-ed";
        const matchRent = maxRentVal === "ALL" || Number(item.rent || 0) <= Number(maxRentVal);

        const haystack = `${item.title || ""} ${item.area || ""} ${item.city || ""} ${item.nearestCollege || ""} ${item.description || ""} ${(item.amenities || []).join(" ")}`.toLowerCase();
        const matchSearch = !queryText || haystack.includes(queryText);

        return matchCity && matchType && matchGender && matchRent && matchSearch;
    });

    filtered.sort((a, b) => {
        // Available listings stay above Occupied ones
        const aAvail = a.isAvailable !== false ? 1 : 0;
        const bAvail = b.isAvailable !== false ? 1 : 0;
        if (aAvail !== bAvail) return bAvail - aAvail;

        if (sortMode === "rent_low") {
            return Number(a.rent || 0) - Number(b.rent || 0);
        }
        if (sortMode === "rent_high") {
            return Number(b.rent || 0) - Number(a.rent || 0);
        }

        // Featured float to top in default sort
        const aFeat = a.isFeatured ? 1 : 0;
        const bFeat = b.isFeatured ? 1 : 0;
        if (aFeat !== bFeat) return bFeat - aFeat;
        return 0; // Keep Firestore createdAt desc order
    });

    countEl.textContent = `Showing ${filtered.length} of ${allRooms.length} listings`;

    if (filtered.length === 0) {
        gridEl.innerHTML = `
            <div class="rm-empty">
                <p style="font-size: 16px; margin: 0 0 8px;">No rooms, PGs, or mess listings match your filters yet.</p>
                <p style="font-size: 13px; margin: 0;">Know a good room or mess near your college? Click "+ Post Listing" to help juniors!</p>
            </div>
        `;
        return;
    }

    const isAdmin = Boolean(currentUser && ADMIN_EMAILS.includes(currentUser.email));

    gridEl.innerHTML = filtered.map((item) => {
        const photos = Array.isArray(item.photos) ? item.photos.filter(isValidHttpsUrl) : [];
        const amenities = Array.isArray(item.amenities) ? item.amenities : [];
        const isOwner = Boolean(currentUser && item.authorId === currentUser.uid);
        const canDelete = isOwner || isAdmin;
        const isAvailable = item.isAvailable !== false;
        const cleanPhone = sanitizeIndianMobile(item.contactPhone);

        const waMsg = encodeURIComponent(
            `Hi, I saw your "${item.title}" (${item.area}, ${item.city}) listing on CampusSocial.in. Is it still available?`
        );
        const waHref = cleanPhone ? `https://wa.me/91${cleanPhone}?text=${waMsg}` : "#";
        const telHref = cleanPhone ? `tel:+91${cleanPhone}` : "#";

        const mainPhotoHtml = photos.length > 0
            ? `<img class="rm-media-main" src="${escapeHTML(getOptimizedCloudinaryUrl(photos[0], 720))}" data-full="${escapeHTML(photos[0])}" data-action="zoom" alt="${escapeHTML(item.title)}" loading="lazy">`
            : `<div class="rm-media-placeholder"><span style="font-size: 32px; margin-bottom: 4px;">🏠</span><span>No photos uploaded</span></div>`;

        const thumbsHtml = photos.length > 1
            ? `<div class="rm-thumbs">${photos.map((url, i) => `
                <img class="rm-thumb ${i === 0 ? "active" : ""}" src="${escapeHTML(getOptimizedCloudinaryUrl(url, 180))}" data-card-src="${escapeHTML(getOptimizedCloudinaryUrl(url, 720))}" data-full="${escapeHTML(url)}" data-action="switch-photo" alt="Photo ${i + 1}" loading="lazy">
              `).join("")}</div>`
            : "";

        return `
            <article class="rm-card ${item.isFeatured ? "is-featured" : ""} ${!isAvailable ? "is-occupied" : ""}">
                <div class="rm-media">
                    ${mainPhotoHtml}
                    <div class="rm-media-badges">
                        ${item.isFeatured ? `<span class="rm-badge badge-featured">⭐ Featured</span>` : ""}
                        ${item.isVerified ? `<span class="rm-badge badge-verified">✅ Verified</span>` : ""}
                    </div>
                    <span class="rm-status-pill ${isAvailable ? "status-available" : "status-occupied"}">
                        ${isAvailable ? "Available" : "Occupied / Full"}
                    </span>
                </div>

                ${thumbsHtml}

                <div class="rm-body">
                    <div class="rm-badges">
                        <span class="rm-badge badge-type">${escapeHTML(item.type)}</span>
                        <span class="rm-badge badge-gender">${escapeHTML(item.gender)}</span>
                        <span class="rm-badge badge-meta">${escapeHTML(item.city)}</span>
                    </div>

                    <div class="rm-price-row">
                        <div class="rm-rent">${escapeHTML(formatINR(item.rent))} <span>/ month</span></div>
                        <div class="rm-deposit">${Number(item.deposit) > 0 ? `Deposit: ${escapeHTML(formatINR(item.deposit))}` : "Zero Deposit"}</div>
                    </div>

                    <h3 class="rm-title">${escapeHTML(item.title)}</h3>

                    <p class="rm-location">
                        📍 <strong>${escapeHTML(item.area)}</strong>, ${escapeHTML(item.city)}<br>
                        🎓 Near ${escapeHTML(item.nearestCollege)}${item.distance ? ` (${escapeHTML(item.distance)})` : ""}
                    </p>

                    ${amenities.length > 0 ? `
                        <div class="rm-amenities">
                            ${amenities.map((am) => `<span class="rm-amenity">${escapeHTML(am)}</span>`).join("")}
                        </div>
                    ` : ""}

                    ${item.description ? `<p class="rm-desc">${escapeHTML(item.description)}</p>` : ""}

                    <div class="rm-footer">
                        <div class="rm-poster">
                            <span>Posted by <strong>${escapeHTML(item.authorName)}</strong></span>
                            <span>${escapeHTML(formatPostedDate(item.createdAt))}</span>
                        </div>

                        ${cleanPhone ? `
                            <div class="rm-contact-row">
                                <a href="${escapeHTML(waHref)}" target="_blank" rel="noopener noreferrer" class="rm-contact-btn rm-wa-btn">💬 WhatsApp</a>
                                <a href="${escapeHTML(telHref)}" class="rm-contact-btn rm-call-btn">📞 Call Owner</a>
                            </div>
                        ` : ""}

                        <div class="rm-utility-row">
                            <div style="display: flex; gap: 6px; flex-wrap: wrap;">
                                <button type="button" class="rm-icon-btn" style="color: #2563eb;" data-action="share" data-id="${escapeHTML(item.id)}">🔗 Share</button>
                                <button type="button" class="rm-icon-btn" style="color: #e11d48;" data-action="report" data-id="${escapeHTML(item.id)}">⚠️ Report</button>
                                ${isOwner || isAdmin ? `
                                    <button type="button" class="rm-icon-btn" style="color: #0f766e;" data-action="toggle-avail" data-id="${escapeHTML(item.id)}" data-avail="${isAvailable}">
                                        ${isAvailable ? "🔒 Mark Full" : "✅ Mark Available"}
                                    </button>
                                ` : ""}
                            </div>
                            ${canDelete ? `
                                <button type="button" class="rm-icon-btn" style="color: #dc2626;" data-action="delete" data-id="${escapeHTML(item.id)}">🗑️ Delete</button>
                            ` : ""}
                        </div>

                        ${isAdmin ? `
                            <div class="rm-admin-bar">
                                <button type="button" class="rm-admin-chip ${item.isVerified ? "active" : ""}" data-action="toggle-verified" data-id="${escapeHTML(item.id)}" data-val="${Boolean(item.isVerified)}">
                                    ${item.isVerified ? "✅ Verified ON" : "Verify Listing"}
                                </button>
                                <button type="button" class="rm-admin-chip ${item.isFeatured ? "active" : ""}" data-action="toggle-featured" data-id="${escapeHTML(item.id)}" data-val="${Boolean(item.isFeatured)}">
                                    ${item.isFeatured ? "⭐ Featured ON" : "Make Featured"}
                                </button>
                            </div>
                        ` : ""}
                    </div>
                </div>
            </article>
        `;
    }).join("");
}

// --- Card Event Delegation ---
gridEl.addEventListener("click", async (e) => {
    const thumb = e.target.closest("img[data-action='switch-photo']");
    if (thumb) {
        const card = thumb.closest(".rm-card");
        const mainImg = card && card.querySelector(".rm-media-main");
        if (mainImg) {
            mainImg.src = thumb.dataset.cardSrc;
            mainImg.dataset.full = thumb.dataset.full;
            card.querySelectorAll(".rm-thumb").forEach((t) => t.classList.remove("active"));
            thumb.classList.add("active");
        }
        return;
    }

    const zoomImg = e.target.closest("img[data-action='zoom']");
    if (zoomImg) {
        openLightbox(zoomImg.dataset.full);
        return;
    }

    const btn = e.target.closest("button[data-action]");
    if (!btn || !currentUser) return;

    const action = btn.dataset.action;
    const roomId = btn.dataset.id;
    if (!roomId) return;

    if (action === "share") {
        const item = allRooms.find((r) => r.id === roomId);
        if (item) await handleShareRoom(item);
    } else if (action === "report") {
        await handleReportRoom(roomId);
    } else if (action === "delete") {
        await handleDeleteRoom(roomId);
    } else if (action === "toggle-avail") {
        const currentAvail = btn.dataset.avail === "true";
        await updateRoomField(roomId, { isAvailable: !currentAvail }, !currentAvail ? "Marked as Available" : "Marked as Full / Occupied");
    } else if (action === "toggle-verified") {
        const currentVal = btn.dataset.val === "true";
        await updateRoomField(roomId, { isVerified: !currentVal }, !currentVal ? "Listing Verified!" : "Verification removed");
    } else if (action === "toggle-featured") {
        const currentVal = btn.dataset.val === "true";
        await updateRoomField(roomId, { isFeatured: !currentVal }, !currentVal ? "Marked as Featured!" : "Removed from Featured");
    }
});

// --- Filter Listeners ---
searchInput.addEventListener("input", renderRooms);
[filterCity, filterType, filterGender, filterMaxRent, sortRooms].forEach((el) => {
    el.addEventListener("change", renderRooms);
});

resetFiltersBtn.addEventListener("click", () => {
    searchInput.value = "";
    filterCity.value = "ALL";
    filterType.value = "ALL";
    filterGender.value = "ALL";
    filterMaxRent.value = "ALL";
    sortRooms.value = "featured_newest";
    renderRooms();
});

// --- Form Submission ---
roomForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!currentUser || isSubmitting) return;

    clearFormError();
    if (!canUserPostListing()) return;

    const title = document.getElementById("room-title").value.trim();
    const type = document.getElementById("room-type").value;
    const gender = document.getElementById("room-gender").value;
    const city = document.getElementById("room-city").value;
    const area = document.getElementById("room-area").value.trim();
    const nearestCollege = document.getElementById("room-college").value.trim();
    const distance = document.getElementById("room-distance").value.trim();
    const rentRaw = document.getElementById("room-rent").value.trim();
    const depositRaw = document.getElementById("room-deposit").value.trim();
    const phoneRaw = document.getElementById("room-phone").value.trim();
    const description = document.getElementById("room-desc").value.trim();

    if (title.length < 4) return showFormError("Please enter a clear listing title (at least 4 characters).");
    if (area.length < 2) return showFormError("Please enter the area / locality.");
    if (nearestCollege.length < 2) return showFormError("Please enter the nearest college or landmark.");

    const rent = Number(rentRaw);
    if (!rentRaw || !Number.isFinite(rent) || rent < 0 || rent > 100000) {
        return showFormError("Please enter a valid monthly rent (₹0 to ₹1,00,000).");
    }

    const deposit = depositRaw ? Number(depositRaw) : 0;
    if (!Number.isFinite(deposit) || deposit < 0 || deposit > 200000) {
        return showFormError("Please enter a valid deposit amount.");
    }

    const cleanPhone = sanitizeIndianMobile(phoneRaw);
    if (!cleanPhone) {
        return showFormError("Please enter a valid 10-digit Indian mobile number (starting with 6-9).");
    }

    const amenities = Array.from(document.querySelectorAll('input[name="amenity"]:checked')).map((cb) => cb.value);

    setSubmittingState(true);

    try {
        const uploadedUrls = [];
        const totalPhotos = selectedPhotos.length;

        if (totalPhotos > 0) {
            submitBtn.textContent = "Uploading photos...";
            for (let i = 0; i < totalPhotos; i++) {
                const basePct = (i / totalPhotos) * 90;
                const slicePct = 90 / totalPhotos;

                updateProgress(`Compressing photo ${i + 1} of ${totalPhotos}...`, basePct);
                const compressedFile = await compressImageFile(selectedPhotos[i].file);

                const url = await uploadImageToCloudinary(compressedFile, (fraction) => {
                    updateProgress(
                        `Uploading photo ${i + 1} of ${totalPhotos}...`,
                        basePct + fraction * slicePct
                    );
                });
                uploadedUrls.push(url);
            }
        }

        submitBtn.textContent = "Publishing...";
        updateProgress("Saving listing...", 95);

        await addDoc(collection(db, "campus_rooms"), {
            title,
            type,
            gender,
            city,
            area,
            nearestCollege,
            distance,
            rent,
            deposit,
            contactPhone: cleanPhone,
            amenities,
            photos: uploadedUrls,
            description,
            authorId: currentUser.uid,
            isAvailable: true,
            isVerified: false,
            isFeatured: false,
            createdAt: serverTimestamp()
        });

        localStorage.setItem("last_room_post", String(Date.now()));
        roomForm.reset();
        clearSelectedPhotos();
        setSubmittingState(false);
        closeModal(true);
        showToast("Listing published live!", "success");
    } catch (error) {
        console.error("Error publishing room:", error);
        showFormError(error.message || "Failed to publish listing. Please try again.");
        setSubmittingState(false);
    }
});

// --- Action Handlers ---
async function updateRoomField(roomId, payload, successMsg) {
    try {
        await updateDoc(doc(db, "campus_rooms", roomId), payload);
        showToast(successMsg, "success");
    } catch (error) {
        console.error("Update room error:", error);
        showToast("Update failed. Check permissions.", "error");
    }
}

async function handleDeleteRoom(roomId) {
    if (!confirm("Delete this room/mess listing permanently?")) return;
    try {
        await deleteDoc(doc(db, "campus_rooms", roomId));
        showToast("Listing deleted.", "info");
    } catch (error) {
        console.error("Delete room error:", error);
        showToast("Could not delete listing.", "error");
    }
}

async function handleReportRoom(roomId) {
    if (!confirm("Report this listing as fake, broker spam, or wrong contact?")) return;
    try {
        await addDoc(collection(db, "reported_content"), {
            reportedPostId: roomId,
            reportedFromCollection: "campus_rooms",
            reportedBy: currentUser.uid,
            timestamp: new Date()
        });
        showToast("Reported to admins. Thank you!", "success");
    } catch (error) {
        console.error("Report room error:", error);
        showToast("Could not submit report.", "error");
    }
}

async function handleShareRoom(item) {
    const shareText = `🏠 ${item.title}\n📍 ${item.area}, ${item.city} (Near ${item.nearestCollege})\n💰 ${formatINR(item.rent)}/month • ${item.gender}\nFind broker-free student rooms on https://campussocial.in/rooms.html`;

    if (navigator.share) {
        try {
            await navigator.share({ title: item.title, text: shareText });
            return;
        } catch (err) {
            if (err && err.name === "AbortError") return;
        }
    }

    try {
        await navigator.clipboard.writeText(shareText);
        showToast("Listing details copied! Paste on WhatsApp.", "success");
    } catch {
        prompt("Copy this message to share:", shareText);
    }
}