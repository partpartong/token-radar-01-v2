// Token Launch Radar: renders board.json into the table, with search,
// category and watchlist filters, sorting, and a factor breakdown per row.
"use strict";

const state = { board: null, query: "", category: "", watchlistOnly: false, sort: "readiness", selected: null };

function fmtUsd(v) {
  if (v >= 1e9) return "$" + (v / 1e9).toFixed(2) + "B";
  if (v >= 1e6) return "$" + (v / 1e6).toFixed(1) + "M";
  if (v >= 1e3) return "$" + (v / 1e3).toFixed(1) + "K";
  return "$" + Math.round(v);
}

function fmtPct(v) {
  if (v === null || v === undefined) return "—";
  return (v > 0 ? "+" : "") + v.toFixed(1) + "%";
}

function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function filteredRows() {
  const rows = state.board.rows.filter((r) => {
    if (state.watchlistOnly && !r.watchlist) return false;
    if (state.category && r.category !== state.category) return false;
    if (state.query) {
      const q = state.query.toLowerCase();
      if (!r.name.toLowerCase().includes(q) && !r.slug.toLowerCase().includes(q)) return false;
    }
    return true;
  });
  const key = state.sort;
  rows.sort((a, b) => {
    if (key === "tvl") return b.tvl_usd - a.tvl_usd;
    if (key === "implied") return b.implied_value_usd - a.implied_value_usd;
    if (key === "change7d") return (b.change_7d ?? -Infinity) - (a.change_7d ?? -Infinity);
    return b.readiness - a.readiness;
  });
  return rows;
}

function render() {
  const rows = filteredRows();
  const tbody = document.getElementById("rows");
  tbody.innerHTML = rows
    .map((r) => {
      const ch = r.change_7d;
      const chClass = ch === null ? "" : ch >= 0 ? "up" : "down";
      return `<tr data-slug="${esc(r.slug)}" class="${state.selected === r.slug ? "selected" : ""}">
        <td class="num">${r.rank}</td>
        <td><span class="name">${esc(r.name)}</span> <span class="slug">${esc(r.slug)}</span>${r.watchlist ? '<span class="tag">watchlist</span>' : ""}</td>
        <td>${esc(r.category)}</td>
        <td class="num">${fmtUsd(r.tvl_usd)}</td>
        <td class="num ${chClass}">${fmtPct(ch)}</td>
        <td><span class="rbar"><i style="width:${(r.readiness * 100).toFixed(1)}%"></i></span>${(r.readiness * 100).toFixed(1)}%</td>
        <td class="num">${fmtUsd(r.implied_value_usd)}</td>
      </tr>`;
    })
    .join("");
  document.getElementById("count").textContent =
    `Showing ${rows.length} of ${state.board.rows.length} protocols`;
  tbody.querySelectorAll("tr").forEach((tr) => {
    tr.addEventListener("click", () => showDetail(tr.dataset.slug));
  });
}

const FACTORS = [
  ["velocity", "Velocity", "0.40"],
  ["maturity", "Maturity", "0.25"],
  ["scale", "Scale", "0.20"],
  ["category", "Category", "0.15"],
];

function showDetail(slug) {
  const r = state.board.rows.find((x) => x.slug === slug);
  if (!r) return;
  state.selected = slug;
  document.getElementById("detail").hidden = false;
  document.getElementById("detail-name").textContent = `${r.name} — readiness ${(r.readiness * 100).toFixed(1)}%`;
  document.getElementById("detail-facts").textContent =
    `${r.category} · TVL ${fmtUsd(r.tvl_usd)} · 7d ${fmtPct(r.change_7d)} · listed ${r.listed_at || "unknown"} (${r.age_days === null ? "age unknown" : r.age_days + " days"}) · implied FDV ${fmtUsd(r.implied_value_usd)}`;
  document.getElementById("detail-factors").innerHTML = FACTORS.map(([key, label, w]) => {
    const v = r.factors[key];
    return `<div class="factor"><span>${label} <span class="w">×${w}</span></span><span class="track"><i style="width:${(v * 100).toFixed(1)}%"></i></span><span class="val">${(v * 100).toFixed(1)}%</span></div>`;
  }).join("");
  document.getElementById("detail-steps").innerHTML = (r.farm_steps || []).map((s) => `<li>${esc(s)}</li>`).join("");
  render();
  document.getElementById("detail").scrollIntoView({ behavior: "auto", block: "start" });
}

async function init() {
  const board = await (await fetch("board.json")).json();
  state.board = board;
  document.getElementById("meta").textContent =
    `Snapshot ${board.as_of} · ${board.board_rows} protocols (${board.watchlist} watchlist + ${board.early_set} early) · ${board.pre_token} pre-token of ${board.protocols_total} tracked · base multiple ${board.base_multiple}`;
  document.getElementById("asof").textContent = board.as_of;
  const cats = [...new Set(board.rows.map((r) => r.category))].sort();
  document.getElementById("category").innerHTML =
    '<option value="">All categories</option>' + cats.map((c) => `<option>${esc(c)}</option>`).join("");
  document.getElementById("search").addEventListener("input", (e) => { state.query = e.target.value; render(); });
  document.getElementById("category").addEventListener("change", (e) => { state.category = e.target.value; render(); });
  document.getElementById("watchlist").addEventListener("change", (e) => { state.watchlistOnly = e.target.checked; render(); });
  document.getElementById("sort").addEventListener("change", (e) => { state.sort = e.target.value; render(); });
  // Deep links, so a view can be shared or screenshotted directly:
  // ?slug=<slug> opens the detail panel, ?category=<name> filters,
  // ?watchlist=1 shows the watchlist only, ?q=<text> searches.
  const params = new URLSearchParams(location.search);
  const q = params.get("q");
  if (q) { state.query = q; document.getElementById("search").value = q; }
  const cat = params.get("category");
  if (cat && cats.includes(cat)) { state.category = cat; document.getElementById("category").value = cat; }
  if (params.get("watchlist") === "1") { state.watchlistOnly = true; document.getElementById("watchlist").checked = true; }
  render();
  const slug = params.get("slug");
  if (slug) showDetail(slug);
}

init().catch((err) => {
  document.getElementById("meta").textContent = "Failed to load board.json: " + err.message;
});
