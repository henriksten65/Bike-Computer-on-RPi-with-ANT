// Shared by the dashboard and the Rides page.

// POSTs must carry this header; the server rejects POSTs from other web pages.
const POST_HEADERS = { "Content-Type": "application/json", "X-Bike-Computer": "1" };

// Seconds as 1:05 or 1:02:05.
function fmtTime(s) {
  s = Math.floor(s || 0);
  const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, ss = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

// Food energy burned, estimated from work: 1 kcal = 4.184 kJ and the body turns
// about `eff` % of it into work at the pedals (24 % by default, so kcal ≈ kJ).
// Set on the Rides page, as it varies from rider to rider.
const kcal = (kj, eff) => kj == null ? null : Math.round(kj / (4.184 * (eff || 24) / 100));

// Power zones as a share of FTP: [number, name, upper limit]. Same limits as ride.py.
const ZONES = [[1, "Recovery", .55], [2, "Endurance", .75], [3, "Tempo", .90], [4, "Threshold", 1.05],
               [5, "VO2 max", 1.20], [6, "Anaerobic", 1.50], [7, "Neuromuscular", Infinity]];

// Time in zones: a .zonebar with the bar and a key below it, or "" without any.
// `pct`: also show each zone's share of the time.
function zoneBar(zones, pct) {
  const total = zones ? zones.reduce((a, b) => a + b, 0) : 0;
  if (!total) return "";
  return `<div class="zonebar"><div class="bar" role="img" aria-label="Time in power zones">` +
    zones.map((s, i) => s ? `<div style="flex:${s};background:var(--z${i + 1})" title="Z${i + 1} ${ZONES[i][1]}: ${fmtTime(s)}"></div>` : "").join("") +
    `</div><div class="keys">` +
    zones.map((s, i) => s ? `<span style="--zc:var(--z${i + 1})">Z${i + 1} <b>${fmtTime(s)}</b>` +
      (pct ? ` · ${Math.round(100 * s / total)}%` : "") + `</span>` : "").join("") +
    `</div></div>`;
}

// ---------- the power graph: the dashboard's, and each ride's on the Rides page
const css = name => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const mean = xs => { const v = xs.filter(x => x != null); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
const PAD = { l: 44, r: 54, t: 8, b: 24 };

// Average neighbouring samples so a long ride draws about one point per pixel.
// Returns [points, k] where k = seconds per point (for finding pauses).
function thinSamples(data, maxPts) {
  if (data.length <= maxPts) return [data, 1];
  const k = Math.ceil(data.length / maxPts), out = [];
  for (let i = 0; i < data.length; i += k) {
    const chunk = data.slice(i, i + k), o = { t: chunk[0].t, lap: chunk[chunk.length - 1].lap };
    for (const key of ["p", "l", "r", "c", "h"]) o[key] = mean(chunk.map(d => d[key]));
    out.push(o);
  }
  return [out, k];
}

function niceStep(max) {
  const raw = max / 5, mag = Math.pow(10, Math.floor(Math.log10(raw)));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * mag >= raw) return m * mag;
  return 10 * mag;
}

// Draws samples ({t, p, l, r, c, h, lap}, t in seconds) from t0 to t0 + span on a canvas that
// fills its parent, with `tip` as the tooltip. o: t0, span, showL, showR, showH (lines shown),
// ftp (zone bands), hoverX (crosshair, px from the left), empty (text when there is no data).
function drawPowerChart(cv, tip, data, o) {
const ctx = cv.getContext("2d"), plot = cv.parentElement;
const { t0, span, showL, showR, showH, ftp, hoverX } = o;
const dpr = window.devicePixelRatio || 1;
  const W = plot.clientWidth, H = plot.clientHeight;
  if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) {
    cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);

  const pw = W - PAD.l - PAD.r, ph = H - PAD.t - PAD.b;
  const tEnd = data.length ? data[data.length - 1].t : 0;
  // The scales fit the lines shown in this window: power from 0 up to the highest
  // shown value (total, or a pedal line if it is higher), heart rate from its lowest
  // to its highest value in the window.
  let maxP = 0, minH = Infinity, maxH = 0;
  for (const d of data) {
    if (d.p > maxP) maxP = d.p;
    if (showL && d.l > maxP) maxP = d.l;
    if (showR && d.r > maxP) maxP = d.r;
    if (d.h != null) { if (d.h > maxH) maxH = d.h; if (d.h < minH) minH = d.h; }
  }
  maxP = Math.max(maxP, 50);                   // nothing shown yet: still a sensible scale
  const step = niceStep(maxP * 1.08);
  const yMax = Math.ceil(maxP * 1.08 / step) * step;
  cv.dataset.yMax = yMax;                      // read by the browser tests
  const x = t => PAD.l + (t - t0) / span * pw;
  const y = p => PAD.t + ph - (p / yMax) * ph;
  // Heart rate gets its own scale (no axis, the line is labelled): 10 bpm of room
  // on each side, rounded to 10, and at least 40 bpm from bottom to top.
  let hMin = Math.floor((minH - 10) / 10) * 10, hMax = Math.ceil((maxH + 10) / 10) * 10;
  if (hMax - hMin < 40) { const mid = (hMin + hMax) / 2; hMin = mid - 20; hMax = mid + 20; }
  const yh = h => PAD.t + ph - ((h - hMin) / (hMax - hMin)) * ph;

  // power zone bands (faint), with Z labels on the left inside the plot
  if (ftp) {
    ctx.save();
    ctx.font = "11px system-ui, sans-serif"; ctx.textAlign = "left"; ctx.textBaseline = "middle";
    let lo = 0;
    for (const [n, , hi] of ZONES) {
      const top = Math.min(hi * ftp, yMax);
      if (lo >= yMax) break;
      const y0 = y(lo), y1 = y(top);
      ctx.globalAlpha = .09; ctx.fillStyle = css(`--z${n}`);
      ctx.fillRect(PAD.l, y1, pw, y0 - y1);
      if (y0 - y1 > 14) {
        ctx.globalAlpha = .8; ctx.fillStyle = css("--text-muted");
        ctx.fillText(`Z${n}`, PAD.l + 4, (y0 + y1) / 2);
      }
      lo = top;
    }
    ctx.restore();
  }

  // grid + y labels
  ctx.font = "12px system-ui, sans-serif";
  ctx.fillStyle = css("--text-muted");
  ctx.strokeStyle = css("--grid");
  ctx.lineWidth = 1;
  ctx.textAlign = "right"; ctx.textBaseline = "middle";
  for (let v = 0; v <= yMax; v += step) {
    const yy = Math.round(y(v)) + .5;
    ctx.beginPath(); ctx.moveTo(PAD.l, yy); ctx.lineTo(PAD.l + pw, yy); ctx.stroke();
    ctx.fillText(v, PAD.l - 8, yy);
  }
  // x labels (elapsed time)
  ctx.textAlign = "center"; ctx.textBaseline = "top";
  // Round time steps: about 4-8 labels, at 15 s, 1 min, ..., 1 h, 2 h.
  const xStep = [15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200].find(st => span / st <= 8) || 7200;
  for (let t = Math.ceil(Math.max(0, t0) / xStep) * xStep; t <= tEnd; t += xStep) {
    ctx.fillText(fmtTime(t), x(t), PAD.t + ph + 6);
  }

  if (data.length < 2) {
    ctx.textAlign = "center"; ctx.textBaseline = "middle";
    ctx.fillStyle = css("--text-muted"); ctx.font = "15px system-ui, sans-serif";
    ctx.fillText(o.empty || "", PAD.l + pw / 2, PAD.t + ph / 2);
    tip.style.display = "none";
    return;
  }

  // lap starts: dashed vertical line with the lap number
  ctx.save();
  ctx.setLineDash([4, 4]); ctx.strokeStyle = css("--text-muted"); ctx.lineWidth = 1;
  ctx.fillStyle = css("--text-secondary"); ctx.font = "11px system-ui, sans-serif";
  ctx.textAlign = "left"; ctx.textBaseline = "top";
  for (let i = 1; i < data.length; i++) {
    if (data[i].lap != null && data[i - 1].lap != null && data[i].lap !== data[i - 1].lap) {
      const xx = Math.round(x(data[i].t)) + .5;
      ctx.beginPath(); ctx.moveTo(xx, PAD.t); ctx.lineTo(xx, PAD.t + ph); ctx.stroke();
      ctx.fillText(`Lap ${data[i].lap}`, xx + 4, PAD.t + 2);
    }
  }
  ctx.restore();

  // series, drawn back-to-front: left, right, then total on top
  const hasHr = maxH > 0;
  const series = [
    { k: "h", color: css("--series-hr"),    name: "HR",    on: showH && hasHr, y: yh, unit: " bpm" },
    { k: "l", color: css("--series-left"),  name: "Left",  on: showL, y },
    { k: "r", color: css("--series-right"), name: "Right", on: showR, y },
    { k: "p", color: css("--series-total"), name: "Total", on: true,  y },
  ].filter(s => s.on);
  const [pts, k] = thinSamples(data, Math.max(100, Math.round(pw * 1.5)));
  ctx.save();
  ctx.beginPath(); ctx.rect(PAD.l, PAD.t - 2, pw, ph + 4); ctx.clip();
  ctx.lineJoin = "round"; ctx.lineCap = "round";
  for (const s of series) {
    ctx.strokeStyle = s.color; ctx.lineWidth = s.k === "h" ? 1.5 : 2;
    ctx.beginPath();
    let pen = false, prevT = null;
    for (const d of pts) {
      const v = d[s.k];
      // break the line across gaps (pauses) and missing balance values
      if (v == null || (prevT != null && d.t - prevT > 2.5 * k)) { pen = false; }
      if (v != null) { pen ? ctx.lineTo(x(d.t), s.y(v)) : ctx.moveTo(x(d.t), s.y(v)); pen = true; }
      prevT = d.t;
    }
    ctx.stroke();
  }
  ctx.restore();

  // direct labels at the right end of each line (text ink, coloured key), de-collided
  const last = data[data.length - 1];
  const labels = series.filter(s => last[s.k] != null)
    .map(s => ({ ...s, v: last[s.k], yy: s.y(last[s.k]) }))
    .sort((a, b) => a.yy - b.yy);
  for (let i = 1; i < labels.length; i++)
    if (labels[i].yy - labels[i - 1].yy < 15) labels[i].yy = labels[i - 1].yy + 15;
  ctx.textAlign = "left"; ctx.textBaseline = "middle"; ctx.font = "600 12px system-ui, sans-serif";
  for (const lb of labels) {
    ctx.fillStyle = lb.color;
    ctx.fillRect(PAD.l + pw + 6, lb.yy - 1.5, 8, 3);
    ctx.fillStyle = css("--text-primary");
    ctx.fillText(Math.round(lb.v) + (lb.k === "h" ? "♥" : ""), PAD.l + pw + 18, lb.yy);
  }

  // hover / touch crosshair + tooltip
  if (hoverX != null && hoverX >= PAD.l && hoverX <= PAD.l + pw) {
    const tHover = t0 + (hoverX - PAD.l) / pw * span;
    let best = data[0];
    for (const d of data) if (Math.abs(d.t - tHover) < Math.abs(best.t - tHover)) best = d;
    const xx = Math.round(x(best.t)) + .5;
    ctx.strokeStyle = css("--text-muted"); ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(xx, PAD.t); ctx.lineTo(xx, PAD.t + ph); ctx.stroke();
    for (const s of series) {
      if (best[s.k] == null) continue;
      ctx.beginPath(); ctx.arc(xx, s.y(best[s.k]), 4, 0, Math.PI * 2);
      ctx.fillStyle = s.color; ctx.fill();
      ctx.lineWidth = 2; ctx.strokeStyle = css("--surface-1"); ctx.stroke();
    }
    const row = (k, v) => `<div class="row"><span>${k}</span><b>${v}</b></div>`;
    tip.innerHTML = `<div style="margin-bottom:4px;color:var(--text-muted)">${fmtTime(best.t)}</div>` +
      row("Total", `${best.p} W`) +
      row("Left", best.l == null ? "—" : `${best.l} W`) +
      row("Right", best.r == null ? "—" : `${best.r} W`) +
      row("Cadence", best.c == null ? "—" : `${best.c} rpm`) +
      (best.h != null ? row("Heart rate", `${best.h} bpm`) : "");
    tip.style.display = "block";
    const tw = tip.offsetWidth;
    tip.style.left = (xx + 12 + tw > W ? xx - 12 - tw : xx + 12) + "px";
    tip.style.top = PAD.t + "px";
  } else {
    tip.style.display = "none";
  }
}
