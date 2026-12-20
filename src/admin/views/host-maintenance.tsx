import { html } from "hono/html";
import { Layout } from "./layout";

export function HostMaintenancePage() {
  return (
    <Layout title="Host Maintenance" currentPath="/host-maintenance">
      <div>
        <div class="mb-4">
          <h2>Host Maintenance</h2>
          <p class="text-sm text-muted">
            Host disk maintenance across the entire Docker daemon: automatic dangling image and build cache cleanup,
            plus manually selected unused images from all projects. Automatic cleanup targets only dangling images.
          </p>
        </div>
        <div class="card retention-card" style="max-width:720px;">
          <h3 class="retention-info-title">Host storage</h3>
          <div id="storage-detail" class="text-sm text-muted">Loading host storage…</div>
        </div>
        <div class="card retention-card" style="max-width:720px;">
          <h3 class="retention-title">
            Automatic maintenance
            <details class="retention-disclosure">
              <summary class="retention-disclosure__trigger" aria-label="About automatic maintenance">i</summary>
              <div class="retention-disclosure__content">When enabled, the daily check uses the current image list to remove eligible dangling image IDs, protecting IDs referenced by running or stopped containers and IDs with protected aliases. It also prunes dangling build cache subject to the keep limit. It does not globally prune tagged images or volumes.</div>
            </details>
          </h3>
          <p class="text-sm text-muted">The keep count applies to unused ai-engkit image IDs across its current and legacy repositories, after excluding images already in use or protected. It does not retain versions for every project.</p>
          <label class="flex items-center gap-2 retention-field" style="cursor:pointer;">
            <input id="hm-enabled" type="checkbox" />
            <span>Enable automatic safe cleanup</span>
          </label>
          <label class="flex items-center gap-2 retention-field">
            <span class="retention-label">Daily run time (server time)</span>
            <input id="hm-dailyRunAt" type="time" step="60" style="max-width:140px;" />
          </label>
          <label class="flex items-center gap-2 retention-field">
            <span class="retention-label">Build cache keep (GB)</span>
            <input id="hm-builderKeep" type="number" min="1" max="100" step="1" style="max-width:120px;" />
          </label>
          <label class="flex items-center gap-2 retention-field">
            <span class="retention-label">Keep newest unused ai-engkit images</span>
            <input id="hm-keepVersions" type="number" min="1" max="10" step="1" style="max-width:120px;" />
          </label>
          <label class="flex items-center gap-2 retention-field">
            <span class="retention-label">Warn below free (GB)</span>
            <input id="hm-warnGb" type="number" min="1" max="1024" step="1" style="max-width:120px;" />
          </label>
          <label class="flex items-center gap-2 retention-field">
            <span class="retention-label">Critical below free (GB)</span>
            <input id="hm-critGb" type="number" min="1" max="1024" step="1" style="max-width:120px;" />
          </label>
          <label class="flex items-center gap-2 retention-field">
            <span class="retention-label">Protected tags (comma separated)</span>
            <input id="hm-protected" type="text" style="max-width:320px;" placeholder="postgres:16-alpine" />
          </label>
          <div class="flex items-center gap-2 retention-actions">
            <button id="save-hm" type="button" onclick="saveHostPolicy()">Save policy</button>
            <span id="hm-status" class="text-sm text-muted" role="status" />
          </div>
        </div>
        <div class="card retention-card" style="max-width:720px;">
          <h3 class="retention-info-title">Scheduler status</h3>
          <div id="sched-detail" class="text-sm text-muted">Loading scheduler status…</div>
        </div>
        <div class="card retention-card" style="max-width:720px;">
          <h3 class="retention-info-title">Run safe cleanup now</h3>
          <p class="text-sm text-muted">Dangling cleanup uses the current daemon image list and removes only eligible image IDs; it is not a global prune. Images referenced by running or stopped containers, and IDs with protected aliases, are skipped. Checks and deletion are not atomic: avoid tagging images during cleanup.</p>
          <p id="plan-detail" class="text-sm text-muted" style="overflow-wrap:anywhere;">Loading cleanup plan…</p>
          <label class="flex items-center gap-2 retention-field" style="cursor:pointer;flex-wrap:wrap;min-width:0;">
            <input id="run-confirm" type="checkbox" />
            <span class="text-sm" style="overflow-wrap:anywhere;">I understand this removes eligible dangling IDs from the current list and prunes dangling build cache subject to the keep limit</span>
          </label>
          <div class="flex items-center gap-2 retention-actions" style="flex-wrap:wrap;min-width:0;">
            <button id="run-safe" type="button" onclick="runSafeCleanup()">Run safe cleanup now</button>
            <span id="run-status" class="text-sm text-muted" role="status" style="overflow-wrap:anywhere;min-width:0;" />
          </div>
          <div id="run-progress" class="text-sm" style="display:none; margin-top:16px; min-width:0; overflow-wrap:anywhere;"></div>
        </div>
        <div class="card retention-card" style="max-width:720px;">
          <h3 class="retention-info-title">Advanced: manage unused images</h3>
          <p class="text-sm text-muted">Images belong to the entire Docker daemon and may include project images. Images referenced by any running or stopped container and protected tags are excluded. Multi-tagged images are excluded because safe deletion by ID would conflict. Deleting images can remove rollback options and require a rebuild or download; image size is not guaranteed actual reclaimed space.</p>
          <div class="flex items-center gap-2 retention-actions">
            <button id="versioned-select-all" type="button" onclick="setAllVersioned(true)">Select all</button>
            <button id="versioned-select-none" type="button" onclick="setAllVersioned(false)">Clear selection</button>
          </div>
          <div id="versioned-detail" class="text-sm text-muted" style="overflow-wrap:anywhere;">Loading version list…</div>
          <div id="versioned-skipped" class="text-sm text-muted" style="overflow-wrap:anywhere;"></div>
          <label class="flex items-center gap-2 retention-field" style="cursor:pointer;flex-wrap:wrap;min-width:0;">
            <input id="versioned-confirm" type="checkbox" />
            <span class="text-sm" style="overflow-wrap:anywhere;">I understand the selected images will be deleted and may be needed for projects or rollback</span>
          </label>
          <div class="flex items-center gap-2 retention-actions" style="flex-wrap:wrap;min-width:0;">
            <button id="run-versioned" type="button" onclick="runVersionedPrune()">Delete selected images</button>
            <span id="versioned-status" class="text-sm text-muted" role="status" style="overflow-wrap:anywhere;min-width:0;" />
          </div>
        </div>
        <script>{html`
          var planCache = null;
          var selectedVersioned = new Set();
          function fmtBytes(n) {
            if (typeof n !== "number" || !Number.isFinite(n) || n < 0) return "—";
            if (n < 1024) return n.toLocaleString("en-US") + " B";
            if (n < 1024 * 1024) return (n / 1024).toFixed(1) + " KB";
            if (n < 1024 * 1024 * 1024) return (n / (1024 * 1024)).toFixed(1) + " MB";
            return (n / (1024 * 1024 * 1024)).toFixed(2) + " GB";
          }
          function fmtDelta(n) {
            if (typeof n !== "number" || !Number.isFinite(n)) return "—";
            return (n < 0 ? "−" : "+") + fmtBytes(Math.abs(n));
          }
          function esc(s) {
            return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
          }
          async function loadStatus() {
            var el = document.getElementById("storage-detail");
            try {
              var res = await fetch("/api/admin/host-maintenance/status");
              var data = await res.json();
              if (!res.ok) throw new Error(data.error || "failed");
              var root = (data.storage && data.storage.root) || {};
              var docker = (data.storage && data.storage.docker) || {};
              var pills = { ok: "✓", warn: "⚠", crit: "⛔", unknown: "?" };
              var wm = data.watermark || "unknown";
              var html = "<div>Root free: <strong>" + esc(fmtBytes(root.availBytes)) + "</strong> " +
                (pills[wm] || "?") + " (warn &lt; " + esc(String(data.watermarkGb.warn)) +
                "GB, crit &lt; " + esc(String(data.watermarkGb.crit)) + "GB)</div>";
              if (data.storage && data.storage.collectionComplete === false) {
                html += "<div>Docker image/container inventory incomplete: " +
                  esc((data.storage.collectionErrors || []).join("; ") || "unknown error") + ". Image cleanup is unavailable.</div>";
              }
              if (docker.images) {
                html += "<div>Images: " + esc(String(docker.images.total)) + " total, " +
                  esc(fmtBytes(docker.images.reclaimableBytesApprox)) + " reclaimable (approx)</div>";
              }
              if (docker.buildCache) {
                html += "<div>Build cache: " + esc(fmtBytes(docker.buildCache.sizeBytesApprox)) +
                  ", " + esc(fmtBytes(docker.buildCache.reclaimableBytesApprox)) + " reclaimable (approx)</div>";
              }
              if (docker.volumes) {
                html += "<div>Volumes: " + esc(String(docker.volumes.total)) + " total, " +
                  esc(fmtBytes(docker.volumes.reclaimableBytesApprox)) + " reclaimable (manual review only)</div>";
              }
              var m = data.maintenance || {};
              html += "<div>Last run: " + esc(m.lastRunAt || "never") +
                (m.lastFreedBytes !== null && m.lastFreedBytes !== undefined ? " (observed change in free space: " + esc(fmtDelta(m.lastFreedBytes)) + "; other activity may affect it)" : "") + "</div>";
              el.innerHTML = html;
            } catch (e) {
              el.textContent = "Failed to load host storage: " + (e && e.message ? e.message : e);
            }
          }
          async function loadPolicy() {
            try {
              var res = await fetch("/api/admin/host-maintenance/policy");
              var data = await res.json();
              if (!res.ok) throw new Error(data.error || "failed");
              document.getElementById("hm-enabled").checked = !!data.enabled;
              document.getElementById("hm-dailyRunAt").value = data.dailyRunAt || "";
              document.getElementById("hm-builderKeep").value = data.builderKeepStorageGb;
              document.getElementById("hm-keepVersions").value = data.keepAiEngkitVersions;
              document.getElementById("hm-warnGb").value = data.watermarkWarnGb;
              document.getElementById("hm-critGb").value = data.watermarkCritGb;
              document.getElementById("hm-protected").value = (data.protectedTags || []).join(", ");
            } catch (e) {
              document.getElementById("hm-status").textContent = "Failed to load policy";
            }
          }
          async function saveHostPolicy() {
            var st = document.getElementById("hm-status");
            st.textContent = "Saving…";
            var protectedTags = document.getElementById("hm-protected").value.split(",").map(function (s) { return s.trim(); }).filter(Boolean);
            var body = {
              enabled: document.getElementById("hm-enabled").checked,
              dailyRunAt: document.getElementById("hm-dailyRunAt").value,
              builderKeepStorageGb: Number(document.getElementById("hm-builderKeep").value),
              keepAiEngkitVersions: Number(document.getElementById("hm-keepVersions").value),
              watermarkWarnGb: Number(document.getElementById("hm-warnGb").value),
              watermarkCritGb: Number(document.getElementById("hm-critGb").value),
              protectedTags: protectedTags,
            };
            try {
              var res = await fetch("/api/admin/host-maintenance/policy", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
              var data = await res.json();
              st.textContent = res.ok ? "Saved." : ("Error: " + (data.error || res.status));
            } catch (e) {
              st.textContent = "Error: " + (e && e.message ? e.message : e);
            }
          }
          async function loadPlan() {
            var planEl = document.getElementById("plan-detail");
            var verEl = document.getElementById("versioned-detail");
            planCache = null;
            selectedVersioned.clear();
            document.getElementById("versioned-confirm").checked = false;
            document.getElementById("versioned-skipped").replaceChildren();
            try {
              var res = await fetch("/api/admin/host-maintenance/plan");
              var plan = await res.json();
              if (!res.ok) throw new Error((plan.error || "failed") + (plan.detail ? ": " + plan.detail : ""));
              if (!Array.isArray(plan.versioned) || !Array.isArray(plan.dangling) || !plan.builder) throw new Error("Invalid cleanup plan");
              if (plan.unavailable || plan.error) throw new Error(plan.error || "Cleanup plan unavailable");
              var parts = [];
              parts.push("Dangling images: " + plan.dangling.length);
              parts.push("Docker-reported build cache reclaimable: " + fmtBytes(plan.builder.estimatedReclaimBytesApprox) + " (approx; actual cleanup may reclaim less)");
              parts.push("Actual image reclaim is unknown because layers may be shared");
              planEl.textContent = parts.join(" · ");
              verEl.replaceChildren();
              verEl.appendChild(document.createTextNode(plan.versioned.length ? "Select images to delete (none selected by default):" : "No unused tagged images are available to delete."));
              plan.versioned.forEach(function (image, index) {
                var label = document.createElement("label");
                label.className = "flex items-center gap-2 retention-field";
                var box = document.createElement("input");
                box.type = "checkbox";
                box.dataset.imageIndex = String(index);
                box.addEventListener("change", function () {
                  if (box.checked) selectedVersioned.add(index); else selectedVersioned.delete(index);
                });
                var text = document.createElement("span");
                text.textContent = image.ref + " (" + fmtBytes(image.sizeBytesApprox) + " image size, approximate)";
                label.append(box, text);
                verEl.appendChild(label);
              });
              var skipped = document.getElementById("versioned-skipped");
              skipped.replaceChildren();
              (plan.skippedProtected || []).forEach(function (item) {
                var row = document.createElement("div");
                row.textContent = "Excluded: " + item.ref + " — " + item.reason;
                skipped.appendChild(row);
              });
              planCache = plan;
            } catch (e) {
              planEl.textContent = "Failed to load plan: " + (e && e.message ? e.message : e);
              verEl.textContent = "";
            }
          }
          function setAllVersioned(checked) {
            document.querySelectorAll("#versioned-detail input[type=checkbox]").forEach(function (box) {
              box.checked = checked;
              var index = Number(box.dataset.imageIndex);
              if (checked) selectedVersioned.add(index); else selectedVersioned.delete(index);
            });
          }
          async function loadSchedule() {
            var el = document.getElementById("sched-detail");
            try {
              var res = await fetch("/api/admin/host-maintenance/schedule");
              var data = await res.json();
              if (!res.ok) throw new Error(data.error || "failed");
              el.textContent = "Started: " + data.isStarted + " · Last run: " + (data.lastRunAt || "never") +
                " · Last skip: " + (data.lastSkipReason || "—") + " · Next: " + (data.nextEvaluationAt || "—");
            } catch (e) {
              el.textContent = "Failed to load scheduler status";
            }
          }
          function watchLog(progressEl) {
            try {
              var es = new EventSource("/api/admin/host-maintenance/log");
              var currentRun = false;
              var refreshTimer = null;
              es.onmessage = function (ev) {
                try {
                  var data = JSON.parse(ev.data);
                  if (data.tier === "all" && /^cleanup started/.test(data.message || "")) {
                    currentRun = true;
                    if (refreshTimer !== null) clearTimeout(refreshTimer);
                    progressEl.replaceChildren();
                  }
                  var div = document.createElement("div");
                  div.textContent = (data.at || "") + " [" + (data.tier || "") + "] " + (data.message || "");
                  progressEl.appendChild(div);
                  if (currentRun && data.tier === "all" && /^cleanup (done|finished)/.test(data.message || "")) {
                    refreshTimer = setTimeout(function () { es.close(); loadStatus(); loadPlan(); loadSchedule(); }, 1200);
                  }
                } catch (_) {}
              };
              es.onerror = function () { es.close(); };
            } catch (_) {}
          }
          async function runSafeCleanup() {
            var st = document.getElementById("run-status");
            var progress = document.getElementById("run-progress");
            if (!document.getElementById("run-confirm").checked) { st.textContent = "Please confirm first."; return; }
            st.textContent = "Starting…";
            progress.style.display = "block";
            progress.innerHTML = "";
            try {
              var res = await fetch("/api/admin/host-maintenance/run", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ tiers: ["dangling", "builder"] }) });
              var data = await res.json();
              if (!res.ok) { st.textContent = "Error: " + (data.error || res.status); return; }
              st.textContent = "Started — streaming progress…";
              watchLog(progress);
            } catch (e) {
              st.textContent = "Error: " + (e && e.message ? e.message : e);
            }
          }
          async function runVersionedPrune() {
            var st = document.getElementById("versioned-status");
            if (!document.getElementById("versioned-confirm").checked) { st.textContent = "Please confirm first."; return; }
            if (!planCache || selectedVersioned.size === 0) { st.textContent = "Select at least one image."; return; }
            st.textContent = "Starting…";
            document.getElementById("run-versioned").disabled = true;
            try {
              var images = Array.from(selectedVersioned).map(function (index) {
                var image = planCache.versioned[index];
                return { ref: image.ref, id: image.id };
              });
              if (!images.length || images.some(function (image) { return !image.id; })) { st.textContent = "Selected image identifiers are missing; reload the plan."; return; }
              var res = await fetch("/api/admin/host-maintenance/run", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ tiers: ["versioned"], confirmed: true, images: images }) });
              var data = await res.json();
              st.textContent = res.ok ? "Started — see Run safe cleanup progress above; page refreshes on completion." : ("Error: " + (data.error || res.status));
              if (res.ok) {
                planCache = null;
                selectedVersioned.clear();
                document.getElementById("versioned-confirm").checked = false;
                document.getElementById("versioned-detail").textContent = "Cleanup started; refresh the plan before selecting images again.";
                var progress = document.getElementById("run-progress");
                progress.style.display = "block";
                progress.innerHTML = "";
                watchLog(progress);
              } else {
                void loadPlan();
              }
            } catch (e) {
              st.textContent = "Error: " + (e && e.message ? e.message : e);
              void loadPlan();
            } finally {
              document.getElementById("run-versioned").disabled = false;
            }
          }
          loadStatus(); loadPolicy(); loadPlan(); loadSchedule();
        `}</script>
      </div>
    </Layout>
  );
}
