(() => {
    "use strict";

    // --- Storage Schema & Constants ---
    const STORAGE_KEY = "campussocial_attendance_v1";
    const RING_CIRCUMFERENCE = 2 * Math.PI * 46; // r = 46 -> 289.0265
    const MAX_UNDO_HISTORY = 15;

    const DEFAULT_STATE = {
        targetPct: 75,
        subjects: []
    };

    const ENGINEERING_PRESET = [
        { name: "Applied Mathematics", type: "Theory", attended: 0, total: 0 },
        { name: "Programming / DSA", type: "Theory", attended: 0, total: 0 },
        { name: "Core Engineering Subject", type: "Theory", attended: 0, total: 0 },
        { name: "Practical / Lab", type: "Practical", attended: 0, total: 0 }
    ];

    // --- App State ---
    let state = loadState();
    let undoStack = [];
    let toastTimer = null;

    // --- DOM References ---
    const overallRingFg = document.getElementById("overall-ring-fg");
    const overallPctEl = document.getElementById("overall-pct");
    const overallVerdictEl = document.getElementById("overall-verdict");
    const overallAttendedPill = document.getElementById("overall-attended-pill");
    const overallMissedPill = document.getElementById("overall-missed-pill");
    const overallSubjectsPill = document.getElementById("overall-subjects-pill");
    const targetPctSelect = document.getElementById("target-pct-select");
    const shareStatusBtn = document.getElementById("share-status-btn");

    const undoBtn = document.getElementById("undo-btn");
    const loadPresetBtn = document.getElementById("load-preset-btn");
    const sortSubjectsEl = document.getElementById("sort-subjects");
    const subjectsGrid = document.getElementById("subjects-grid");

    const simSubjectEl = document.getElementById("sim-subject");
    const simAttendEl = document.getElementById("sim-attend");
    const simBunkEl = document.getElementById("sim-bunk");
    const simResultEl = document.getElementById("sim-result");

    const exportBtn = document.getElementById("export-btn");
    const importBtn = document.getElementById("import-btn");
    const importFileInput = document.getElementById("import-file-input");
    const resetAllBtn = document.getElementById("reset-all-btn");

    const subjectModal = document.getElementById("subject-modal");
    const openAddSubjectBtn = document.getElementById("open-add-subject-btn");
    const closeSubjectModalBtn = document.getElementById("close-subject-modal-btn");
    const subjectModalTitle = document.getElementById("subject-modal-title");
    const subjectForm = document.getElementById("subject-form");
    const editSubjectIdEl = document.getElementById("edit-subject-id");
    const subNameEl = document.getElementById("sub-name");
    const subTypeEl = document.getElementById("sub-type");
    const subAttendedEl = document.getElementById("sub-attended");
    const subTotalEl = document.getElementById("sub-total");
    const subjectFormErrorEl = document.getElementById("subject-form-error");
    const toastEl = document.getElementById("at-toast");

    // --- Persistence Helpers ---
    function loadState() {
        try {
            const raw = localStorage.getItem(STORAGE_KEY);
            if (!raw) return structuredCloneFallback(DEFAULT_STATE);
            const parsed = JSON.parse(raw);
            const targetPct = clampInt(parsed.targetPct, 50, 99, 75);
            const subjects = Array.isArray(parsed.subjects)
                ? parsed.subjects
                    .filter((s) => s && typeof s.name === "string" && s.name.trim())
                    .map((s) => {
                        const total = clampInt(s.total, 0, 5000, 0);
                        const attended = clampInt(s.attended, 0, total, 0);
                        return {
                            id: typeof s.id === "string" && s.id ? s.id : generateId(),
                            name: s.name.trim().slice(0, 60),
                            type: ["Theory", "Practical", "Tutorial"].includes(s.type) ? s.type : "Theory",
                            attended,
                            total
                        };
                    })
                : [];
            return { targetPct, subjects };
        } catch {
            return structuredCloneFallback(DEFAULT_STATE);
        }
    }

    function saveState() {
        try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
        } catch (err) {
            console.error("LocalStorage save error:", err);
            showToast("Storage full! Export a backup JSON.", "error");
        }
    }

    function pushUndoSnapshot() {
        undoStack.push(structuredCloneFallback(state));
        if (undoStack.length > MAX_UNDO_HISTORY) undoStack.shift();
        updateUndoButton();
    }

    function updateUndoButton() {
        undoBtn.disabled = undoStack.length === 0;
    }

    function structuredCloneFallback(obj) {
        return JSON.parse(JSON.stringify(obj));
    }

    function generateId() {
        return `sub_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
    }

    function clampInt(val, min, max, fallback) {
        const num = Number(val);
        if (!Number.isFinite(num)) return fallback;
        return Math.max(min, Math.min(max, Math.floor(num)));
    }

    function escapeHTML(str) {
        if (str === null || str === undefined) return "";
        const div = document.createElement("div");
        div.textContent = String(str);
        return div.innerHTML;
    }

    function showToast(message, type = "info") {
        if (toastTimer) clearTimeout(toastTimer);
        toastEl.textContent = message;
        toastEl.className = "at-toast visible";
        if (type === "success") toastEl.classList.add("toast-success");
        if (type === "error") toastEl.classList.add("toast-error");
        toastTimer = setTimeout(() => toastEl.classList.remove("visible"), 2800);
    }

    // --- Core Exact Integer Attendance Math (Zero Floating-Point Drift) ---
    function analyzeAttendance(attended, total, targetPct) {
        if (total <= 0) {
            return {
                pct: 0,
                pctDisplay: "—",
                status: "empty",
                canBunk: 0,
                mustAttend: 0,
                verdict: "No lectures logged yet. Tap + Present or + Absent after class."
            };
        }

        const pct = (attended / total) * 100;
        const pctDisplay = `${pct.toFixed(1).replace(/\.0$/, "")}%`;
        const lhs = 100 * attended;
        const rhs = targetPct * total;

        if (lhs >= rhs) {
            // Safe or exactly on target: floor((100*A - P*T) / P)
            const canBunk = Math.floor((lhs - rhs) / targetPct);
            const isBorderline = pct < targetPct + 5 || canBunk === 0;
            const status = isBorderline ? "warn" : "safe";

            const verdict = canBunk > 0
                ? `Safe zone! You can bunk ${canBunk} ${canBunk === 1 ? "lecture" : "lectures"} and still stay ≥ ${targetPct}%.`
                : `Right on ${targetPct}% edge! Attend the next class to build a safe buffer.`;

            return { pct, pctDisplay, status, canBunk, mustAttend: 0, verdict };
        }

        // Below target: ceil((P*T - 100*A) / (100 - P))
        const mustAttend = Math.ceil((rhs - lhs) / (100 - targetPct));
        const verdict = `Danger! Attend next ${mustAttend} ${mustAttend === 1 ? "lecture" : "lectures"} straight to hit ${targetPct}%.`;

        return { pct, pctDisplay, status: "danger", canBunk: 0, mustAttend, verdict };
    }

    // --- Master Render ---
    function renderAll() {
        targetPctSelect.value = String(state.targetPct);
        renderOverview();
        renderSubjects();
        renderSimulatorOptions();
        renderSimulation();
        updateUndoButton();
    }

    function renderOverview() {
        const totals = state.subjects.reduce(
            (acc, sub) => {
                acc.attended += sub.attended;
                acc.total += sub.total;
                return acc;
            },
            { attended: 0, total: 0 }
        );

        const missed = Math.max(0, totals.total - totals.attended);
        const analysis = analyzeAttendance(totals.attended, totals.total, state.targetPct);

        overallPctEl.textContent = totals.total > 0 ? analysis.pctDisplay : "0%";
        overallAttendedPill.textContent = `Attended: ${totals.attended} / ${totals.total}`;
        overallMissedPill.textContent = `Missed: ${missed}`;
        overallSubjectsPill.textContent = `Subjects: ${state.subjects.length}`;

        if (state.subjects.length === 0) {
            overallVerdictEl.textContent = "Add your semester subjects to track attendance daily and calculate exact safe bunks.";
        } else {
            overallVerdictEl.textContent = analysis.verdict;
        }

        // Animate circular progress ring
        const clampedPct = Math.max(0, Math.min(100, analysis.pct));
        const offset = RING_CIRCUMFERENCE * (1 - clampedPct / 100);
        overallRingFg.style.strokeDashoffset = String(offset);

        if (analysis.status === "safe") overallRingFg.style.stroke = "#4ade80";
        else if (analysis.status === "warn") overallRingFg.style.stroke = "#fbbf24";
        else if (analysis.status === "danger") overallRingFg.style.stroke = "#f87171";
        else overallRingFg.style.stroke = "#38bdf8";
    }

    function renderSubjects() {
        if (state.subjects.length === 0) {
            subjectsGrid.innerHTML = `
                <div class="at-empty">
                    <p style="font-size: 16px; font-weight: 600; color: #0f172a; margin: 0 0 8px;">No subjects added yet</p>
                    <p style="font-size: 13px; margin: 0 0 14px;">Click <strong>+ Add Subject</strong> or use <strong>⚡ Quick Add Engineering Sem</strong> to start in 2 seconds.</p>
                </div>
            `;
            return;
        }

        const sortMode = sortSubjectsEl.value;
        const list = [...state.subjects];

        if (sortMode === "lowest") {
            list.sort((a, b) => {
                const pa = a.total > 0 ? a.attended / a.total : 2;
                const pb = b.total > 0 ? b.attended / b.total : 2;
                return pa - pb;
            });
        } else if (sortMode === "highest") {
            list.sort((a, b) => {
                const pa = a.total > 0 ? a.attended / a.total : -1;
                const pb = b.total > 0 ? b.attended / b.total : -1;
                return pb - pa;
            });
        }

        subjectsGrid.innerHTML = list.map((sub) => {
            const analysis = analyzeAttendance(sub.attended, sub.total, state.targetPct);
            const missed = Math.max(0, sub.total - sub.attended);
            const barWidth = sub.total > 0 ? Math.min(100, analysis.pct).toFixed(1) : "0";

            return `
                <article class="at-card status-${analysis.status}">
                    <div class="at-card-top">
                        <div style="min-width: 0;">
                            <h3 class="at-card-title">${escapeHTML(sub.name)}</h3>
                            <span class="at-card-type">${escapeHTML(sub.type)}</span>
                        </div>
                        <div class="at-pct-badge pct-${analysis.status}">${escapeHTML(analysis.pctDisplay)}</div>
                    </div>

                    <div class="at-progress-track">
                        <div class="at-progress-fill fill-${analysis.status}" style="width: ${barWidth}%;"></div>
                    </div>

                    <div class="at-stats-row">
                        <span>Attended: ${sub.attended} / ${sub.total}</span>
                        <span>Missed: ${missed}</span>
                    </div>

                    <div class="at-verdict-box verdict-${analysis.status}">
                        ${escapeHTML(analysis.verdict)}
                    </div>

                    <div class="at-log-actions">
                        <button type="button" class="at-log-btn btn-present" data-action="present" data-id="${escapeHTML(sub.id)}">
                            ✓ + Present
                        </button>
                        <button type="button" class="at-log-btn btn-absent" data-action="absent" data-id="${escapeHTML(sub.id)}">
                            ✕ + Absent
                        </button>
                    </div>

                    <div class="at-card-footer">
                        <button type="button" class="at-icon-btn" style="color: #2563eb;" data-action="edit" data-id="${escapeHTML(sub.id)}">✏️ Edit Counts</button>
                        <button type="button" class="at-icon-btn" style="color: #dc2626;" data-action="delete" data-id="${escapeHTML(sub.id)}">🗑️ Delete</button>
                    </div>
                </article>
            `;
        }).join("");
    }

    // --- What-If Simulator ---
    function renderSimulatorOptions() {
        const previousVal = simSubjectEl.value;
        const options = [
            `<option value="OVERALL">Overall (All Subjects Combined)</option>`,
            ...state.subjects.map((sub) => `<option value="${escapeHTML(sub.id)}">${escapeHTML(sub.name)} (${sub.attended}/${sub.total})</option>`)
        ];
        simSubjectEl.innerHTML = options.join("");

        if (previousVal && Array.from(simSubjectEl.options).some((opt) => opt.value === previousVal)) {
            simSubjectEl.value = previousVal;
        }
    }

    function renderSimulation() {
        if (state.subjects.length === 0) {
            simResultEl.textContent = "Add at least one subject above to run the What-If simulator.";
            return;
        }

        const selected = simSubjectEl.value;
        const planAttend = clampInt(simAttendEl.value, 0, 200, 0);
        const planBunk = clampInt(simBunkEl.value, 0, 200, 0);

        let baseAttended = 0;
        let baseTotal = 0;
        let label = "Overall Attendance";

        if (selected === "OVERALL") {
            state.subjects.forEach((s) => {
                baseAttended += s.attended;
                baseTotal += s.total;
            });
        } else {
            const sub = state.subjects.find((s) => s.id === selected);
            if (!sub) return;
            baseAttended = sub.attended;
            baseTotal = sub.total;
            label = sub.name;
        }

        const simAttended = baseAttended + planAttend;
        const simTotal = baseTotal + planAttend + planBunk;
        const before = analyzeAttendance(baseAttended, baseTotal, state.targetPct);
        const after = analyzeAttendance(simAttended, simTotal, state.targetPct);

        const color = after.status === "danger" ? "#dc2626" : after.status === "warn" ? "#d97706" : "#16a34a";

        simResultEl.innerHTML = `
            <div><strong>${escapeHTML(label)}:</strong> ${escapeHTML(before.pctDisplay)} → <strong style="color: ${color}; font-size: 16px;">${escapeHTML(after.pctDisplay)}</strong> (${simAttended} / ${simTotal})</div>
            <div style="margin-top: 4px; color: #475569;">${escapeHTML(after.verdict)}</div>
        `;
    }

    // --- Modal Controls ---
    function showFormError(msg) {
        subjectFormErrorEl.textContent = msg;
        subjectFormErrorEl.classList.add("visible");
    }

    function clearFormError() {
        subjectFormErrorEl.textContent = "";
        subjectFormErrorEl.classList.remove("visible");
    }

    function openAddModal() {
        clearFormError();
        editSubjectIdEl.value = "";
        subjectModalTitle.textContent = "➕ Add Subject";
        subjectForm.reset();
        subAttendedEl.value = "0";
        subTotalEl.value = "0";
        subjectModal.classList.add("open");
        subNameEl.focus();
    }

    function openEditModal(subjectId) {
        const sub = state.subjects.find((s) => s.id === subjectId);
        if (!sub) return;

        clearFormError();
        editSubjectIdEl.value = sub.id;
        subjectModalTitle.textContent = "✏️ Edit Subject Counts";
        subNameEl.value = sub.name;
        subTypeEl.value = sub.type;
        subAttendedEl.value = String(sub.attended);
        subTotalEl.value = String(sub.total);
        subjectModal.classList.add("open");
        subNameEl.focus();
    }

    function closeModal() {
        subjectModal.classList.remove("open");
        clearFormError();
    }

    // --- Event Listeners ---
    openAddSubjectBtn.addEventListener("click", openAddModal);
    closeSubjectModalBtn.addEventListener("click", closeModal);
    subjectModal.addEventListener("click", (e) => {
        if (e.target === subjectModal) closeModal();
    });
    document.addEventListener("keydown", (e) => {
        if (e.key === "Escape" && subjectModal.classList.contains("open")) closeModal();
    });

    targetPctSelect.addEventListener("change", () => {
        pushUndoSnapshot();
        state.targetPct = clampInt(targetPctSelect.value, 50, 99, 75);
        saveState();
        renderAll();
        showToast(`Target updated to ${state.targetPct}%`, "info");
    });

    sortSubjectsEl.addEventListener("change", renderSubjects);

    [simSubjectEl, simAttendEl, simBunkEl].forEach((el) => {
        el.addEventListener("input", renderSimulation);
        el.addEventListener("change", renderSimulation);
    });

    // Save / Edit Subject Form
    subjectForm.addEventListener("submit", (e) => {
        e.preventDefault();
        clearFormError();

        const editId = editSubjectIdEl.value.trim();
        const name = subNameEl.value.trim();
        const type = subTypeEl.value;
        const attended = Number(subAttendedEl.value);
        const total = Number(subTotalEl.value);

        if (name.length < 2) {
            return showFormError("Please enter a valid subject name (at least 2 characters).");
        }
        if (!Number.isInteger(attended) || attended < 0 || !Number.isInteger(total) || total < 0) {
            return showFormError("Attended and Total classes must be non-negative whole numbers.");
        }
        if (attended > total) {
            return showFormError("Classes Attended cannot be greater than Total Classes Conducted.");
        }

        pushUndoSnapshot();

        if (editId) {
            const target = state.subjects.find((s) => s.id === editId);
            if (target) {
                target.name = name;
                target.type = type;
                target.attended = attended;
                target.total = total;
            }
            showToast("Subject updated!", "success");
        } else {
            state.subjects.push({
                id: generateId(),
                name,
                type,
                attended,
                total
            });
            showToast(`Added "${name}"!`, "success");
        }

        saveState();
        closeModal();
        renderAll();
    });

    // Delegated Subject Card Actions
    subjectsGrid.addEventListener("click", (e) => {
        const btn = e.target.closest("button[data-action]");
        if (!btn) return;

        const action = btn.dataset.action;
        const id = btn.dataset.id;
        const sub = state.subjects.find((s) => s.id === id);
        if (!sub) return;

        if (action === "present") {
            pushUndoSnapshot();
            sub.attended += 1;
            sub.total += 1;
            saveState();
            renderAll();
            showToast(`Marked Present in ${sub.name}`, "success");
        } else if (action === "absent") {
            pushUndoSnapshot();
            sub.total += 1;
            saveState();
            renderAll();
            showToast(`Marked Absent in ${sub.name}`, "info");
        } else if (action === "edit") {
            openEditModal(id);
        } else if (action === "delete") {
            if (!confirm(`Delete "${sub.name}" from your attendance tracker?`)) return;
            pushUndoSnapshot();
            state.subjects = state.subjects.filter((s) => s.id !== id);
            saveState();
            renderAll();
            showToast(`Deleted "${sub.name}"`, "info");
        }
    });

    // Undo Action
    undoBtn.addEventListener("click", () => {
        if (undoStack.length === 0) return;
        state = undoStack.pop();
        saveState();
        renderAll();
        showToast("Last action undone!", "info");
    });

    // Quick Add Engineering Preset
    loadPresetBtn.addEventListener("click", () => {
        if (state.subjects.length > 0 && !confirm("Add 4 starter engineering subjects to your existing list?")) {
            return;
        }
        pushUndoSnapshot();
        ENGINEERING_PRESET.forEach((p) => {
            state.subjects.push({
                id: generateId(),
                name: p.name,
                type: p.type,
                attended: p.attended,
                total: p.total
            });
        });
        saveState();
        renderAll();
        showToast("Starter subjects added! Tap Edit to rename them.", "success");
    });

    // Share Attendance Summary (Viral Growth Hook)
    shareStatusBtn.addEventListener("click", async () => {
        const totals = state.subjects.reduce(
            (acc, s) => ({ attended: acc.attended + s.attended, total: acc.total + s.total }),
            { attended: 0, total: 0 }
        );
        const analysis = analyzeAttendance(totals.attended, totals.total, state.targetPct);
        const shareText = totals.total > 0
            ? `📊 My Attendance: ${analysis.pctDisplay} (${totals.attended}/${totals.total})\n${analysis.verdict}\nCheck how many lectures you can safely bunk 👉 https://campussocial.in/attendance.html`
            : `📊 Track daily college attendance & calculate safe bunks offline 👉 https://campussocial.in/attendance.html`;

        if (navigator.share) {
            try {
                await navigator.share({ title: "CampusSocial Bunk Calculator", text: shareText });
                return;
            } catch (err) {
                if (err && err.name === "AbortError") return;
            }
        }

        try {
            await navigator.clipboard.writeText(shareText);
            showToast("Attendance summary copied! Paste in WhatsApp group.", "success");
        } catch {
            prompt("Copy to share:", shareText);
        }
    });

    // Export Backup JSON
    exportBtn.addEventListener("click", () => {
        const blob = new Blob([JSON.stringify(state, null, 2)], { type: "application/json" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `campussocial-attendance-${new Date().toISOString().slice(0, 10)}.json`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
        showToast("Backup JSON downloaded!", "success");
    });

    // Import Backup JSON
    importBtn.addEventListener("click", () => importFileInput.click());
    importFileInput.addEventListener("change", (e) => {
        const file = e.target.files && e.target.files[0];
        if (!file) return;

        const reader = new FileReader();
        reader.onload = () => {
            try {
                const parsed = JSON.parse(String(reader.result || "{}"));
                if (!Array.isArray(parsed.subjects)) {
                    throw new Error("Invalid backup file format.");
                }
                pushUndoSnapshot();
                localStorage.setItem(STORAGE_KEY, JSON.stringify(parsed));
                state = loadState();
                saveState();
                renderAll();
                showToast("Backup restored successfully!", "success");
            } catch (err) {
                showToast(err.message || "Could not read backup file.", "error");
            } finally {
                importFileInput.value = "";
            }
        };
        reader.readAsText(file);
    });

    // Reset Semester
    resetAllBtn.addEventListener("click", () => {
        if (state.subjects.length === 0) return;
        if (!confirm("Clear all subjects and attendance counts for a new semester?")) return;
        pushUndoSnapshot();
        state = structuredCloneFallback(DEFAULT_STATE);
        saveState();
        renderAll();
        showToast("Semester reset! (Tap Undo if accidental)", "info");
    });

    // Initial Boot
    renderAll();
})();