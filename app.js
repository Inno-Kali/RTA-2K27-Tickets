(function () {
      const STORAGE_KEY = "rta_2k27_verifier_state_v1";

      // Generate default fallback dataset: RTA-2K27-001 through RTA-2K27-030
      function buildDefaultTickets() {
        const list = [];
        for (let i = 1; i <= 30; i++) {
          const num = String(i).padStart(3, "0");
          list.push({
            serial: `RTA-2K27-${num}`,
            uid: "",
            status: "pending", // "pending" | "checked"
            checkedInAt: null
          });
        }
        return list;
      }

      // Application state
      let state = {
        source: "default", // "default" | "csv"
        sourceName: "Default List",
        tickets: buildDefaultTickets(),
        invalidScans: 0,
        recentScans: [],
        muted: false
      };

      let currentFilter = "all";
      let searchQuery = "";
      let html5QrCode = null;
      let isScanning = false;
      let lastDecodedText = "";
      let lastDecodedAt = 0;

      // DOM elements
      const el = {
        dbIndicator: document.getElementById("dbIndicator"),
        dbIndicatorText: document.getElementById("dbIndicatorText"),
        muteToggleBtn: document.getElementById("muteToggleBtn"),
        muteIcon: document.getElementById("muteIcon"),
        muteLabel: document.getElementById("muteLabel"),
        statusBanner: document.getElementById("statusBanner"),
        bannerIcon: document.getElementById("bannerIcon"),
        bannerTitle: document.getElementById("bannerTitle"),
        bannerMeta: document.getElementById("bannerMeta"),
        bannerClose: document.getElementById("bannerClose"),
        scannerPlaceholder: document.getElementById("scannerPlaceholder"),
        cameraSelect: document.getElementById("cameraSelect"),
        startScanBtn: document.getElementById("startScanBtn"),
        stopScanBtn: document.getElementById("stopScanBtn"),
        qrImageInput: document.getElementById("qrImageInput"),
        manualForm: document.getElementById("manualForm"),
        manualInput: document.getElementById("manualInput"),
        csvDropzone: document.getElementById("csvDropzone"),
        csvFileInput: document.getElementById("csvFileInput"),
        statTotal: document.getElementById("statTotal"),
        statChecked: document.getElementById("statChecked"),
        statRemaining: document.getElementById("statRemaining"),
        statInvalid: document.getElementById("statInvalid"),
        recentList: document.getElementById("recentList"),
        resetBtn: document.getElementById("resetBtn"),
        exportCsvBtn: document.getElementById("exportCsvBtn"),
        ticketTableBody: document.getElementById("ticketTableBody"),
        searchInput: document.getElementById("searchInput"),
        filterBtns: document.querySelectorAll(".filter-btn"),
        resetModal: document.getElementById("resetModal"),
        cancelResetBtn: document.getElementById("cancelResetBtn"),
        confirmResetBtn: document.getElementById("confirmResetBtn"),
        toast: document.getElementById("toast")
      };

      // Load state from localStorage
      function loadState() {
        try {
          const saved = localStorage.getItem(STORAGE_KEY);
          if (saved) {
            const parsed = JSON.parse(saved);
            if (Array.isArray(parsed.tickets) && parsed.tickets.length > 0) {
              state = Object.assign(state, parsed);
            }
          }
        } catch (err) {
          console.warn("Could not load state from localStorage:", err);
        }
      }

      function saveState() {
        try {
          localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
        } catch (err) {
          console.warn("Could not save state to localStorage:", err);
        }
      }

      // Toast helper
      let toastTimer;
      function showToast(msg) {
        el.toast.textContent = msg;
        el.toast.classList.add("show");
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => el.toast.classList.remove("show"), 2400);
      }

      // Copy text helper using execCommand fallback for iframe compatibility
      function copyText(text) {
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        try {
          document.execCommand("copy");
          showToast("Copied to clipboard");
        } catch (e) {
          showToast("Copy failed");
        }
        document.body.removeChild(ta);
      }

      // Web Audio API feedback beeps
      function playBeep(type) {
        if (state.muted) return;
        try {
          const AudioCtx = window.AudioContext || window.webkitAudioContext;
          const ctx = new AudioCtx();
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.connect(gain);
          gain.connect(ctx.destination);

          if (type === "valid") {
            osc.type = "sine";
            osc.frequency.setValueAtTime(880, ctx.currentTime);
            osc.frequency.setValueAtTime(1174.66, ctx.currentTime + 0.08);
            gain.gain.setValueAtTime(0.18, ctx.currentTime);
            gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.25);
            osc.start(ctx.currentTime);
            osc.stop(ctx.currentTime + 0.25);
          } else if (type === "already") {
            osc.type = "triangle";
            osc.frequency.setValueAtTime(440, ctx.currentTime);
            gain.gain.setValueAtTime(0.2, ctx.currentTime);
            gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.3);
            osc.start(ctx.currentTime);
            osc.stop(ctx.currentTime + 0.3);
          } else {
            osc.type = "sawtooth";
            osc.frequency.setValueAtTime(220, ctx.currentTime);
            osc.frequency.setValueAtTime(160, ctx.currentTime + 0.12);
            gain.gain.setValueAtTime(0.15, ctx.currentTime);
            gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.32);
            osc.start(ctx.currentTime);
            osc.stop(ctx.currentTime + 0.32);
          }
        } catch (err) {
          // Audio blocked or unsupported
        }
      }

      // Format timestamp
      function formatTime(iso) {
        if (!iso) return "-";
        const d = new Date(iso);
        return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
      }

      // Parse CSV (handles quoted fields cleanly)
      function parseCSVLine(line) {
        const result = [];
        let current = "";
        let inQuotes = false;
        for (let i = 0; i < line.length; i++) {
          const ch = line[i];
          if (ch === '"') {
            if (inQuotes && line[i + 1] === '"') {
              current += '"';
              i++;
            } else {
              inQuotes = !inQuotes;
            }
          } else if (ch === "," && !inQuotes) {
            result.push(current.trim());
            current = "";
          } else {
            current += ch;
          }
        }
        result.push(current.trim());
        return result;
      }

      function importCSVText(csvText, fileName) {
        const lines = csvText.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
        if (lines.length < 2) {
          showToast("CSV appears empty or missing rows.");
          return;
        }

        const headers = parseCSVLine(lines[0]).map(h => h.toLowerCase());
        let serialIdx = headers.findIndex(h => h.includes("serial"));
        let uidIdx = headers.findIndex(h => h.includes("unique") || h.includes("uuid") || h.includes("id"));

        // Fallback to first two columns if headers are non-standard
        if (serialIdx === -1) serialIdx = 0;
        if (uidIdx === -1 && headers.length > 1) uidIdx = 1;

        const newTickets = [];
        for (let i = 1; i < lines.length; i++) {
          const cols = parseCSVLine(lines[i]);
          const serial = (cols[serialIdx] || "").trim();
          const uid = uidIdx !== -1 ? (cols[uidIdx] || "").trim() : "";
          if (!serial && !uid) continue;
          newTickets.push({
            serial: serial || `TICKET-${i}`,
            uid,
            status: "pending",
            checkedInAt: null
          });
        }

        if (newTickets.length === 0) {
          showToast("No valid ticket rows found in CSV.");
          return;
        }

        state.source = "csv";
        state.sourceName = fileName || "Uploaded CSV";
        state.tickets = newTickets;
        state.invalidScans = 0;
        state.recentScans = [];
        saveState();
        renderAll();
        hideBanner();
        showToast(`Loaded ${newTickets.length} tickets from CSV`);
      }

      // Smart Verification Logic
      function verifyCode(rawInput) {
        const value = (rawInput || "").trim();
        if (!value) return;

        let candidateSerial = "";
        let candidateUid = "";

        // 1. Try JSON payload
        if (value.startsWith("{") && value.endsWith("}")) {
          try {
            const obj = JSON.parse(value);
            candidateSerial = String(obj.serial || obj["Serial Number"] || obj.serialNumber || "").trim();
            candidateUid = String(obj.uid || obj.uuid || obj["Unique ID"] || obj.id || "").trim();
          } catch (e) {
            // Not valid JSON, continue
          }
        }

        // 2. Try pipe/colon/comma separated payload (e.g. RTA-2K27-001|uuid)
        if (!candidateSerial && !candidateUid && /[|;,]/.test(value)) {
          const parts = value.split(/[|;,]/).map(p => p.trim()).filter(Boolean);
          if (parts.length >= 2) {
            candidateSerial = parts[0];
            candidateUid = parts[1];
          }
        }

        const upperVal = value.toUpperCase();
        const upperSerial = candidateSerial.toUpperCase();
        const lowerUid = candidateUid.toLowerCase();
        const lowerVal = value.toLowerCase();

        // Match against database
        const ticket = state.tickets.find(t => {
          const tSerial = (t.serial || "").toUpperCase();
          const tUid = (t.uid || "").toLowerCase();

          // Exact combined match
          if (upperSerial && lowerUid) {
            return tSerial === upperSerial && (!tUid || tUid === lowerUid);
          }
          // Exact Serial Number match
          if (tSerial && tSerial === upperVal) return true;
          // Exact Unique ID match
          if (tUid && tUid === lowerVal) return true;
          // Substring match if QR contains both
          if (tSerial && tUid && upperVal.includes(tSerial) && lowerVal.includes(tUid)) return true;
          return false;
        });

        const nowIso = new Date().toISOString();

        if (!ticket) {
          state.invalidScans += 1;
          state.recentScans.unshift({
            code: value,
            result: "invalid",
            time: nowIso
          });
          if (state.recentScans.length > 30) state.recentScans.pop();
          saveState();
          renderAll();
          showBanner(
            "invalid",
            "INVALID",
            "INVALID TICKET",
            `Scanned value not found: ${value}`
          );
          playBeep("invalid");
          return;
        }

        if (ticket.status === "checked") {
          state.recentScans.unshift({
            code: ticket.serial,
            result: "already",
            time: nowIso
          });
          if (state.recentScans.length > 30) state.recentScans.pop();
          saveState();
          renderAll();
          showBanner(
            "already",
            "DUPLICATE",
            "ALREADY CHECKED IN",
            `${ticket.serial}${ticket.uid ? " | ID: " + ticket.uid : ""} - Previously scanned at ${formatTime(ticket.checkedInAt)}`
          );
          playBeep("already");
          return;
        }

        // Valid ticket -> Check in
        ticket.status = "checked";
        ticket.checkedInAt = nowIso;
        state.recentScans.unshift({
          code: ticket.serial,
          result: "valid",
          time: nowIso
        });
        if (state.recentScans.length > 30) state.recentScans.pop();
        saveState();
        renderAll();
        showBanner(
          "valid",
          "VALID",
          "VALID TICKET - CHECKED IN",
          `${ticket.serial}${ticket.uid ? " | ID: " + ticket.uid : ""} | ${formatTime(nowIso)}`
        );
        playBeep("valid");
      }

      function showBanner(type, icon, title, meta) {
        el.statusBanner.className = type;
        el.bannerIcon.textContent = icon;
        el.bannerTitle.textContent = title;
        el.bannerMeta.textContent = meta;
      }

      function hideBanner() {
        el.statusBanner.className = "";
      }

      // Rendering
      function renderAll() {
        // DB indicator
        if (state.source === "csv") {
          el.dbIndicator.className = "db-indicator csv";
          el.dbIndicatorText.textContent = `CSV Loaded (${state.tickets.length} tickets)`;
        } else {
          el.dbIndicator.className = "db-indicator default";
          el.dbIndicatorText.textContent = `Default List (${state.tickets.length} serials)`;
        }

        // Mute button
        el.muteIcon.textContent = state.muted ? "Muted" : "Sound";
        el.muteLabel.textContent = state.muted ? "Muted" : "Sound On";
        el.muteToggleBtn.setAttribute("aria-pressed", String(state.muted));

        // Stats
        const total = state.tickets.length;
        const checked = state.tickets.filter(t => t.status === "checked").length;
        el.statTotal.textContent = total;
        el.statChecked.textContent = checked;
        el.statRemaining.textContent = total - checked;
        el.statInvalid.textContent = state.invalidScans;

        // Recent scans
        if (state.recentScans.length === 0) {
          el.recentList.innerHTML = `<div class="empty-state">No scans recorded yet.</div>`;
        } else {
          el.recentList.innerHTML = state.recentScans.slice(0, 12).map(s => {
            const cls = s.result === "valid" ? "checked-in" : s.result === "already" ? "already" : "invalid";
            const label = s.result === "valid" ? "Valid" : s.result === "already" ? "Duplicate" : "Invalid";
            return `
              <div class="recent-item">
                <span class="code mono" title="${escapeHtml(s.code)}">${escapeHtml(s.code)}</span>
                <span class="recent-meta">
                  <span class="recent-time">${formatTime(s.time)}</span>
                  <span class="badge ${cls}">${label}</span>
                </span>
              </div>
            `;
          }).join("");
        }

        // Filtered table
        const q = searchQuery.trim().toLowerCase();
        const filtered = state.tickets.filter(t => {
          if (currentFilter === "pending" && t.status !== "pending") return false;
          if (currentFilter === "checked" && t.status !== "checked") return false;
          if (!q) return true;
          return (t.serial || "").toLowerCase().includes(q) || (t.uid || "").toLowerCase().includes(q);
        });

        if (filtered.length === 0) {
          el.ticketTableBody.innerHTML = `<tr><td colspan="5" class="table-empty">No tickets match your filter.</td></tr>`;
        } else {
          el.ticketTableBody.innerHTML = filtered.map((t, idx) => {
            const uidDisplay = t.uid
              ? `<span class="mono" title="${escapeHtml(t.uid)}">${escapeHtml(t.uid.length > 14 ? t.uid.slice(0, 13) + "..." : t.uid)}</span>
                 <button class="copy-btn" data-copy="${escapeHtml(t.uid)}" type="button">Copy</button>`
              : `<span class="table-muted">- (Default list)</span>`;
            const badge = t.status === "checked"
              ? `<span class="badge checked-in">Checked In</span>`
              : `<span class="badge pending">Pending</span>`;
            return `
              <tr>
                <td class="table-index">${idx + 1}</td>
                <td class="mono table-serial">${escapeHtml(t.serial)}</td>
                <td>${uidDisplay}</td>
                <td>${badge}</td>
                <td class="table-checked-time">${formatTime(t.checkedInAt)}</td>
              </tr>
            `;
          }).join("");
        }
      }

      function escapeHtml(str) {
        return String(str || "")
          .replace(/&/g, "&amp;")
          .replace(/</g, "&lt;")
          .replace(/>/g, "&gt;")
          .replace(/"/g, "&quot;");
      }

      // Export Report CSV
      function exportReport() {
        const header = "Serial Number,Unique ID,Status,Check-in Time";
        const rows = state.tickets.map(t => {
          const serial = `"${(t.serial || "").replace(/"/g, '""')}"`;
          const uid = `"${(t.uid || "").replace(/"/g, '""')}"`;
          const status = t.status === "checked" ? "Checked In" : "Pending";
          const time = t.checkedInAt ? `"${new Date(t.checkedInAt).toLocaleString()}"` : "";
          return `${serial},${uid},${status},${time}`;
        });
        const csvContent = [header, ...rows].join("\n");
        const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `RTA-2K27_checkin_report_${new Date().toISOString().slice(0, 10)}.csv`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
        showToast("Check-in report downloaded");
      }

      // Camera QR Scanner (html5-qrcode)
      async function populateCameras() {
        if (typeof Html5Qrcode === "undefined") return;
        try {
          const cameras = await Html5Qrcode.getCameras();
          if (!cameras || cameras.length === 0) return;
          el.cameraSelect.innerHTML = `<option value="">Auto (Rear Camera preferred)</option>`;
          cameras.forEach((cam, i) => {
            const opt = document.createElement("option");
            opt.value = cam.id;
            opt.textContent = cam.label || `Camera ${i + 1}`;
            el.cameraSelect.appendChild(opt);
          });
        } catch (err) {
          // Permissions not yet granted
        }
      }

      function onScanSuccess(decodedText) {
        const now = Date.now();
        // 2.2s cooldown for the exact same QR code to avoid rapid duplicate triggers
        if (decodedText === lastDecodedText && now - lastDecodedAt < 2200) {
          return;
        }
        lastDecodedText = decodedText;
        lastDecodedAt = now;
        verifyCode(decodedText);
      }

      async function startScanner() {
        if (isScanning) return;
        if (typeof Html5Qrcode === "undefined") {
          showToast("Scanner library failed to load. Check your connection.");
          return;
        }

        if (!html5QrCode) {
          html5QrCode = new Html5Qrcode("reader");
        }

        const selectedCamId = el.cameraSelect.value;
        const config = { fps: 10, qrbox: { width: 220, height: 220 }, aspectRatio: 1.0 };

        el.startScanBtn.disabled = true;
        el.scannerPlaceholder.style.display = "none";

        try {
          await html5QrCode.start(
            selectedCamId || { facingMode: "environment" },
            config,
            onScanSuccess,
            () => {}
          );
          isScanning = true;
          el.stopScanBtn.disabled = false;
          populateCameras();
        } catch (err) {
          el.startScanBtn.disabled = false;
          el.scannerPlaceholder.style.display = "flex";
          showToast("Could not access camera. Allow permissions or use Scan Image.");
        }
      }

      async function stopScanner() {
        if (!html5QrCode || !isScanning) return;
        try {
          await html5QrCode.stop();
        } catch (e) {
          // ignore
        }
        isScanning = false;
        el.startScanBtn.disabled = false;
        el.stopScanBtn.disabled = true;
        el.scannerPlaceholder.style.display = "flex";
      }

      // Event Listeners
      el.startScanBtn.addEventListener("click", startScanner);
      el.stopScanBtn.addEventListener("click", stopScanner);
      el.bannerClose.addEventListener("click", hideBanner);

      el.muteToggleBtn.addEventListener("click", () => {
        state.muted = !state.muted;
        saveState();
        renderAll();
      });

      el.manualForm.addEventListener("submit", (e) => {
        e.preventDefault();
        verifyCode(el.manualInput.value);
        el.manualInput.value = "";
        el.manualInput.focus();
      });

      // Scan QR from uploaded image file
      el.qrImageInput.addEventListener("change", async (e) => {
        const file = e.target.files && e.target.files[0];
        if (!file) return;
        if (typeof Html5Qrcode === "undefined") {
          showToast("Scanner library unavailable.");
          return;
        }
        if (isScanning) await stopScanner();
        if (!html5QrCode) {
          html5QrCode = new Html5Qrcode("reader");
        }
        try {
          const decoded = await html5QrCode.scanFile(file, true);
          verifyCode(decoded);
        } catch (err) {
          showToast("No QR code found in that image.");
          playBeep("invalid");
        }
        el.qrImageInput.value = "";
      });

      // CSV Upload (click & drag-drop)
      el.csvDropzone.addEventListener("click", () => el.csvFileInput.click());
      el.csvDropzone.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          el.csvFileInput.click();
        }
      });

      el.csvFileInput.addEventListener("change", (e) => {
        const file = e.target.files && e.target.files[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = (ev) => importCSVText(String(ev.target.result || ""), file.name);
        reader.readAsText(file);
        el.csvFileInput.value = "";
      });

      el.csvDropzone.addEventListener("dragover", (e) => {
        e.preventDefault();
        el.csvDropzone.classList.add("dragover");
      });

      el.csvDropzone.addEventListener("dragleave", () => {
        el.csvDropzone.classList.remove("dragover");
      });

      el.csvDropzone.addEventListener("drop", (e) => {
        e.preventDefault();
        el.csvDropzone.classList.remove("dragover");
        const file = e.dataTransfer.files && e.dataTransfer.files[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = (ev) => importCSVText(String(ev.target.result || ""), file.name);
        reader.readAsText(file);
      });

      // Filters & Search
      el.filterBtns.forEach(btn => {
        btn.addEventListener("click", () => {
          el.filterBtns.forEach(b => b.classList.remove("active"));
          btn.classList.add("active");
          currentFilter = btn.dataset.filter;
          renderAll();
        });
      });

      el.searchInput.addEventListener("input", (e) => {
        searchQuery = e.target.value;
        renderAll();
      });

      // Copy UUID button delegation
      el.ticketTableBody.addEventListener("click", (e) => {
        const btn = e.target.closest(".copy-btn");
        if (btn && btn.dataset.copy) {
          copyText(btn.dataset.copy);
        }
      });

      // Export & Reset
      el.exportCsvBtn.addEventListener("click", exportReport);
      el.resetBtn.addEventListener("click", () => el.resetModal.classList.add("open"));
      el.cancelResetBtn.addEventListener("click", () => el.resetModal.classList.remove("open"));
      el.confirmResetBtn.addEventListener("click", () => {
        state.tickets.forEach(t => {
          t.status = "pending";
          t.checkedInAt = null;
        });
        state.invalidScans = 0;
        state.recentScans = [];
        saveState();
        renderAll();
        hideBanner();
        el.resetModal.classList.remove("open");
        showToast("All check-ins have been reset");
      });

      // Close modal on backdrop click
      el.resetModal.addEventListener("click", (e) => {
        if (e.target === el.resetModal) el.resetModal.classList.remove("open");
      });

      // Initialize app
      const brandLogo = document.querySelector(".brand-logo");
      if (brandLogo) {
        brandLogo.addEventListener("error", () => {
          brandLogo.onerror = null;
          brandLogo.src = "https://placehold.co/120x120/000000/fbbf24?text=RTA+2K27";
        });
      }

      loadState();
      renderAll();
      populateCameras();
    })();
  
