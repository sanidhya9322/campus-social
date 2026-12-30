import { initializeApp } from "https://www.gstatic.com/firebasejs/10.8.1/firebase-app.js";
import {
    getFirestore,
    collection,
    addDoc,
    onSnapshot,
    query,
    orderBy,
    limit,
    updateDoc,
    deleteDoc,
    doc,
    getDoc,
    arrayUnion,
    arrayRemove,
    setDoc,
    increment,
    serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.8.1/firebase-firestore.js";
import { getAuth, signOut, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.8.1/firebase-auth.js";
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

const app = initializeApp(firebaseConfig);
const db = getFirestore(app);
const auth = getAuth(app);
getAnalytics(app);

// --- Config & Constants ---
const ADMIN_EMAILS = [
    "sanidhyapethe@gmail.com",
    "chaitaliholey6@gmail.com"
];
const FEED_POST_LIMIT = 40;
const POST_COOLDOWN_MS = 60000;

// --- DOM References ---
const postForm = document.getElementById("create-post-form");
const postInput = document.getElementById("post-input");
const feedContainer = document.getElementById("live-posts");
const logoutBtn = document.getElementById("logout-btn");
const adminNavBtn = document.getElementById("admin-panel-btn");
const voteABtn = document.getElementById("vote-a-btn");
const voteBBtn = document.getElementById("vote-b-btn");

// --- App State ---
let currentUser = null;
let userProfile = null;
let listenersStarted = false;
let currentPollData = null;
let isVoting = false;

const postsById = new Map();
const openCommentPostIds = new Set();
const userCache = new Map();
const userInFlight = new Map();

let unsubFeed = null;
let unsubPoll = null;
let unsubNotice = null;

// --- Security & Helpers ---
function escapeHTML(str) {
    if (str === null || str === undefined) return "";
    const div = document.createElement("div");
    div.textContent = String(str);
    return div.innerHTML;
}

function isAdminUser() {
    return Boolean(currentUser && ADMIN_EMAILS.includes(currentUser.email));
}

// Stable comment ID helper (compatible with older comments)
function getCommentId(comment) {
    if (comment.commentId) return String(comment.commentId);
    if (comment.timestamp) return String(comment.timestamp);
    const safeText = comment.text ? comment.text.replace(/[^a-zA-Z0-9]/g, "").substring(0, 20) : "empty";
    return `old_${comment.authorId}_${safeText}`;
}

function formatPostTime(ts) {
    if (!ts) return "Just now";
    const date = typeof ts.toDate === "function" ? ts.toDate() : new Date(ts);
    if (Number.isNaN(date.getTime())) return "Just now";

    const diffSec = Math.floor((Date.now() - date.getTime()) / 1000);
    if (diffSec < 60) return "Just now";
    if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
    if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
    return date.toLocaleDateString("en-IN", { day: "numeric", month: "short" });
}

function canUserPost(postType = "general") {
    const lastPostTime = Number(localStorage.getItem(`last_post_time_${postType}`) || 0);
    if (lastPostTime && Date.now() - lastPostTime < POST_COOLDOWN_MS) {
        const remainingSeconds = Math.ceil((POST_COOLDOWN_MS - (Date.now() - lastPostTime)) / 1000);
        alert(`⏳ Hold on! Please wait ${remainingSeconds} seconds before posting again.`);
        return false;
    }
    return true;
}

async function getFreshUserData(uid) {
    if (!uid) return { fullName: "Anonymous Student", branch: "", year: "" };
    if (userCache.has(uid)) return userCache.get(uid);
    if (userInFlight.has(uid)) return userInFlight.get(uid);

    const request = (async () => {
        try {
            const uDoc = await getDoc(doc(db, "users", uid));
            if (uDoc.exists()) {
                const data = uDoc.data();
                userCache.set(uid, data);
                return data;
            }
        } catch (err) {
            console.error("User fetch error:", err);
        } finally {
            userInFlight.delete(uid);
        }
        return { fullName: "Anonymous Student", branch: "Student", year: "" };
    })();

    userInFlight.set(uid, request);
    return request;
}

function cleanupListeners() {
    if (unsubFeed) { unsubFeed(); unsubFeed = null; }
    if (unsubPoll) { unsubPoll(); unsubPoll = null; }
    if (unsubNotice) { unsubNotice(); unsubNotice = null; }
    listenersStarted = false;
}

window.addEventListener("beforeunload", cleanupListeners);

// --- 1. Auth Guard & Initialization ---
onAuthStateChanged(auth, async (user) => {
    if (!user) {
        cleanupListeners();
        window.location.href = "index.html";
        return;
    }

    currentUser = user;

    // Show Admin Controls (Navbar button for mobile + Sidebar link for desktop)
    if (isAdminUser()) {
        if (adminNavBtn) adminNavBtn.style.display = "inline-block";

        if (!document.getElementById("admin-nav-btn")) {
            const sidebar = document.querySelector(".sidebar ul");
            if (sidebar) {
                const adminLi = document.createElement("li");
                adminLi.id = "admin-nav-btn";
                adminLi.textContent = "🛡️ Admin Panel";
                adminLi.style.cssText = "color: #e11d48; font-weight: bold; cursor: pointer; border-top: 2px dashed #e11d48; margin-top: 10px; padding-top: 10px; background: transparent;";
                adminLi.addEventListener("click", () => {
                    window.location.href = "admin.html";
                });
                sidebar.appendChild(adminLi);
            }
        }
    }

    try {
        const docSnap = await getDoc(doc(db, "users", currentUser.uid));
        if (docSnap.exists()) {
            userProfile = docSnap.data();
            userCache.set(currentUser.uid, userProfile);
        } else {
            window.location.href = "profile.html";
            return;
        }
    } catch (err) {
        console.error("Profile fetch error:", err);
        return;
    }

    if (!listenersStarted) {
        listenersStarted = true;
        startFeedListener();
        initPoll();
        startPollListener();
        startGlobalNoticeListener();
    }
});

if (logoutBtn) {
    logoutBtn.addEventListener("click", async () => {
        cleanupListeners();
        await signOut(auth);
        window.location.href = "index.html";
    });
}

// --- 2. Create Post ---
if (postForm) {
    postForm.addEventListener("submit", async (e) => {
        e.preventDefault();
        if (!currentUser || !userProfile) return;
        if (!canUserPost("feed")) return;

        const text = postInput.value.trim();
        if (!text) return;

        const btn = postForm.querySelector("button[type='submit']") || postForm.querySelector("button");
        btn.disabled = true;
        btn.textContent = "Posting...";

        try {
            await addDoc(collection(db, "campus_posts"), {
                content: text,
                authorId: currentUser.uid,
                likes: 0,
                likedBy: [],
                comments: [],
                timestamp: serverTimestamp()
            });
            postInput.value = "";
            localStorage.setItem("last_post_time_feed", String(Date.now()));
        } catch (error) {
            alert("Error saving post: " + error.message);
        } finally {
            btn.disabled = false;
            btn.textContent = "Post";
        }
    });
}

// --- 3. Live Feed Render (Cost-Capped + Preserves Open Comment Boxes) ---
function startFeedListener() {
    if (!feedContainer) return;

    const postsQuery = query(
        collection(db, "campus_posts"),
        orderBy("timestamp", "desc"),
        limit(FEED_POST_LIMIT)
    );

    unsubFeed = onSnapshot(postsQuery, async (snapshot) => {
        // Pre-fetch all unique authors in parallel
        const uidSet = new Set();
        snapshot.docs.forEach((d) => {
            const p = d.data();
            if (p.authorId) uidSet.add(p.authorId);
            (p.comments || []).forEach((c) => {
                if (c.authorId) uidSet.add(c.authorId);
            });
        });
        await Promise.all([...uidSet].map((uid) => getFreshUserData(uid)));

        postsById.clear();

        if (snapshot.empty) {
            feedContainer.innerHTML = `<div class="post" style="text-align: center; color: #64748b;">No posts yet. Be the first to share what's happening on campus!</div>`;
            return;
        }

        const fragment = document.createDocumentFragment();
        const admin = isAdminUser();

        for (const docSnapshot of snapshot.docs) {
            const postData = docSnapshot.data();
            const postId = docSnapshot.id;
            postsById.set(postId, postData);

            const postAuthorInfo = userCache.get(postData.authorId) || { fullName: "Anonymous Student", branch: "", year: "" };
            const displayName = postAuthorInfo.fullName || "Anonymous Student";
            const displayBadge = postAuthorInfo.branch
                ? `${postAuthorInfo.branch}${postAuthorInfo.year ? `, ${postAuthorInfo.year}` : ""}`
                : "Student";

            const allComments = Array.isArray(postData.comments) ? postData.comments : [];
            const topLevelComments = allComments.filter((c) => !c.parentId).slice(0, 15);
            const likedBy = Array.isArray(postData.likedBy) ? postData.likedBy : [];
            const isLiked = Boolean(currentUser && likedBy.includes(currentUser.uid));
            const canDeletePost = Boolean(currentUser && (postData.authorId === currentUser.uid || admin));
            const isCommentsOpen = openCommentPostIds.has(postId);

            const commentsHTML = topLevelComments.map((comment) => {
                const commentAuthor = userCache.get(comment.authorId) || { fullName: "Student" };
                const uniqueCId = getCommentId(comment);
                const isCommentOwner = Boolean(currentUser && comment.authorId === currentUser.uid);

                const replies = allComments.filter((c) => String(c.parentId) === uniqueCId);
                const repliesHTML = replies.map((reply) => {
                    const replyAuthor = userCache.get(reply.authorId) || { fullName: "Student" };
                    const replyId = getCommentId(reply);
                    const isReplyOwner = Boolean(currentUser && reply.authorId === currentUser.uid);

                    return `
                        <div style="background: #e2e8f0; padding: 8px 10px; margin-top: 5px; border-radius: 6px; font-size: 13px; display: flex; justify-content: space-between; align-items: flex-start; gap: 8px;">
                            <div style="word-break: break-word;">
                                <strong style="color: #1e293b;">${escapeHTML(replyAuthor.fullName)}</strong>:
                                <span style="color: #334155;">${escapeHTML(reply.text)}</span>
                            </div>
                            ${isReplyOwner ? `
                                <div style="display: flex; gap: 8px; flex-shrink: 0;">
                                    <button type="button" data-action="edit-comment" data-post-id="${escapeHTML(postId)}" data-comment-id="${escapeHTML(replyId)}" style="background:none; border:none; color: #3b82f6; cursor:pointer; font-size:11px; padding:0;">✏️ Edit</button>
                                    <button type="button" data-action="delete-comment" data-post-id="${escapeHTML(postId)}" data-comment-id="${escapeHTML(replyId)}" style="background:none; border:none; color: #e11d48; cursor:pointer; font-size:11px; padding:0;">🗑️ Delete</button>
                                </div>
                            ` : ""}
                        </div>
                    `;
                }).join("");

                return `
                    <div style="background: #f8f9fa; padding: 10px 12px; margin-top: 10px; border-radius: 6px; font-size: 14px;">
                        <div style="display: flex; justify-content: space-between; align-items: flex-start; gap: 8px;">
                            <div style="word-break: break-word;">
                                <strong style="color: #333;">${escapeHTML(commentAuthor.fullName)}</strong>:
                                <span style="color: #4b5563;">${escapeHTML(comment.text)}</span>
                            </div>
                            ${isCommentOwner ? `
                                <div style="display: flex; gap: 8px; flex-shrink: 0;">
                                    <button type="button" data-action="edit-comment" data-post-id="${escapeHTML(postId)}" data-comment-id="${escapeHTML(uniqueCId)}" style="background:none; border:none; color: #3b82f6; cursor:pointer; font-size:12px; padding:0;">✏️ Edit</button>
                                    <button type="button" data-action="delete-comment" data-post-id="${escapeHTML(postId)}" data-comment-id="${escapeHTML(uniqueCId)}" style="background:none; border:none; color: #e11d48; cursor:pointer; font-size:12px; padding:0;">🗑️ Delete</button>
                                </div>
                            ` : ""}
                        </div>

                        <button type="button" data-action="toggle-reply" data-post-id="${escapeHTML(postId)}" data-comment-id="${escapeHTML(uniqueCId)}" style="background:none; border:none; color: #6b7280; cursor:pointer; font-size:12px; padding:0; margin-top: 8px; font-weight: bold;">↩️ Reply</button>

                        ${repliesHTML ? `
                            <div style="margin-left: 15px; border-left: 2px solid #cbd5e1; padding-left: 10px; margin-top: 5px;">
                                ${repliesHTML}
                            </div>
                        ` : ""}

                        <div id="reply-box-${escapeHTML(postId)}-${escapeHTML(uniqueCId)}" style="display: none; margin-top: 8px; margin-left: 15px;">
                            <div style="display: flex; gap: 5px;">
                                <input type="text" id="reply-input-${escapeHTML(postId)}-${escapeHTML(uniqueCId)}" placeholder="Reply to ${escapeHTML(commentAuthor.fullName)}..." style="flex: 1; padding: 6px; border: 1px solid #ccc; border-radius: 4px; font-size: 12px;">
                                <button type="button" data-action="submit-reply" data-post-id="${escapeHTML(postId)}" data-comment-id="${escapeHTML(uniqueCId)}" style="background: #10b981; color: white; border: none; padding: 6px 10px; border-radius: 4px; cursor: pointer; font-size: 12px; font-weight: bold;">Send</button>
                            </div>
                        </div>
                    </div>
                `;
            }).join("");

            const postElement = document.createElement("article");
            postElement.className = "post";
            postElement.dataset.postId = postId;

            postElement.innerHTML = `
                <div style="display: flex; justify-content: space-between; align-items: baseline; gap: 8px; flex-wrap: wrap;">
                    <h4 style="margin: 0 0 6px;">${escapeHTML(displayName)} <span style="font-size: 13px; color: gray; font-weight: normal;">(${escapeHTML(displayBadge)})</span></h4>
                    <span style="font-size: 12px; color: #94a3b8;">${escapeHTML(formatPostTime(postData.timestamp))}</span>
                </div>
                <p style="white-space: pre-wrap; word-break: break-word;">${escapeHTML(postData.content)}</p>

                <div style="display: flex; gap: 10px; margin-top: 10px; align-items: center; flex-wrap: wrap;">
                    <button type="button" data-action="like" data-post-id="${escapeHTML(postId)}" style="background: #f0f2f5; color: ${isLiked ? "#e11d48" : "#333"}; border: none; padding: 8px 12px; border-radius: 5px; cursor: pointer; font-weight: bold;">
                        ❤️ ${Number(postData.likes || 0)}
                    </button>
                    <button type="button" data-action="toggle-comments" data-post-id="${escapeHTML(postId)}" style="background: #f0f2f5; color: #333; border: none; padding: 8px 12px; border-radius: 5px; cursor: pointer; font-weight: bold;">
                        💬 ${allComments.length}
                    </button>
                    <button type="button" data-action="report-post" data-post-id="${escapeHTML(postId)}" style="background: none; border: none; color: #e11d48; cursor: pointer; font-size: 13px; font-weight: bold; margin-left: auto;">
                        ⚠️ Report
                    </button>
                    ${canDeletePost ? `
                        <button type="button" data-action="delete-post" data-post-id="${escapeHTML(postId)}" style="background: none; border: none; color: #dc2626; cursor: pointer; font-size: 13px; font-weight: bold;">
                            🗑️ Delete
                        </button>
                    ` : ""}
                </div>

                <div class="comments-section" style="display: ${isCommentsOpen ? "block" : "none"}; margin-top: 15px; border-top: 1px solid #eee; padding-top: 10px;">
                    ${commentsHTML}
                    <div style="display: flex; margin-top: 10px; gap: 6px;">
                        <input type="text" class="comment-input" placeholder="Add a comment..." style="flex: 1; padding: 8px; border: 1px solid #ccc; border-radius: 4px;">
                        <button type="button" data-action="add-comment" data-post-id="${escapeHTML(postId)}" style="background: #2563eb; color: white; border: none; padding: 8px 15px; border-radius: 4px; cursor: pointer; font-weight: bold;">Post</button>
                    </div>
                </div>
            `;

            fragment.appendChild(postElement);
        }

        feedContainer.innerHTML = "";
        feedContainer.appendChild(fragment);
    }, (error) => {
        console.error("Feed listener error:", error);
        feedContainer.innerHTML = `<div class="post" style="color: #dc2626;">Could not load campus feed. Please refresh.</div>`;
    });
}

// --- 4. Event Delegation for All Feed Interactions ---
if (feedContainer) {
    feedContainer.addEventListener("click", async (e) => {
        const btn = e.target.closest("button[data-action]");
        if (!btn || !currentUser) return;

        const action = btn.dataset.action;
        const postId = btn.dataset.postId;
        const commentId = btn.dataset.commentId;
        if (!postId) return;

        if (action === "toggle-comments") {
            const card = btn.closest(".post");
            const section = card && card.querySelector(".comments-section");
            if (!section) return;
            const willOpen = section.style.display === "none";
            section.style.display = willOpen ? "block" : "none";
            if (willOpen) openCommentPostIds.add(postId);
            else openCommentPostIds.delete(postId);
            return;
        }

        if (action === "like") {
            const post = postsById.get(postId);
            if (!post) return;
            const likedBy = Array.isArray(post.likedBy) ? post.likedBy : [];
            const alreadyLiked = likedBy.includes(currentUser.uid);

            btn.disabled = true;
            try {
                await updateDoc(doc(db, "campus_posts", postId), {
                    likedBy: alreadyLiked ? arrayRemove(currentUser.uid) : arrayUnion(currentUser.uid),
                    likes: increment(alreadyLiked ? -1 : 1)
                });
            } catch (err) {
                console.error("Like error:", err);
                alert("Could not update like. Check Firestore rules for likedBy.");
            } finally {
                btn.disabled = false;
            }
            return;
        }

        if (action === "add-comment") {
            const card = btn.closest(".post");
            const input = card && card.querySelector(".comment-input");
            if (!input) return;
            const commentText = input.value.trim();
            if (!commentText) return;

            btn.disabled = true;
            openCommentPostIds.add(postId);
            try {
                await updateDoc(doc(db, "campus_posts", postId), {
                    comments: arrayUnion({
                        commentId: `${currentUser.uid}_${Date.now()}`,
                        text: commentText,
                        authorId: currentUser.uid,
                        timestamp: Date.now()
                    })
                });
                input.value = "";
            } catch (err) {
                console.error("Comment error:", err);
                alert("Could not post comment.");
            } finally {
                btn.disabled = false;
            }
            return;
        }

        if (action === "toggle-reply" && commentId) {
            const box = document.getElementById(`reply-box-${postId}-${commentId}`);
            if (box) {
                box.style.display = box.style.display === "none" ? "block" : "none";
            }
            return;
        }

        if (action === "submit-reply" && commentId) {
            const input = document.getElementById(`reply-input-${postId}-${commentId}`);
            if (!input) return;
            const text = input.value.trim();
            if (!text) return;

            btn.disabled = true;
            input.disabled = true;
            openCommentPostIds.add(postId);
            try {
                await updateDoc(doc(db, "campus_posts", postId), {
                    comments: arrayUnion({
                        commentId: `${currentUser.uid}_reply_${Date.now()}`,
                        parentId: commentId,
                        text,
                        authorId: currentUser.uid,
                        timestamp: Date.now()
                    })
                });
                input.value = "";
            } catch (err) {
                console.error("Reply error:", err);
                alert("Failed to post reply.");
            } finally {
                btn.disabled = false;
                input.disabled = false;
            }
            return;
        }

        if (action === "edit-comment" && commentId) {
            await editCommentSafe(postId, commentId);
            return;
        }

        if (action === "delete-comment" && commentId) {
            await deleteCommentSafe(postId, commentId);
            return;
        }

        if (action === "report-post") {
            await reportPostSafe(postId, "campus_posts");
            return;
        }

        if (action === "delete-post") {
            if (!confirm("Delete this post permanently?")) return;
            btn.disabled = true;
            try {
                await deleteDoc(doc(db, "campus_posts", postId));
            } catch (err) {
                console.error("Delete post error:", err);
                alert("Could not delete post.");
                btn.disabled = false;
            }
        }
    });
}

async function editCommentSafe(postId, commentId) {
    const post = postsById.get(postId);
    const existing = post && (post.comments || []).find((c) => getCommentId(c) === String(commentId));
    const oldText = existing ? existing.text : "";

    const newText = prompt("Edit your comment:", oldText);
    if (!newText || newText.trim() === "" || newText.trim() === oldText) return;

    const postRef = doc(db, "campus_posts", postId);
    try {
        const snap = await getDoc(postRef);
        if (!snap.exists()) return;
        const freshComments = snap.data().comments || [];
        const updatedComments = freshComments.map((c) => {
            if (getCommentId(c) === String(commentId) && c.authorId === currentUser.uid) {
                return { ...c, text: newText.trim() };
            }
            return c;
        });
        await updateDoc(postRef, { comments: updatedComments });
    } catch (err) {
        console.error("Edit comment error:", err);
        alert("Error editing comment.");
    }
}

async function deleteCommentSafe(postId, commentId) {
    if (!confirm("Are you sure you want to delete this comment?")) return;

    const postRef = doc(db, "campus_posts", postId);
    try {
        const snap = await getDoc(postRef);
        if (!snap.exists()) return;
        const freshComments = snap.data().comments || [];
        const targetId = String(commentId);
        const updatedComments = freshComments.filter((c) => {
            const cIdStr = getCommentId(c);
            const pIdStr = c.parentId ? String(c.parentId) : "";
            return cIdStr !== targetId && pIdStr !== targetId;
        });
        await updateDoc(postRef, { comments: updatedComments });
    } catch (err) {
        console.error("Delete comment error:", err);
        alert("Error deleting comment.");
    }
}

async function reportPostSafe(postId, collectionName) {
    if (!currentUser || !postId) return;
    if (!confirm("Do you want to report this post to the admins?")) return;

    try {
        await addDoc(collection(db, "reported_content"), {
            reportedPostId: postId,
            reportedFromCollection: collectionName,
            reportedBy: currentUser.uid,
            timestamp: new Date()
        });
        alert("✅ Post reported successfully. Admins will review it.");
    } catch (error) {
        console.error("Error reporting post:", error);
        alert("❌ Could not report the post. Try again.");
    }
}

// --- 5. Live Global Campus Notice (Synced with admin.html) ---
function startGlobalNoticeListener() {
    const noticeEl = document.getElementById("global-notice-text");
    if (!noticeEl) return;

    unsubNotice = onSnapshot(
        doc(db, "app_settings", "global_notice"),
        (snap) => {
            if (snap.exists() && snap.data().content) {
                noticeEl.textContent = snap.data().content;
            } else {
                noticeEl.textContent = "Welcome to Campus Social! Check out Notes & PYQs, Rooms Finder, and the Offline Bunk Calculator.";
            }
        },
        (error) => {
            console.error("Notice listener error:", error);
            noticeEl.textContent = "Stay tuned for the latest campus announcements!";
        }
    );
}

// --- 6. Daily Poll Logic ---
function getTodayDateString() {
    const today = new Date();
    const yyyy = today.getFullYear();
    const mm = String(today.getMonth() + 1).padStart(2, "0");
    const dd = String(today.getDate()).padStart(2, "0");
    return `${yyyy}_${mm}_${dd}`;
}

const pollDocRef = doc(db, "polls", `poll_${getTodayDateString()}`);

async function initPoll() {
    if (!isAdminUser()) return;

    try {
        const snap = await getDoc(pollDocRef);
        if (!snap.exists()) {
            await setDoc(pollDocRef, {
                question: "Which programming language is best for beginners?",
                optionA: "Python",
                optionB: "JavaScript",
                votesA: 0,
                votesB: 0,
                votedUsers: []
            });
        }
    } catch (error) {
        console.warn("Poll auto-creation skipped:", error);
    }
}

function startPollListener() {
    unsubPoll = onSnapshot(pollDocRef, (docSnap) => {
        const qEl = document.getElementById("poll-question");
        const optAEl = document.getElementById("option-a-text");
        const optBEl = document.getElementById("option-b-text");
        const countAEl = document.getElementById("count-a");
        const countBEl = document.getElementById("count-b");
        const msgEl = document.getElementById("poll-msg");

        if (!docSnap.exists()) {
            currentPollData = null;
            if (qEl) qEl.textContent = "Today's poll will drop soon! Check back later.";
            if (optAEl) optAEl.textContent = "—";
            if (optBEl) optBEl.textContent = "—";
            if (countAEl) countAEl.textContent = "";
            if (countBEl) countBEl.textContent = "";
            if (voteABtn) voteABtn.disabled = true;
            if (voteBBtn) voteBBtn.disabled = true;
            return;
        }

        currentPollData = docSnap.data();
        const votedUsers = Array.isArray(currentPollData.votedUsers) ? currentPollData.votedUsers : [];
        const hasVoted = Boolean(currentUser && votedUsers.includes(currentUser.uid));

        if (qEl) qEl.textContent = currentPollData.question || "No question set for today.";
        if (optAEl) optAEl.textContent = currentPollData.optionA || "Option A";
        if (optBEl) optBEl.textContent = currentPollData.optionB || "Option B";
        if (countAEl) countAEl.textContent = `${currentPollData.votesA || 0} votes`;
        if (countBEl) countBEl.textContent = `${currentPollData.votesB || 0} votes`;

        if (voteABtn) voteABtn.disabled = hasVoted;
        if (voteBBtn) voteBBtn.disabled = hasVoted;

        if (hasVoted && msgEl) {
            msgEl.textContent = "✅ You have voted in today's poll!";
            msgEl.style.color = "#10b981";
            msgEl.style.display = "block";
        }
    });
}

async function handleVote(option) {
    if (!currentUser || !currentPollData || isVoting) return;

    const msgEl = document.getElementById("poll-msg");
    const votedUsers = Array.isArray(currentPollData.votedUsers) ? currentPollData.votedUsers : [];

    if (votedUsers.includes(currentUser.uid)) {
        if (msgEl) {
            msgEl.textContent = "⚠️ You have already voted today!";
            msgEl.style.color = "#e11d48";
            msgEl.style.display = "block";
        }
        return;
    }

    isVoting = true;
    const updateData = {
        votedUsers: arrayUnion(currentUser.uid)
    };
    if (option === "A") updateData.votesA = increment(1);
    if (option === "B") updateData.votesB = increment(1);

    try {
        await updateDoc(pollDocRef, updateData);
        if (msgEl) {
            msgEl.textContent = "✅ Vote cast successfully!";
            msgEl.style.color = "#10b981";
            msgEl.style.display = "block";
        }
    } catch (err) {
        console.error("Vote error:", err);
    } finally {
        isVoting = false;
    }
}

if (voteABtn) voteABtn.addEventListener("click", () => handleVote("A"));
if (voteBBtn) voteBBtn.addEventListener("click", () => handleVote("B"));