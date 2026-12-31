import { initializeApp } from "https://www.gstatic.com/firebasejs/10.8.1/firebase-app.js";
import {
    getFirestore,
    collection,
    addDoc,
    getDocs,
    query,
    where,
    orderBy,
    limit,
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

// --- Cloudinary Unsigned Upload Configuration ---
const CLOUDINARY_CLOUD_NAME = "c7hts2qe";
const CLOUDINARY_UPLOAD_PRESET = "campussocial_notes";
const CLOUDINARY_UPLOAD_URL = `https://api.cloudinary.com/v1_1/${CLOUDINARY_CLOUD_NAME}/auto/upload`;
const MAX_PDF_BYTES = 10 * 1024 * 1024; // 10 MB limit
const MAX_BRANDING_BYTES = 9.5 * 1024 * 1024; // 9.5 MB cap before stamping
const UPLOAD_TIMEOUT_MS = 120000; // 2 minutes for slow networks
const UPLOAD_COOLDOWN_MS = 30000; // 30 sec anti-spam cooldown
const PDF_LIB_CDN = "https://cdn.jsdelivr.net/npm/pdf-lib@1.17.1/dist/pdf-lib.min.js";

// --- Quota-Safe Fetch & Cache Limits ---
const DEFAULT_FEED_LIMIT = 36;      // Initial "All" view reads only 36 docs
const FILTERED_FETCH_LIMIT = 150;   // Branch/Sem view reads max 150 docs
const CACHE_TTL_MS = 30 * 60 * 1000; // 30-minute client cache
const CACHE_PREFIX = "cs_notes_v2_";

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
let loadedResources = [];
let activeFetchToken = 0;
let isCurrentViewCapped = false;
let uploadMode = "direct"; // "direct" | "link"
let selectedPdfFile = null;
let isUploading = false;
let toastTimer = null;
let pdfLibLoadPromise = null;

// In-memory caches to eliminate duplicate reads
const queryMemoryCache = new Map();
const userCache = new Map();
const userInFlight = new Map();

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

const tabDirectBtn = document.getElementById("tab-direct-btn");
const tabLinkBtn = document.getElementById("tab-link-btn");
const panelDirect = document.getElementById("panel-direct");
const panelLink = document.getElementById("panel-link");

const dropZone = document.getElementById("drop-zone");
const pdfFileInput = document.getElementById("res-pdf-file");
const filePreview = document.getElementById("file-preview");
const filePreviewName = document.getElementById("file-preview-name");
const filePreviewSize = document.getElementById("file-preview-size");
const removeFileBtn = document.getElementById("remove-file-btn");
const resLinkInput = document.getElementById("res-link");

const formErrorEl = document.getElementById("form-error");
const progressWrap = document.getElementById("upload-progress-wrap");
const progressStatus = document.getElementById("upload-progress-status");
const progressPct = document.getElementById("upload-progress-pct");
const progressBar = document.getElementById("upload-progress-bar");
const toastEl = document.getElementById("ah-toast");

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

function isPdfFile(file) {
    if (!file) return false;
    const hasPdfMime = file.type === "application/pdf";
    const hasPdfExt = file.name && file.name.toLowerCase().endsWith(".pdf");
    return hasPdfMime || hasPdfExt;
}

function formatFileSize(bytes) {
    if (!Number.isFinite(bytes) || bytes <= 0) return "";
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function extractCreatedMs(timestamp) {
    if (!timestamp) return 0;
    if (typeof timestamp === "number") return timestamp;
    if (typeof timestamp.toMillis === "function") return timestamp.toMillis();
    if (typeof timestamp.toDate === "function") return timestamp.toDate().getTime();
    if (typeof timestamp.seconds === "number") return timestamp.seconds * 1000;
    return 0;
}

function formatRelativeDate(createdMs) {
    if (!createdMs || !Number.isFinite(createdMs)) return "Just now";
    const date = new Date(createdMs);
    return date.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
}

function showToast(message, type = "info") {
    if (toastTimer) clearTimeout(toastTimer);
    toastEl.textContent = message;
    toastEl.className = "ah-toast visible";
    if (type === "error") toastEl.classList.add("toast-error");
    if (type === "success") toastEl.classList.add("toast-success");
    toastTimer = setTimeout(() => {
        toastEl.classList.remove("visible");
    }, 3200);
}

function showFormError(message) {
    formErrorEl.textContent = message;
    formErrorEl.classList.add("visible");
}

function clearFormError() {
    formErrorEl.textContent = "";
    formErrorEl.classList.remove("visible");
}

function canUserUpload() {
    const lastUpload = Number(localStorage.getItem("last_resource_upload") || 0);
    const elapsed = Date.now() - lastUpload;
    if (elapsed < UPLOAD_COOLDOWN_MS) {
        const waitSec = Math.ceil((UPLOAD_COOLDOWN_MS - elapsed) / 1000);
        showFormError(`Please wait ${waitSec} seconds before uploading another resource.`);
        return false;
    }
    return true;
}

// --- Client Cache Helpers (Memory + localStorage) ---
function getCurrentFilterKey() {
    return `${filterUniversity.value}|${filterBranch.value}|${filterSemester.value}|${filterCategory.value}`;
}

function readCachedQuery(key) {
    const mem = queryMemoryCache.get(key);
    if (mem && Date.now() - mem.ts < CACHE_TTL_MS) {
        return mem.items;
    }

    try {
        const raw = localStorage.getItem(CACHE_PREFIX + key);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        if (parsed && Array.isArray(parsed.items) && Date.now() - parsed.ts < CACHE_TTL_MS) {
            queryMemoryCache.set(key, parsed);
            return parsed.items;
        }
        localStorage.removeItem(CACHE_PREFIX + key);
    } catch {
        // Ignore storage read errors
    }
    return null;
}

function writeCachedQuery(key, items) {
    const payload = { ts: Date.now(), items };
    queryMemoryCache.set(key, payload);
    try {
        localStorage.setItem(CACHE_PREFIX + key, JSON.stringify(payload));
    } catch {
        // Clear stale cache entries if localStorage quota is tight
        clearAllNotesCache(false);
    }
}

function clearAllNotesCache(includeMemory = true) {
    if (includeMemory) queryMemoryCache.clear();
    try {
        for (let i = localStorage.length - 1; i >= 0; i--) {
            const k = localStorage.key(i);
            if (k && k.startsWith(CACHE_PREFIX)) localStorage.removeItem(k);
        }
    } catch {
        // Ignore storage clear errors
    }
}

async function getFreshUserData(uid) {
    if (!uid) return { fullName: "Campus Student", branch: "", year: "" };
    if (userCache.has(uid)) return userCache.get(uid);
    if (userInFlight.has(uid)) return userInFlight.get(uid);

    const request = (async () => {
        try {
            const snap = await getDoc(doc(db, "users", uid));
            const data = snap.exists()
                ? snap.data()
                : { fullName: "Campus Student", branch: "Student", year: "" };
            userCache.set(uid, data);
            return data;
        } catch (err) {
            console.error("User fetch error:", err);
            return { fullName: "Campus Student", branch: "Student", year: "" };
        } finally {
            userInFlight.delete(uid);
        }
    })();

    userInFlight.set(uid, request);
    return request;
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

// --- Upload Mode Tabs ---
function setUploadMode(mode) {
    if (isUploading) return;
    uploadMode = mode;
    clearFormError();

    const isDirect = mode === "direct";
    tabDirectBtn.classList.toggle("active", isDirect);
    tabDirectBtn.setAttribute("aria-selected", String(isDirect));
    panelDirect.classList.toggle("active", isDirect);

    tabLinkBtn.classList.toggle("active", !isDirect);
    tabLinkBtn.setAttribute("aria-selected", String(!isDirect));
    panelLink.classList.toggle("active", !isDirect);
}

tabDirectBtn.addEventListener("click", () => setUploadMode("direct"));
tabLinkBtn.addEventListener("click", () => setUploadMode("link"));

// --- File Selection & Drag-and-Drop ---
function handleFileSelection(file) {
    clearFormError();
    if (!file) return;

    if (!isPdfFile(file)) {
        clearSelectedFile();
        showFormError("Sirf PDF files (.pdf) hi upload ho sakti hain.");
        return;
    }

    if (file.size === 0) {
        clearSelectedFile();
        showFormError("Ye PDF file empty lag rahi hai. Koi valid file select karein.");
        return;
    }

    if (file.size > MAX_PDF_BYTES) {
        clearSelectedFile();
        showFormError(`File size ${formatFileSize(file.size)} hai (max limit 10 MB). Iske liye upar "Google Drive Link" tab use karein.`);
        return;
    }

    selectedPdfFile = file;
    filePreviewName.textContent = file.name;
    filePreviewSize.textContent = `${formatFileSize(file.size)} • Ready to upload`;
    filePreview.classList.add("visible");
}

function clearSelectedFile() {
    selectedPdfFile = null;
    pdfFileInput.value = "";
    filePreview.classList.remove("visible");
    filePreviewName.textContent = "";
    filePreviewSize.textContent = "";
}

dropZone.addEventListener("click", () => {
    if (!isUploading) pdfFileInput.click();
});

dropZone.addEventListener("keydown", (e) => {
    if (!isUploading && (e.key === "Enter" || e.key === " ")) {
        e.preventDefault();
        pdfFileInput.click();
    }
});

pdfFileInput.addEventListener("change", (e) => {
    const file = e.target.files && e.target.files[0];
    handleFileSelection(file);
});

removeFileBtn.addEventListener("click", () => {
    if (!isUploading) {
        clearSelectedFile();
        clearFormError();
    }
});

["dragenter", "dragover"].forEach((eventName) => {
    dropZone.addEventListener(eventName, (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (!isUploading) dropZone.classList.add("drag-over");
    });
});

["dragleave", "drop"].forEach((eventName) => {
    dropZone.addEventListener(eventName, (e) => {
        e.preventDefault();
        e.stopPropagation();
        dropZone.classList.remove("drag-over");
    });
});

dropZone.addEventListener("drop", (e) => {
    if (isUploading) return;
    const files = e.dataTransfer && e.dataTransfer.files;
    if (files && files.length > 0) {
        handleFileSelection(files[0]);
    }
});

// --- Progress & Upload State Helpers ---
function setUploadingState(active) {
    isUploading = active;
    submitBtn.disabled = active;
    closeModalBtn.disabled = active;
    tabDirectBtn.disabled = active;
    tabLinkBtn.disabled = active;
    removeFileBtn.disabled = active;

    if (!active) {
        submitBtn.textContent = "Publish to Academic Hub";
        progressWrap.classList.remove("visible");
        progressBar.style.width = "0%";
        progressPct.textContent = "0%";
        progressStatus.textContent = "Uploading PDF...";
    }
}

function updateProgressUI(statusText, percent) {
    progressWrap.classList.add("visible");
    const clamped = Math.max(0, Math.min(100, Math.round(percent)));
    progressStatus.textContent = statusText;
    progressPct.textContent = `${clamped}%`;
    progressBar.style.width = `${clamped}%`;
}

// --- Lazy-Load pdf-lib & Auto-Stamp "CampusSocial.in" Footer ---
function loadPdfLib() {
    if (window.PDFLib) return Promise.resolve(window.PDFLib);
    if (pdfLibLoadPromise) return pdfLibLoadPromise;

    pdfLibLoadPromise = new Promise((resolve, reject) => {
        const script = document.createElement("script");
        script.src = PDF_LIB_CDN;
        script.async = true;
        script.onload = () => {
            if (window.PDFLib) resolve(window.PDFLib);
            else reject(new Error("PDFLib failed to initialize."));
        };
        script.onerror = () => {
            pdfLibLoadPromise = null;
            reject(new Error("Could not load PDF branding library."));
        };
        document.head.appendChild(script);
    });

    return pdfLibLoadPromise;
}

async function brandPdfWithCampusSocial(file, onStatus) {
    if (!isPdfFile(file) || file.size > MAX_BRANDING_BYTES) {
        return file;
    }

    try {
        if (typeof onStatus === "function") onStatus("Adding CampusSocial.in footer...");

        const { PDFDocument, StandardFonts, rgb } = await loadPdfLib();
        const arrayBuffer = await file.arrayBuffer();
        const pdfDoc = await PDFDocument.load(arrayBuffer, { ignoreEncryption: true });

        if (pdfDoc.isEncrypted) {
            return file;
        }

        const fontRegular = await pdfDoc.embedFont(StandardFonts.Helvetica);
        const fontBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);

        const prefix = "Shared via ";
        const brand = "CampusSocial.in";
        const suffix = "  •  Free Notes, PYQs & Bunk Calc";

        const pages = pdfDoc.getPages();

        for (const page of pages) {
            const rot = page.getRotation ? page.getRotation() : { angle: 0 };
            const angle = (((rot.angle || 0) % 360) + 360) % 360;
            if (angle !== 0) continue;

            const box = page.getCropBox() || page.getMediaBox();
            const fontSize = Math.max(7.5, Math.min(9.5, box.width * 0.0155));

            const wPrefix = fontRegular.widthOfTextAtSize(prefix, fontSize);
            const wBrand = fontBold.widthOfTextAtSize(brand, fontSize);
            const wSuffix = fontRegular.widthOfTextAtSize(suffix, fontSize);
            const totalTextWidth = wPrefix + wBrand + wSuffix;

            const useShort = totalTextWidth > box.width - 28;
            const finalWidth = useShort ? wBrand : totalTextWidth;

            const padX = 8;
            const padY = 3.5;
            const pillHeight = fontSize + padY * 2;
            const pillWidth = finalWidth + padX * 2;

            const pillX = box.x + (box.width - pillWidth) / 2;
            const pillY = box.y + 6;
            const textX = pillX + padX;
            const textY = pillY + padY + 1;

            page.drawRectangle({
                x: pillX,
                y: pillY,
                width: pillWidth,
                height: pillHeight,
                color: rgb(1, 1, 1),
                opacity: 0.92,
                borderColor: rgb(0.85, 0.9, 0.98),
                borderWidth: 0.6
            });

            if (useShort) {
                page.drawText(brand, {
                    x: textX,
                    y: textY,
                    size: fontSize,
                    font: fontBold,
                    color: rgb(0.145, 0.388, 0.922)
                });
            } else {
                page.drawText(prefix, {
                    x: textX,
                    y: textY,
                    size: fontSize,
                    font: fontRegular,
                    color: rgb(0.39, 0.45, 0.55)
                });
                page.drawText(brand, {
                    x: textX + wPrefix,
                    y: textY,
                    size: fontSize,
                    font: fontBold,
                    color: rgb(0.145, 0.388, 0.922)
                });
                page.drawText(suffix, {
                    x: textX + wPrefix + wBrand,
                    y: textY,
                    size: fontSize,
                    font: fontRegular,
                    color: rgb(0.39, 0.45, 0.55)
                });
            }
        }

        pdfDoc.setCreator("CampusSocial.in");
        pdfDoc.setProducer("CampusSocial.in Academic Hub");

        const brandedBytes = await pdfDoc.save({ useObjectStreams: true });
        if (brandedBytes.byteLength > MAX_PDF_BYTES) {
            return file;
        }

        const baseName = (file.name || "notes.pdf").replace(/\.pdf$/i, "");
        const finalName = /_campussocial$/i.test(baseName)
            ? `${baseName}.pdf`
            : `${baseName}_CampusSocial.pdf`;

        return new File([brandedBytes], finalName, { type: "application/pdf" });
    } catch (err) {
        console.warn("[PDF Branding] Skipped, uploading original PDF:", err);
        return file;
    }
}

// --- Cloudinary Direct Upload (XHR for Live Progress) ---
function uploadPdfToCloudinary(file, onProgress) {
    return new Promise((resolve, reject) => {
        const formData = new FormData();
        formData.append("file", file);
        formData.append("upload_preset", CLOUDINARY_UPLOAD_PRESET);

        const xhr = new XMLHttpRequest();
        xhr.open("POST", CLOUDINARY_UPLOAD_URL);
        xhr.timeout = UPLOAD_TIMEOUT_MS;

        xhr.upload.addEventListener("progress", (e) => {
            if (e.lengthComputable && typeof onProgress === "function") {
                onProgress(e.loaded, e.total);
            }
        });

        xhr.addEventListener("load", () => {
            let data = null;
            try {
                data = JSON.parse(xhr.responseText);
            } catch {
                reject(new Error(`Unexpected server response (HTTP ${xhr.status}).`));
                return;
            }

            if (xhr.status >= 200 && xhr.status < 300 && data && data.secure_url) {
                resolve({
                    url: data.secure_url,
                    publicId: data.public_id || "",
                    bytes: data.bytes || file.size,
                    format: data.format || "pdf",
                    resourceType: data.resource_type || "auto"
                });
            } else {
                const msg = (data && data.error && data.error.message)
                    ? data.error.message
                    : `Cloudinary upload failed (HTTP ${xhr.status}).`;
                reject(new Error(msg));
            }
        });

        xhr.addEventListener("error", () => {
            reject(new Error("Network error during upload. Apna internet connection check karke retry karein."));
        });

        xhr.addEventListener("timeout", () => {
            reject(new Error("Upload timed out. Slow network hai — chhoti PDF try karein ya Google Drive Link tab use karein."));
        });

        xhr.send(formData);
    });
}

// --- Modal Controls ---
function openModal() {
    clearFormError();
    uploadModal.classList.add("open");
}

function closeModal(force = false) {
    if (isUploading && !force) return;
    uploadModal.classList.remove("open");
    clearFormError();
}

openModalBtn.addEventListener("click", openModal);
heroUploadBtn.addEventListener("click", openModal);
closeModalBtn.addEventListener("click", () => closeModal());
uploadModal.addEventListener("click", (e) => {
    if (e.target === uploadModal) closeModal();
});
document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && uploadModal.classList.contains("open")) {
        closeModal();
    }
});

// --- Auth Guard & Init ---
onAuthStateChanged(auth, (user) => {
    if (!user) {
        window.location.href = "index.html";
        return;
    }
    currentUser = user;
    fetchResourcesForActiveFilters();
});

// --- Quota-Safe Targeted Firestore Fetch (No Full-Collection Reads!) ---
async function fetchResourcesForActiveFilters(forceRefresh = false) {
    const fetchToken = ++activeFetchToken;
    const uni = filterUniversity.value;
    const branch = filterBranch.value;
    const sem = filterSemester.value;
    const cat = filterCategory.value;

    const hasAnyFilter = uni !== "ALL" || branch !== "ALL" || sem !== "ALL" || cat !== "ALL";
    isCurrentViewCapped = !hasAnyFilter;
    const cacheKey = getCurrentFilterKey();

    if (!forceRefresh) {
        const cached = readCachedQuery(cacheKey);
        if (cached) {
            loadedResources = cached;
            renderFilteredResources();
            return;
        }
    }

    countEl.textContent = "Loading resources...";
    gridEl.innerHTML = `<div class="ah-empty">Loading study materials...</div>`;

    try {
        let q;
        if (!hasAnyFilter) {
            // Initial view: fetch only latest 36 items (saves 98%+ reads)
            q = query(
                collection(db, "academic_resources"),
                orderBy("createdAt", "desc"),
                limit(DEFAULT_FEED_LIMIT)
            );
        } else {
            // Equality-only filters (no Firestore orderBy = zero composite index errors)
            const constraints = [];
            if (uni !== "ALL") constraints.push(where("university", "==", uni));
            if (branch !== "ALL") constraints.push(where("branch", "==", branch));
            if (sem !== "ALL") constraints.push(where("semester", "==", sem));
            if (cat !== "ALL") constraints.push(where("category", "==", cat));
            constraints.push(limit(FILTERED_FETCH_LIMIT));
            q = query(collection(db, "academic_resources"), ...constraints);
        }

        let snapshot;
        try {
            snapshot = await getDocs(q);
        } catch (queryErr) {
            // Fallback to single most-selective filter if Firestore ever complains
            if (queryErr.code === "failed-precondition" && hasAnyFilter) {
                const fallbackConstraint = branch !== "ALL"
                    ? where("branch", "==", branch)
                    : sem !== "ALL"
                        ? where("semester", "==", sem)
                        : cat !== "ALL"
                            ? where("category", "==", cat)
                            : where("university", "==", uni);
                snapshot = await getDocs(
                    query(collection(db, "academic_resources"), fallbackConstraint, limit(FILTERED_FETCH_LIMIT))
                );
            } else {
                throw queryErr;
            }
        }

        if (fetchToken !== activeFetchToken) return;

        const docs = snapshot.docs;
        const uniqueAuthorIds = [...new Set(docs.map((d) => d.data().authorId).filter(Boolean))];
        await Promise.all(uniqueAuthorIds.map((uid) => getFreshUserData(uid)));

        if (fetchToken !== activeFetchToken) return;

        const items = docs.map((docSnap) => {
            const data = docSnap.data();
            const authorInfo = userCache.get(data.authorId) || { fullName: "Campus Student", branch: "" };
            return {
                id: docSnap.id,
                title: data.title || "",
                subject: data.subject || "",
                university: data.university || "",
                category: data.category || "",
                branch: data.branch || "",
                semester: data.semester || "",
                fileUrl: data.fileUrl || "",
                description: data.description || "",
                uploadType: data.uploadType || "link",
                fileName: data.fileName || "",
                fileSize: Number(data.fileSize || 0),
                authorId: data.authorId || "",
                upvotes: Number(data.upvotes || 0),
                upvotedBy: Array.isArray(data.upvotedBy) ? data.upvotedBy : [],
                createdMs: extractCreatedMs(data.createdAt),
                authorName: authorInfo.fullName || "Campus Student",
                authorBranch: authorInfo.branch || ""
            };
        });

        writeCachedQuery(cacheKey, items);
        loadedResources = items;
        renderFilteredResources();
    } catch (error) {
        if (fetchToken !== activeFetchToken) return;
        console.error("Error loading resources:", error);

        if (error.code === "resource-exhausted") {
            countEl.textContent = "Server busy — retrying soon";
            gridEl.innerHTML = `<div class="ah-empty">Daily free traffic limit reached. It resets automatically at 1:30 PM IST.</div>`;
        } else {
            countEl.textContent = "Error loading resources";
            gridEl.innerHTML = `<div class="ah-empty">Could not load resources. Please refresh and try again.</div>`;
        }
    }
}

// --- Client-Side Search, Sort & Render (0 Firestore Reads) ---
function renderFilteredResources() {
    const searchTerm = searchInput.value.trim().toLowerCase();
    const uni = filterUniversity.value;
    const branch = filterBranch.value;
    const sem = filterSemester.value;
    const cat = filterCategory.value;
    const sortMode = sortBy.value;

    const filtered = loadedResources.filter((item) => {
        const matchesUni = uni === "ALL" || item.university === uni;
        const matchesBranch = branch === "ALL" || item.branch === branch;
        const matchesSem = sem === "ALL" || item.semester === sem;
        const matchesCat = cat === "ALL" || item.category === cat;

        const haystack = `${item.title || ""} ${item.subject || ""} ${item.description || ""} ${item.fileName || ""}`.toLowerCase();
        const matchesSearch = !searchTerm || haystack.includes(searchTerm);

        return matchesUni && matchesBranch && matchesSem && matchesCat && matchesSearch;
    });

    if (sortMode === "helpful") {
        filtered.sort((a, b) => (b.upvotes || 0) - (a.upvotes || 0));
    } else {
        filtered.sort((a, b) => (b.createdMs || 0) - (a.createdMs || 0));
    }

    if (isCurrentViewCapped) {
        countEl.textContent = `Showing latest ${filtered.length} resources • Select Branch & Sem above to browse all`;
    } else {
        countEl.textContent = `Showing ${filtered.length} resources`;
    }

    if (filtered.length === 0) {
        gridEl.innerHTML = `
            <div class="ah-empty">
                <p style="font-size: 16px; margin: 0 0 8px;">No study resources match your filters yet.</p>
                <p style="font-size: 13px; margin: 0;">${isCurrentViewCapped && searchTerm ? "Tip: Select your Branch & Semester first, then search!" : "Be the first to upload notes or PYQs for this subject!"}</p>
            </div>
        `;
        return;
    }

    const isAdmin = currentUser && ADMIN_EMAILS.includes(currentUser.email);

    gridEl.innerHTML = filtered.map((item) => {
        const upvotedBy = Array.isArray(item.upvotedBy) ? item.upvotedBy : [];
        const hasUpvoted = Boolean(currentUser && upvotedBy.includes(currentUser.uid));
        const canDelete = Boolean(currentUser && (item.authorId === currentUser.uid || isAdmin));
        const safeUrl = isValidHttpsUrl(item.fileUrl) ? item.fileUrl : "#";
        const isDirectPdf = item.uploadType === "cloudinary";
        const sizeLabel = isDirectPdf && item.fileSize ? ` • ${formatFileSize(item.fileSize)}` : "";
        const dateLabel = formatRelativeDate(item.createdMs);

        return `
            <article class="ah-card">
                <div>
                    <div class="ah-badges">
                        <span class="ah-badge ${getCategoryBadgeClass(item.category)}">${escapeHTML(item.category)}</span>
                        <span class="ah-badge badge-meta">${escapeHTML(item.university)}</span>
                        <span class="ah-badge badge-meta">${escapeHTML(item.branch)} • ${escapeHTML(item.semester)}</span>
                        ${isDirectPdf ? `<span class="ah-badge badge-pdf">PDF${escapeHTML(sizeLabel)}</span>` : ""}
                    </div>
                    <h3 class="ah-card-title">${escapeHTML(item.title)}</h3>
                    <p class="ah-card-subject">📘 ${escapeHTML(item.subject)}</p>
                    ${item.description ? `<p class="ah-card-desc">${escapeHTML(item.description)}</p>` : ""}
                </div>

                <div class="ah-card-footer">
                    <div class="ah-uploader">
                        <span>By <strong>${escapeHTML(item.authorName)}</strong>${item.authorBranch ? ` (${escapeHTML(item.authorBranch)})` : ""}</span>
                        <span>${escapeHTML(dateLabel)}</span>
                    </div>
                    <div class="ah-card-actions">
                        <div class="ah-action-left">
                            <button
                                type="button"
                                class="ah-upvote-btn ${hasUpvoted ? "upvoted" : ""}"
                                data-action="upvote"
                                data-id="${escapeHTML(item.id)}"
                                data-upvoted="${hasUpvoted}"
                            >
                                👍 ${Number(item.upvotes || 0)}
                            </button>
                            <button
                                type="button"
                                class="ah-icon-btn"
                                style="color: #2563eb;"
                                data-action="share"
                                data-id="${escapeHTML(item.id)}"
                                title="Share this resource"
                            >
                                🔗 Share
                            </button>
                            <button
                                type="button"
                                class="ah-icon-btn"
                                style="color: #e11d48;"
                                data-action="report"
                                data-id="${escapeHTML(item.id)}"
                                title="Report broken or spam link"
                            >
                                ⚠️ Report
                            </button>
                            ${canDelete ? `
                                <button
                                    type="button"
                                    class="ah-icon-btn"
                                    style="color: #dc2626;"
                                    data-action="delete"
                                    data-id="${escapeHTML(item.id)}"
                                    title="Delete resource"
                                >
                                    🗑️ Delete
                                </button>
                            ` : ""}
                        </div>
                        <a href="${escapeHTML(safeUrl)}" target="_blank" rel="noopener noreferrer" class="ah-open-link">
                            ${isDirectPdf ? "Open PDF ↗" : "Open Link ↗"}
                        </a>
                    </div>
                </div>
            </article>
        `;
    }).join("");
}

// --- Event Delegation for Card Actions ---
gridEl.addEventListener("click", async (e) => {
    const btn = e.target.closest("button[data-action]");
    if (!btn || !currentUser) return;

    const action = btn.dataset.action;
    const resourceId = btn.dataset.id;
    if (!resourceId) return;

    if (action === "upvote") {
        const hasUpvoted = btn.dataset.upvoted === "true";
        btn.disabled = true;
        await handleUpvote(resourceId, hasUpvoted);
        btn.disabled = false;
    } else if (action === "share") {
        const item = loadedResources.find((r) => r.id === resourceId);
        if (item) await handleShare(item);
    } else if (action === "report") {
        await handleReport(resourceId);
    } else if (action === "delete") {
        await handleDelete(resourceId);
    }
});

// --- Filter Event Listeners ---
searchInput.addEventListener("input", renderFilteredResources);
sortBy.addEventListener("change", renderFilteredResources);

// Server-side filters fetch only the selected slice (cached for 30 mins)
[filterUniversity, filterBranch, filterSemester, filterCategory].forEach((el) => {
    el.addEventListener("change", () => fetchResourcesForActiveFilters());
});

resetFiltersBtn.addEventListener("click", () => {
    searchInput.value = "";
    filterUniversity.value = "ALL";
    filterBranch.value = "ALL";
    filterSemester.value = "ALL";
    filterCategory.value = "ALL";
    sortBy.value = "newest";
    fetchResourcesForActiveFilters();
});

// --- Upload Form Submission (Hybrid: Direct Branded PDF or External Link) ---
uploadForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!currentUser || isUploading) return;

    clearFormError();
    if (!canUserUpload()) return;

    const title = document.getElementById("res-title").value.trim();
    const subject = document.getElementById("res-subject").value.trim();
    const university = document.getElementById("res-university").value;
    const category = document.getElementById("res-category").value;
    const branch = document.getElementById("res-branch").value;
    const semester = document.getElementById("res-semester").value;
    const description = document.getElementById("res-desc").value.trim();

    if (!title || title.length < 3) {
        showFormError("Please enter a clear resource title (at least 3 characters).");
        return;
    }

    if (!subject || subject.length < 2) {
        showFormError("Please enter the subject name.");
        return;
    }

    if (uploadMode === "direct") {
        if (!selectedPdfFile) {
            showFormError("Please select a PDF file to upload (ya Google Drive Link tab par switch karein).");
            return;
        }
    } else {
        const manualUrl = resLinkInput.value.trim();
        if (!isValidHttpsUrl(manualUrl)) {
            showFormError("Please enter a valid HTTPS link starting with https:// (e.g., Google Drive share link).");
            return;
        }
    }

    setUploadingState(true);
    let uploadedAsset = null;

    try {
        let finalFileUrl = "";
        let uploadMetadata = {
            uploadType: uploadMode === "direct" ? "cloudinary" : "link",
            fileName: "",
            fileSize: 0,
            cloudinaryPublicId: "",
            cloudinaryResourceType: ""
        };

        if (uploadMode === "direct") {
            submitBtn.textContent = "Preparing PDF...";
            updateProgressUI("Preparing PDF...", 5);

            const fileToUpload = await brandPdfWithCampusSocial(selectedPdfFile, (statusText) => {
                updateProgressUI(statusText, 10);
            });

            submitBtn.textContent = "Uploading PDF...";
            updateProgressUI("Uploading PDF...", 12);

            uploadedAsset = await uploadPdfToCloudinary(fileToUpload, (loaded, total) => {
                const pct = 12 + (loaded / total) * 83;
                updateProgressUI(
                    `Uploading (${formatFileSize(loaded)} / ${formatFileSize(total)})`,
                    pct
                );
            });

            finalFileUrl = uploadedAsset.url;
            uploadMetadata = {
                uploadType: "cloudinary",
                fileName: fileToUpload.name,
                fileSize: uploadedAsset.bytes,
                cloudinaryPublicId: uploadedAsset.publicId,
                cloudinaryResourceType: uploadedAsset.resourceType
            };
        } else {
            finalFileUrl = resLinkInput.value.trim();
        }

        submitBtn.textContent = "Saving...";
        updateProgressUI("Saving to Academic Hub...", 100);

        const newDocRef = await addDoc(collection(db, "academic_resources"), {
            title,
            subject,
            university,
            category,
            branch,
            semester,
            fileUrl: finalFileUrl,
            description,
            ...uploadMetadata,
            authorId: currentUser.uid,
            upvotes: 0,
            upvotedBy: [],
            createdAt: serverTimestamp()
        });

        // Update local state immediately (0 extra Firestore reads)
        const authorInfo = await getFreshUserData(currentUser.uid);
        clearAllNotesCache();
        loadedResources.unshift({
            id: newDocRef.id,
            title,
            subject,
            university,
            category,
            branch,
            semester,
            fileUrl: finalFileUrl,
            description,
            ...uploadMetadata,
            authorId: currentUser.uid,
            upvotes: 0,
            upvotedBy: [],
            createdMs: Date.now(),
            authorName: authorInfo.fullName || "Campus Student",
            authorBranch: authorInfo.branch || ""
        });
        renderFilteredResources();

        localStorage.setItem("last_resource_upload", String(Date.now()));
        uploadForm.reset();
        clearSelectedFile();
        setUploadMode("direct");
        setUploadingState(false);
        closeModal(true);
        showToast("Resource published to Academic Hub!", "success");
    } catch (error) {
        console.error("Upload failed:", error);
        if (uploadedAsset && uploadedAsset.url) {
            showFormError(`PDF upload ho gayi, par database save fail hua: ${error.message}. Link copy karke Drive tab se retry karein: ${uploadedAsset.url}`);
        } else {
            showFormError(error.message || "Upload failed. Please try again.");
        }
        setUploadingState(false);
    }
});

// --- Card Action Handlers (Instant Local State Update, 0 Extra Reads) ---
async function handleUpvote(resourceId, hasUpvoted) {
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

        const target = loadedResources.find((r) => r.id === resourceId);
        if (target) {
            const set = new Set(Array.isArray(target.upvotedBy) ? target.upvotedBy : []);
            if (hasUpvoted) {
                set.delete(currentUser.uid);
                target.upvotes = Math.max(0, Number(target.upvotes || 0) - 1);
            } else {
                set.add(currentUser.uid);
                target.upvotes = Number(target.upvotes || 0) + 1;
            }
            target.upvotedBy = Array.from(set);
            writeCachedQuery(getCurrentFilterKey(), loadedResources);
            renderFilteredResources();
        }
    } catch (error) {
        console.error("Upvote error:", error);
        showToast("Could not update upvote. Try again.", "error");
    }
}

async function handleShare(item) {
    const safeUrl = isValidHttpsUrl(item.fileUrl) ? item.fileUrl : "";
    if (!safeUrl) {
        showToast("Invalid link to share.", "error");
        return;
    }

    const shareText = `${item.title} (${item.university} • ${item.branch} • ${item.semester}) — Free on CampusSocial.in\n${safeUrl}`;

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
        showToast("Share message copied! Paste it on WhatsApp.", "success");
    } catch {
        prompt("Copy this message to share:", shareText);
    }
}

async function handleDelete(resourceId) {
    if (!confirm("Delete this study resource permanently?")) return;
    try {
        await deleteDoc(doc(db, "academic_resources", resourceId));
        loadedResources = loadedResources.filter((r) => r.id !== resourceId);
        clearAllNotesCache();
        renderFilteredResources();
        showToast("Resource deleted.", "info");
    } catch (error) {
        console.error("Delete error:", error);
        showToast("Could not delete resource.", "error");
    }
}

async function handleReport(resourceId) {
    if (!confirm("Report this resource as broken link or spam to admins?")) return;
    try {
        await addDoc(collection(db, "reported_content"), {
            reportedPostId: resourceId,
            reportedFromCollection: "academic_resources",
            reportedBy: currentUser.uid,
            timestamp: new Date()
        });
        showToast("Reported to admins. Thank you!", "success");
    } catch (error) {
        console.error("Report error:", error);
        showToast("Could not submit report.", "error");
    }
}