#!/usr/bin/env node
// Daily campaign tracker. Add the new day's row to daily.csv, then run: node analyze.js
//   bits.csv   monthly totals. The most accurate record, so totals, the gap and who wins come from it.
//   daily.csv  one row per day; "-" means no stream (0 bits). Used for the day-to-day trend.
//              It can add up to a little less than bits.csv (streams that cross midnight, small days
//              missing from the data source). Where a month is in both files, the monthly total is kept and
//              the daily bits are scaled up evenly to match it, so the lines stay smooth.
//   index.html is rewritten on every run
const fs = require('fs');
const path = require('path');

const YEAR = 2026;
// Profile images, embedded in index.html so the page also works on its own.
const AVATARS = { caseoh_: 'assets/caseoh.png', KokoNuts: 'assets/koko.avif' };
// How a handle is written in sentences. Legends and data columns keep the handle itself.
const SPOKEN = { caseoh_: 'Caseoh' };
// TTS commands. Every message costs at least 300 bits, and a bigger tip skips the line.
// The command name is also the image file name in assets/ (a plain TTS has no image).
const DANDIES = [
  { name: 'TTS', cost: 300, plain: true }, // a normal message: no special command and no image
  { name: 'premiumdandy', cost: 1000 },
  { name: 'superpremiumdandy', cost: 2500 },
  { name: 'ultrasuperpremiumdandy', cost: 5000 },
  { name: 'kingdandy', cost: 10000 },
  { name: 'superdandy', cost: 100000 },
].map((d) => {
  const file = path.join(__dirname, 'assets', `${d.name}.webp`);
  return { ...d, image: !d.plain && fs.existsSync(file) ? `data:image/webp;base64,${fs.readFileSync(file).toString('base64')}` : null };
});
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAY_MS = 86400000;

// Day of year, starting at 1 for January 1.
const doy = (m, d) => (Date.UTC(YEAR, m - 1, d) - Date.UTC(YEAR, 0, 1)) / DAY_MS + 1;
const YEAR_DAYS = doy(12, 31);
const monthStart = (m) => doy(m, 1);
const monthEnd = (m) => (m === 12 ? YEAR_DAYS : doy(m + 1, 1) - 1);
const dateOf = (n) => new Date(Date.UTC(YEAR, 0, n));
const label = (n) => `${MONTHS[dateOf(n).getUTCMonth()]} ${dateOf(n).getUTCDate()}`;

const sum = (a) => a.reduce((x, y) => x + y, 0);
const mean = (a) => sum(a) / a.length;
const median = (a) => {
  if (!a.length) return 0;
  const s = [...a].sort((x, y) => x - y);
  const h = s.length >> 1;
  return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2;
};
const fmt = (n) => Math.round(n).toLocaleString('en-US');
const daysText = (n) => `${n} day${n === 1 ? '' : 's'}`;
const signed = (n) => `${n >= 0 ? '+' : '-'}${fmt(Math.abs(n))}`;
const short = (n) => {
  const a = Math.abs(n);
  if (a >= 1e6) return `${+(n / 1e6).toFixed(2)}M`;
  if (a >= 1e3) return `${+(n / 1e3).toFixed(0)}k`;
  return `${Math.round(n)}`;
};

// ---------- input ----------
function readCsv(file) {
  const lines = fs.readFileSync(path.join(__dirname, file), 'utf8').split(/\r?\n/);
  const header = lines[0].split(',').map((c) => c.trim());
  const body = lines
    .map((text, i) => ({ cells: text.split(',').map((c) => c.trim()), at: `${file} line ${i + 1}` }))
    .slice(1)
    .filter((r) => r.cells.some((c) => c !== ''));
  for (const r of body) {
    if (r.cells.length !== header.length) {
      throw new Error(`${r.at}: expected ${header.length} columns, found ${r.cells.length} (no commas inside numbers)`);
    }
  }
  return { names: header.slice(1), body };
}

function parseDate(text, at) {
  const match = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text);
  if (!match) throw new Error(`${at}: "${text}" is not a M/D/YYYY date`);
  const [m, d, y] = match.slice(1).map(Number);
  const check = new Date(Date.UTC(y, m - 1, d));
  if (y !== YEAR || check.getUTCMonth() !== m - 1 || check.getUTCDate() !== d) {
    throw new Error(`${at}: "${text}" is not a date in ${YEAR}`);
  }
  return { m, d, n: doy(m, d) };
}

function parseBits(text, at) {
  if (text === '-') return null; // no stream
  if (!/^\d+$/.test(text)) throw new Error(`${at}: "${text}" must be a whole number, or - for no stream`);
  return Number(text);
}

const daily = readCsv('daily.csv');
const monthlyFile = readCsv('bits.csv');
const names = daily.names;
if (names.length !== 2 || names.join() !== monthlyFile.names.join()) {
  throw new Error('daily.csv and bits.csv need the same two streamer columns, in the same order');
}
// The first column is the streamer being chased; the second is the campaign.
const spoken = names.map((n) => SPOKEN[n] ?? n);
const [RIVAL, US] = spoken;
const avatarData = names.map((name) => {
  const file = AVATARS[name] && path.join(__dirname, AVATARS[name]);
  if (!file || !fs.existsSync(file)) return null;
  return `data:image/${path.extname(file).slice(1)};base64,${fs.readFileSync(file).toString('base64')}`;
});

const days = daily.body.map((r) => ({
  ...parseDate(r.cells[0], r.at),
  at: r.at,
  bits: r.cells.slice(1).map((c) => parseBits(c, r.at)),
}));
if (!days.length) throw new Error('daily.csv has no rows');
days.forEach((day, i) => {
  if (i === 0 && day.d !== 1) throw new Error(`${day.at}: daily data must start on the 1st of a month`);
  if (i > 0 && day.n !== days[i - 1].n + 1) {
    throw new Error(`${day.at}: expected ${label(days[i - 1].n + 1)}, found ${label(day.n)} (missing, repeated or out of order)`);
  }
});

const first = days[0];
const asOf = days.at(-1).n;
const left = YEAR_DAYS - asOf;

const monthRows = new Map();
for (const r of monthlyFile.body) {
  const date = parseDate(r.cells[0], r.at);
  if (monthRows.has(date.m)) throw new Error(`${r.at}: ${MONTHS[date.m - 1]} is listed twice`);
  const bits = r.cells.slice(1).map((c) => parseBits(c, r.at) ?? 0);
  monthRows.set(date.m, bits);
}
const prior = Array.from({ length: first.m - 1 }, (_, i) => {
  const bits = monthRows.get(i + 1);
  if (!bits) throw new Error(`bits.csv is missing ${MONTHS[i]}`);
  return bits;
});

// ---------- core numbers ----------
const base = [0, 1].map((s) => sum(prior.map((r) => r[s])));
// Running year totals at the end of each day covered by daily.csv. A month that has a bits.csv row ends
// on that exact total; its days are scaled to match. A month with no row (the current one) uses daily bits as they are.
const running = [];
// Running totals of the raw daily bits only, for the day-to-day trend.
const rawRunning = [];
let acc = base;
let rawAcc = [0, 0];
for (let i = 0; i < days.length; ) {
  const m = days[i].m;
  const month = days.filter((d) => d.m === m);
  const dailySum = [0, 1].map((s) => sum(month.map((d) => d.bits[s] ?? 0)));
  const monthly = monthRows.get(m);
  const cum = [0, 0];
  month.forEach((day, j) => {
    [0, 1].forEach((s) => {
      cum[s] += day.bits[s] ?? 0;
      rawAcc[s] += day.bits[s] ?? 0;
    });
    const scaled = cum.map((c, s) => {
      if (!monthly) return c;
      if (dailySum[s] > 0) return Math.round((monthly[s] * c) / dailySum[s]);
      return j === month.length - 1 ? monthly[s] : 0; // no daily bits at all: land the monthly total on the last day
    });
    running.push(acc.map((v, s) => v + scaled[s]));
    rawRunning.push([...rawAcc]);
  });
  acc = running.at(-1);
  i += month.length;
}

// Total at the end of day n: needs n >= the day before daily.csv starts.
const totalAt = (s, n) => (n < first.n ? base[s] : running[n - first.n][s]);
const rawAt = (s, n) => (n < first.n ? 0 : rawRunning[n - first.n][s]);
const gapAt = (n) => totalAt(0, n) - totalAt(1, n); // positive: rival leads
// Bits per calendar day (no-stream days count as 0) over the last k days ending on day n.
// lastDays: daily.csv as recorded, for the day-to-day trend.
const lastDays = (s, k, n = asOf) => {
  const span = Math.min(k, n - first.n + 1);
  return (rawAt(s, n) - rawAt(s, n - span)) / span;
};
// lastDaysTotal: the same window measured on the monthly-matched totals, for projecting who finishes first.
const lastDaysTotal = (s, k, n = asOf) => {
  const span = Math.min(k, n - first.n + 1);
  return (totalAt(s, n) - totalAt(s, n - span)) / span;
};
const yearPace = (s, n = asOf) => totalAt(s, n) / n;
// Bits per remaining day the campaign needs, if the rival keeps their year-to-date daily average.
const requiredAt = (n) => {
  const remaining = YEAR_DAYS - n;
  const rivalFinal = Math.round(totalAt(0, n) + yearPace(0, n) * remaining);
  return Math.max(0, rivalFinal + 1 - totalAt(1, n)) / remaining;
};

const total = [totalAt(0, asOf), totalAt(1, asOf)];
const gap = gapAt(asOf);
const todayRow = days.at(-1);

// Complete months only, as per-day rates, for the weakest/best month scenarios.
const monthTotals = [];
for (let m = 1; m <= 12; m++) {
  const start = monthStart(m);
  if (start > asOf) break;
  const end = monthEnd(m);
  const bits = m < first.m ? prior[m - 1] : [0, 1].map((s) => totalAt(s, Math.min(end, asOf)) - totalAt(s, start - 1));
  monthTotals.push({ m, bits, complete: end <= asOf, daysIn: Math.min(end, asOf) - start + 1 });
}
const monthRates = (s) => monthTotals.filter((t) => t.complete).map((t) => t.bits[s] / t.daysIn);

const best = days.reduce((a, b) => ((b.bits[1] ?? 0) > (a.bits[1] ?? 0) ? b : a));
const streams = [0, 1].map((s) => days.map((d) => d.bits[s]).filter((v) => v !== null));
// A day earning less than this is stray bits (an old cheer, a stream that ran past midnight), not a stream.
// Those bits still count toward every total; this only affects stream counts and the typical stream size.
const STREAM_MIN = 5000;
// The campaign streams Friday to Monday, but the data source runs a day behind, so those streams show up on
// Saturday to Tuesday. From SCHEDULE_FROM on, bits on other data days are not counted as a stream.
// For extra or skipped streams, add the M/D date the bits show up in the data (the day after the stream).
const SCHEDULE_FROM = doy(12, 1);
const STREAM_WEEKDAYS = [6, 0, 1, 2]; // data days: Sat, Sun, Mon, Tue
// Koko added streams on Tue Dec 29 and Wed Dec 30, which show up in the data on Dec 30 and Dec 31.
const EXTRA_STREAMS = ['12/30', '12/31'];
const SKIPPED_STREAMS = [];
// A special event: the stream on Sat Dec 26 is "Money Monday". Use the M/D the bits show up in the data (Dec 27).
const EVENT = { name: 'Money Monday', n: doy(12, 27), blurb: 'a special stream on Dec 26 (even though it is not a Monday)' };
const listed = (list, n) => list.includes(`${dateOf(n).getUTCMonth() + 1}/${dateOf(n).getUTCDate()}`);
const scheduled = (n) => listed(EXTRA_STREAMS, n) || (STREAM_WEEKDAYS.includes(dateOf(n).getUTCDay()) && !listed(SKIPPED_STREAMS, n));
const realStreams = [0, 1].map((s) =>
  days.filter((d) => d.bits[s] >= STREAM_MIN && (s === 0 || d.n < SCHEDULE_FROM || scheduled(d.n))).map((d) => d.bits[s]),
);

// ---------- pace and scenarios ----------
const windows = [
  ['Last 7 days', 7],
  ['Last 28 days', 28],
  [`Since ${label(first.n)}`, days.length],
].filter(([, k], i, all) => k <= days.length && all.findIndex((w) => w[1] === k) === i);

let scenarios = [];
let paces = [];
let required = 0;
if (left > 0) {
  required = requiredAt(asOf);
  scenarios = [
    ['Weakest month', Math.min(...monthRates(0))],
    ['Last 28 days', lastDaysTotal(0, 28)],
    ['Year-to-date average (base case)', yearPace(0)],
    [`Since ${label(first.n)}`, lastDaysTotal(0, days.length)],
    ['Best month', Math.max(...monthRates(0))],
  ]
    // Until daily.csv covers more than 28 days, both windows are the same days.
    .filter(([name]) => !(days.length <= 28 && name.startsWith('Since')))
    .map(([name, rate]) => {
    const final = Math.round(total[0] + rate * left);
    const need = Math.max(0, final + 1 - total[1]);
    return { name, rate, final, need, perDay: need / left };
  });
  paces = [
    ...windows.map(([name, k]) => [name, lastDaysTotal(1, k)]),
    ['Year-to-date average', yearPace(1)],
    [`Since ${label(first.n)}, without the best day`, days.length > 1 ? (sum(streams[1]) - (best.bits[1] ?? 0)) / (days.length - 1) : 0],
    ['Best month', Math.max(...monthRates(1))],
  ].map(([name, rate]) => {
    const final = Math.round(total[1] + rate * left);
    const rivalFinal = scenarios.find((c) => c.name.includes('base case')).final;
    return { name, rate, final, margin: final - rivalFinal };
  });
}

// Scheduled streams still to come, and what each needs to bring in to cover every remaining day.
let streamsLeft = 0;
for (let n = asOf + 1; n <= YEAR_DAYS; n++) if (scheduled(n)) streamsLeft++;
const extraLeft = Array.from({ length: YEAR_DAYS - asOf }, (_, i) => asOf + 1 + i).filter((n) => listed(EXTRA_STREAMS, n)).length;
const perStream = streamsLeft > 0 ? (required * left) / streamsLeft : null;

// ---------- verdict ----------
const leader = gap > 0 ? RIVAL : US;
const predicted = scenarios.find((c) => c.name.includes('base case'));
const millions = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(2)}M` : fmt(n));
const headline =
  left === 0
    ? gap === 0
      ? `Final: tied at ${fmt(total[0])}`
      : `Final: ${leader} wins ${YEAR} by ${fmt(Math.abs(gap))}`
    : predicted.need > 0
      ? `${US} needs about ${millions(predicted.need)} more bits by Dec 31 to ${gap >= 0 ? 'overtake' : 'finish ahead of'} ${RIVAL}`
      : `${US} is projected to finish ahead of ${RIVAL}`;
const headlineNote =
  left === 0 ? '' : `Best guess from all ${YEAR} data: assumes ${RIVAL} keeps the same daily average through Dec 31.`;

const findings = [];
// Day-to-day movement comes from the daily data. Negative: the campaign gained.
const dayLead = (d) => (d.bits[0] ?? 0) - (d.bits[1] ?? 0);
const change = dayLead(todayRow);
findings.push(
  `${label(asOf)}: ${spoken.map((n, s) => `${n} ${todayRow.bits[s] === null ? 'did not stream' : `earned ${fmt(todayRow.bits[s])}`}`).join(', ')}. ` +
    (change === 0
      ? 'The gap did not change.'
      : `${change < 0 ? US : RIVAL} gained ${fmt(Math.abs(change))} on the day.`),
);
if (days.length > 7) {
  const week = sum(days.slice(-7).map(dayLead));
  findings.push(`Over the last 7 days ${week <= 0 ? US : RIVAL} gained ${fmt(Math.abs(week))}.`);
}
if (left > 0) {
  const recent = lastDays(1, 28);
  findings.push(
    required === 0
      ? `At ${RIVAL}'s year-to-date pace, ${US} is already far enough ahead to finish first.`
      : `To finish first, ${US} needs ${fmt(required)} bits per day for the ${daysText(left)} left (base case)` +
          (days.length > 1 ? `, compared with ${fmt(requiredAt(asOf - 1))} a day earlier.` : '.'),
  );
  if (required > 0) {
    findings.push(
      `${US} averaged ${fmt(lastDays(1, 7))} per day over the last ${Math.min(7, days.length)} days and ${fmt(recent)} over the last ${Math.min(28, days.length)}: ` +
        `${(lastDays(1, 7) / required).toFixed(2)}x and ${(recent / required).toFixed(2)}x of what is needed.`,
    );
    if (perStream !== null) {
      findings.push(
        `${US} has ${streamsLeft} scheduled stream${streamsLeft === 1 ? '' : 's'} left (Friday to Monday${extraLeft ? `, plus ${extraLeft} extra` : ''}), so the requirement is ${fmt(perStream)} per stream. Their median stream since ${label(first.n)} was ${fmt(median(realStreams[1]))}.`,
      );
    }
    // Called out only when a single day dominates the daily data.
    if (days.length > 1 && best.bits[1] > 0.25 * sum(streams[1])) {
      findings.push(
        `${label(best.n)} supplied ${fmt(best.bits[1])} bits, ${Math.round((100 * best.bits[1]) / sum(streams[1]))}% of everything ${US} earned since ${label(first.n)}. Any average that includes that day depends heavily on it.`,
      );
    }
  }
}

// ---------- terminal report ----------
console.log(`\n${headline}`);
if (headlineNote) console.log(headlineNote);
console.log(`Data through ${label(asOf)}, ${daysText(left)} left\n`);
for (const s of [0, 1]) console.log(`  ${names[s].padEnd(10)} ${fmt(total[s])}`);
console.log(`  ${'gap'.padEnd(10)} ${fmt(Math.abs(gap))} (${gap === 0 ? 'tied' : `${leader} ahead`})\n`);
for (const f of findings) console.log(`- ${f}`);
if (left > 0) {
  console.log(`\nWhat ${US} needs, by how ${RIVAL} does from here`);
  console.table(
    scenarios.map((s) => ({
      [`${RIVAL} pace`]: s.name,
      'their per day': fmt(s.rate),
      'their year total': fmt(s.final),
      [`${US} still needs`]: fmt(s.need),
      'needed per day': fmt(s.perDay),
    })),
  );
  console.log(`Where ${US} finishes at past paces (against the ${RIVAL} base case)`);
  console.table(
    paces.map((p) => ({
      [`${US} pace`]: p.name,
      'per day': fmt(p.rate),
      'year total': fmt(p.final),
      'finish margin': signed(p.margin),
    })),
  );
}

// ---------- charts ----------
const W = 900, H = 300, L = 56, R = 150, T = 22, B = 30;
const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

function niceStep(span, ticks = 5) {
  const raw = span / ticks || 1;
  const mag = 10 ** Math.floor(Math.log10(raw));
  return [1, 2, 2.5, 5, 10].find((k) => k * mag >= raw) * mag;
}

function frame(lo, hi) {
  const step = niceStep(hi - lo);
  const min = Math.floor(lo / step) * step;
  const max = Math.max(Math.ceil(hi / step) * step, min + step);
  const y = (v) => H - B - ((v - min) / (max - min)) * (H - T - B);
  let svg = '';
  for (let i = 0; i <= Math.round((max - min) / step); i++) {
    const v = min + i * step;
    svg += `<line class="${v === 0 ? 'axis' : 'grid'}" x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}"/>`;
    svg += `<text x="${L - 8}" y="${y(v) + 4}" text-anchor="end">${short(v)}</text>`;
  }
  return { y, max, svg };
}

const card = (content, cls = '') => `<section class="card${cls}">${content}</section>`;
// A chart card, with a reading guide and what a good result for the campaign looks like underneath.
const wrap = (title, svg, read, good) =>
  card(
    `<h2>${esc(title)}</h2><div class="scroll"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(title)}">${svg}</svg></div>` +
      `<p class="guide"><b>How to read it:</b> ${esc(read.filter(Boolean).join(' '))}</p>` +
      `<p class="guide"><b>Good sign:</b> ${esc(good)}</p>`,
  );

// x scale over the days from daily.csv start to Dec 31.
const dayX = (n) => L + ((n - first.n + 0.5) * (W - L - R)) / (YEAR_DAYS - first.n + 1);
function dayTicks() {
  let svg = '';
  for (let n = first.n; n <= YEAR_DAYS; n++) {
    const d = dateOf(n).getUTCDate();
    if (d === 1 || d === 8 || d === 15 || d === 22 || n === YEAR_DAYS) {
      svg += `<text x="${dayX(n)}" y="${H - 8}" text-anchor="middle">${label(n)}</text>`;
    }
  }
  return svg;
}
const HOVER_NOTE = `Hover a point to see the difference between the lines (${US} minus the other line). Green means it improved since the previous point, red means it got worse.`;
const polyline = (pts, cls) => `<polyline class="line ${cls}" points="${pts.map(([a, b]) => `${a},${b}`).join(' ')}"/>`;
const dot = (cx, cy, cls, tip) =>
  `<circle class="dot ${cls}" cx="${cx}" cy="${cy}" r="4"/>${tip ? `<circle class="hit" cx="${cx}" cy="${cy}" r="9" data-tip="${esc(tip)}"/>` : ''}`;
// A hover column. With "cmp", hovering also draws a vertical line between the two graphed lines, labelled with
// their difference (the campaign's line minus the other). The line is green if that difference improved since the
// previous point, red if it got worse, and white when there is nothing to compare with.
//   cmp: { a, b } are the two y positions, diff is the difference, prev the previous point's difference (or null).
function hoverSlot(x0, x1, tip, cmp) {
  const rect = `<rect class="hit" x="${x0}" y="${T}" width="${x1 - x0}" height="${H - T - B}" data-tip="${esc(tip)}"/>`;
  if (!cmp) return `<g class="slot">${rect}</g>`;
  const change = cmp.prev === null ? null : cmp.diff - cmp.prev;
  const cls = change === null || change === 0 ? 'flat' : change > 0 ? 'up' : 'down';
  const x = (x0 + x1) / 2;
  const [top, bottom] = [Math.min(cmp.a, cmp.b), Math.max(cmp.a, cmp.b)];
  const mid = (top + bottom) / 2;
  const left = x > W - R - 100; // near the right edge the label goes on the left of the line
  const lx = left ? x - 8 : x + 8;
  const anchor = left ? 'end' : 'start';
  return (
    `<g class="slot">${rect}<g class="cmp ${cls}">` +
    `<line x1="${x}" x2="${x}" y1="${top}" y2="${bottom}"/>` +
    `<circle cx="${x}" cy="${top}" r="3"/><circle cx="${x}" cy="${bottom}" r="3"/>` +
    `<text x="${lx}" y="${mid - (change === null ? 0 : 2)}" text-anchor="${anchor}" class="big">${signed(cmp.diff)}</text>` +
    (change === null ? '' : `<text x="${lx}" y="${mid + 12}" text-anchor="${anchor}">${signed(change)} since previous</text>`) +
    `</g></g>`
  );
}
const withChange = (diff, prev) => `difference ${signed(diff)}${prev === null ? '' : ` (${signed(diff - prev)} since the previous point)`}`;
// A round profile image centred on (cx, cy), ringed in the streamer's color.
function svgAvatar(s, cx, cy, r) {
  if (!avatarData[s]) return '';
  return (
    `<circle class="avatar-bg s${s}" cx="${cx}" cy="${cy}" r="${r}"/>` +
    `<image href="${avatarData[s]}" x="${cx - r}" y="${cy - r}" width="${2 * r}" height="${2 * r}" style="clip-path:circle(50%)"/>` +
    `<circle class="avatar-ring s${s}" cx="${cx}" cy="${cy}" r="${r}"/>`
  );
}
// Direct labels at the right edge, pushed apart so they do not overlap.
// An item with "streamer" set also gets that streamer's profile image.
function endLabels(items, spacing = 16) {
  const sorted = [...items].sort((a, b) => a.y - b.y);
  sorted.forEach((it, i) => {
    if (i && it.y - sorted[i - 1].y < spacing) it.y = sorted[i - 1].y + spacing;
  });
  return sorted
    .map((it) => {
      const avatar = it.streamer === undefined ? '' : svgAvatar(it.streamer, W - R + 21, it.y, 13);
      return `${avatar}<text class="label" x="${W - R + (avatar ? 39 : 10)}" y="${it.y + 4}">${esc(it.text)}</text>`;
    })
    .join('');
}

const range = (a, b) => Array.from({ length: Math.max(0, b - a + 1) }, (_, i) => a + i);
const dataDays = range(first.n, asOf);

function gapChart() {
  const baseRates = [yearPace(0), yearPace(1)];
  const projected = (n) => gap + (baseRates[0] - baseRates[1]) * (n - asOf);
  const future = left > 0 ? range(asOf, YEAR_DAYS) : [];
  const values = [...dataDays.map(gapAt), ...future.map(projected)];
  const f = frame(Math.min(0, ...values), Math.max(0, ...values));
  let svg = f.svg + dayTicks();
  svg += polyline(dataDays.map((n) => [dayX(n), f.y(gapAt(n))]), 'neutral');
  if (future.length) svg += polyline(future.map((n) => [dayX(n), f.y(projected(n))]), 'neutral projected');
  for (const n of dataDays) svg += dot(dayX(n), f.y(gapAt(n)), 'neutral', `${label(n)}: gap ${fmt(gapAt(n))}`);
  const ends = [{ y: f.y(gap), text: '' }];
  if (future.length) {
    const end = projected(YEAR_DAYS);
    svg += dot(dayX(YEAR_DAYS), f.y(end), 'neutral open', `Dec 31 projected: gap ${fmt(end)}`);
    ends[0] = { y: f.y(end), text: `Dec 31: ${short(end)}` };
  } else ends[0].text = `Final: ${short(gap)}`;
  svg += endLabels(ends);
  svg += `<text class="label" x="${dayX(asOf)}" y="${f.y(gap) + 18}" text-anchor="middle">${short(gap)}</text>`;
  return wrap(
    `${RIVAL}'s lead over ${US}`,
    svg,
    [
      `The line is how many more bits ${RIVAL} has than ${US} in ${YEAR}, so 2M means he is 2 million ahead.`,
      future.length > 0 && 'The dashed part is the best guess if both keep their year-to-date daily averages.',
    ],
    `The line goes down, meaning ${US} is catching up. At 0 they are tied, and below 0 she is in the lead.`,
  );
}

function dailyChart() {
  // Cap the axis so one huge day does not flatten the rest; clipped bars carry their value.
  const all = realStreams.flat();
  const cap = Math.max(1000, Math.min(Math.max(0, ...all), 3 * median(all)));
  const f = frame(0, cap);
  const slot = (W - L - R) / (YEAR_DAYS - first.n + 1);
  const width = Math.max(1.5, slot / 2 - 1);
  let svg = f.svg + dayTicks();
  const clipped = [];
  days.forEach((day) => {
    day.bits.forEach((v, s) => {
      if (!v) return;
      const x = dayX(day.n) + (s ? 0.5 : -width - 0.5);
      const over = v > f.max;
      const top = f.y(Math.min(v, f.max));
      const h = H - B - top;
      const r = Math.min(3, width / 2, h);
      svg += `<path class="bar s${s}" d="M${x},${H - B}v${-(h - r)}q0,${-r} ${r},${-r}h${width - 2 * r}q${r},0 ${r},${r}v${h - r}z"/>`;
      if (over) {
        svg += `<line class="break" x1="${x - 1}" x2="${x + width + 1}" y1="${top + 9}" y2="${top + 5}"/>`;
        clipped.push({ x: x + width / 2, v, s });
      }
    });
    const tip = `${label(day.n)}: ${spoken.map((n, s) => `${n} ${day.bits[s] === null ? 'no stream' : fmt(day.bits[s])}`).join(', ')}`;
    svg += `<rect class="hit" x="${dayX(day.n) - slot / 2}" y="${T}" width="${slot}" height="${H - T - B}" data-tip="${esc(tip)}"/>`;
  });
  let lastX = -Infinity;
  let row = 0;
  for (const c of clipped.sort((a, b) => a.x - b.x)) {
    row = c.x - lastX < 40 ? 1 - row : 0;
    lastX = c.x;
    svg += `<text class="label" x="${c.x}" y="${T - 6 - row * 10}" text-anchor="middle">${short(c.v)}</text>`;
  }
  return wrap(
    'Bits per day',
    svg,
    [
      `Each bar is one day's bits: {accent} is ${US}, orange is ${RIVAL}.`,
      'No bar means no stream.',
      clipped.length > 0 && 'A bar with a slash runs past the top of the graph, and its value is printed above it.',
    ],
    `{Accent} bars taller than the orange bars beside them, or standing alone: ${US} closed the gap on those days.`,
  );
}

function paceChart() {
  const k = 7;
  const reqDays = dataDays.filter((n) => n < YEAR_DAYS);
  const actualDays = dataDays.filter((n) => n - first.n + 1 >= k);
  if (!reqDays.length) return '';
  const values = [...reqDays.map(requiredAt), ...actualDays.map((n) => lastDays(1, k, n))];
  // The last days of the year can demand enormous daily numbers; keep the axis readable.
  const f = frame(0, Math.min(Math.max(...values), 5 * Math.max(median(values), 1)));
  const y = (v) => f.y(Math.min(v, f.max));
  let svg = f.svg + dayTicks();
  const series = [
    { cls: 's1', text: `${US} 7-day avg`, days: actualDays, value: (n) => lastDays(1, k, n) },
    { cls: 'needed', text: 'Needed', days: reqDays, value: requiredAt },
  ];
  const ends = [];
  for (const s of series) {
    if (!s.days.length) continue;
    svg += polyline(s.days.map((n) => [dayX(n), y(s.value(n))]), s.cls);
    for (const n of s.days) svg += dot(dayX(n), y(s.value(n)), s.cls, '');
    const n = s.days.at(-1);
    ends.push({ y: y(s.value(n)), text: `${s.cls === 's1' ? '7-day avg' : 'Needed'} ${short(s.value(n))}` });
  }
  const slotW = (W - L - R) / (YEAR_DAYS - first.n + 1);
  const gapOn = (n) => (actualDays.includes(n) ? lastDays(1, k, n) - requiredAt(n) : null);
  for (const n of reqDays) {
    const diff = gapOn(n);
    if (diff === null) {
      svg += hoverSlot(dayX(n) - slotW / 2, dayX(n) + slotW / 2, `${label(n)}: needed ${fmt(requiredAt(n))} per day`);
      continue;
    }
    const prev = gapOn(n - 1);
    const tip = `${label(n)}: ${US} 7-day avg ${fmt(lastDays(1, k, n))}, needed ${fmt(requiredAt(n))} per day, ${withChange(diff, prev)}`;
    svg += hoverSlot(dayX(n) - slotW / 2, dayX(n) + slotW / 2, tip, { a: y(lastDays(1, k, n)), b: y(requiredAt(n)), diff, prev });
  }
  svg += endLabels(ends);
  return wrap(
    `Is ${US} on pace?`,
    svg,
    [
      `{Accent} is the average bits per day ${US} earned over the previous 7 days, starting on the 7th day of data.`,
      `The dashed line is how many bits per day she needed from that date to finish first, assuming ${RIVAL} keeps his year-to-date average.`,
      values.some((v) => v > f.max) && 'Values too large for the graph are held at the top.',
      HOVER_NOTE,
    ],
    'The {accent} line is at or above the dashed line. A falling dashed line also means the target is getting easier.',
  );
}

// Year totals through November and December: actual days, then a best guess to Dec 31.
function seasonChart() {
  const start = Math.max(first.n, monthStart(11));
  const actual = range(start, asOf);
  const future = left > 0 ? range(asOf, YEAR_DAYS) : [];
  const rates = [0, 1].map((s) => ({ guess: yearPace(s), low: Math.min(...monthRates(s)), high: Math.max(...monthRates(s)) }));
  const at = (s, n, kind = 'guess') => (n <= asOf ? totalAt(s, n) : total[s] + rates[s][kind] * (n - asOf));
  const values = [0, 1].flatMap((s) => [...actual.map((n) => at(s, n)), ...future.flatMap((n) => [at(s, n, 'low'), at(s, n, 'high')])]);
  const f = frame(Math.min(...values), Math.max(...values));
  const slot = (W - L - R) / (YEAR_DAYS - first.n + 1);
  const xy = (s, n, kind) => [dayX(n), f.y(at(s, n, kind))];
  let svg = f.svg + dayTicks();

  const divider = (n) => `<line class="axis" x1="${dayX(n) - slot / 2}" x2="${dayX(n) - slot / 2}" y1="${T - 14}" y2="${H - B}"/>`;
  const dec1 = monthStart(12);
  svg += divider(dec1);
  svg += `<text x="${(dayX(start) + dayX(dec1 - 1)) / 2}" y="${T - 8}" text-anchor="middle">November</text>`;
  svg += `<text x="${(dayX(dec1) + dayX(YEAR_DAYS)) / 2}" y="${T - 8}" text-anchor="middle">December</text>`;

  for (const s of [0, 1]) {
    if (!future.length) break;
    const edge = [...future.map((n) => xy(s, n, 'high')), ...[...future].reverse().map((n) => xy(s, n, 'low'))];
    svg += `<polygon class="band s${s}" points="${edge.map((p) => p.join(',')).join(' ')}"/>`;
  }
  const ends = [];
  for (const s of [0, 1]) {
    svg += polyline(actual.map((n) => xy(s, n)), `s${s}`);
    if (future.length) svg += polyline(future.map((n) => xy(s, n)), `s${s} projected`);
    for (const n of actual) svg += `<circle class="dot s${s}" cx="${dayX(n)}" cy="${f.y(at(s, n))}" r="3.5"/>`;
    if (future.length) svg += `<circle class="dot open s${s}" cx="${dayX(YEAR_DAYS)}" cy="${f.y(at(s, YEAR_DAYS))}" r="4"/>`;
    ends.push({ y: f.y(at(s, YEAR_DAYS)), text: `${names[s]} ${(at(s, YEAR_DAYS) / 1e6).toFixed(2)}M`, streamer: s });
  }
  svg += endLabels(ends, 30);
  if (future.length) {
    const x = dayX(asOf) + slot / 2;
    svg += `<line class="today" x1="${x}" x2="${x}" y1="${T}" y2="${H - B}"/>`;
    svg += `<text x="${x + 6}" y="${H - B - 8}">best guess →</text>`;
  }
  for (const n of range(start, YEAR_DAYS)) {
    const [a, b] = [at(0, n), at(1, n)];
    const tip = `${label(n)}${n > asOf ? ' (best guess)' : ''}: ${RIVAL} ${fmt(a)}, ${US} ${fmt(b)}, ${a >= b ? RIVAL : US} ahead by ${fmt(Math.abs(a - b))}`;
    const prev = n > start ? at(1, n - 1) - at(0, n - 1) : null;
    svg += hoverSlot(dayX(n) - slot / 2, dayX(n) + slot / 2, tip, { a: f.y(a), b: f.y(b), diff: b - a, prev });
  }
  return wrap(
    'November and December: the race',
    svg,
    [
      `Each line is a streamer's total bits for ${YEAR}, day by day: {accent} is ${US}, orange is ${RIVAL}.`,
      'Solid dots are real data.',
      left > 0 &&
        'The dashed lines are the best guess if each keeps their year-to-date daily average, and the shading runs from their weakest month’s pace to their best.',
      HOVER_NOTE,
      'The bottom of the graph is not 0.',
    ],
    `The space between the lines shrinks, and the {accent} line ends above the orange one on Dec 31.${left > 0 ? ' Overlapping shading would mean a win is within reach of past monthly paces.' : ''}`,
  );
}

const monthX = (i) => L + (i * (W - L - R)) / 11;
const yearMonths = range(1, 12).map((m) => {
  const known = monthTotals.find((t) => t.m === m);
  const remaining = monthEnd(m) - Math.max(asOf, monthStart(m) - 1);
  const bits = [0, 1].map((s) => (known ? known.bits[s] : 0) + (remaining > 0 ? yearPace(s) * remaining : 0));
  return { m, bits, projected: monthEnd(m) > asOf, actual: known?.bits };
});

function monthChart(title, cumulative) {
  const value = (i, s) => (cumulative ? sum(yearMonths.slice(0, i + 1).map((r) => r.bits[s])) : yearMonths[i].bits[s]);
  const f = frame(0, Math.max(...yearMonths.flatMap((_, i) => [value(i, 0), value(i, 1)])));
  let svg = f.svg;
  MONTHS.forEach((m, i) => (svg += `<text x="${monthX(i)}" y="${H - 8}" text-anchor="middle">${m}</text>`));
  const ends = [];
  [0, 1].forEach((s) => {
    const pts = yearMonths.map((r, i) => ({ i, r, v: value(i, s), at: [monthX(i), f.y(value(i, s))] }));
    const solid = pts.filter((p) => !p.r.projected);
    const dashed = pts.filter((p) => p.r.projected);
    svg += polyline(solid.map((p) => p.at), `s${s}`);
    if (dashed.length) svg += polyline([...solid.slice(-1), ...dashed].map((p) => p.at), `s${s} projected`);
    for (const p of pts) {
      svg += dot(...p.at, `s${s}${p.r.projected ? ' open' : ''}`, '');
    }
    ends.push({ y: pts.at(-1).at[1], text: `${names[s]} ${short(pts.at(-1).v)}` });
  });
  const colW = (W - L - R) / 11;
  yearMonths.forEach((r, i) => {
    const [a, b] = [value(i, 0), value(i, 1)];
    const prev = i > 0 ? value(i - 1, 1) - value(i - 1, 0) : null;
    const sofar = r.projected && r.actual ? ` (so far ${fmt(r.actual[0])} and ${fmt(r.actual[1])} in the month)` : '';
    const tip = `${MONTHS[i]}${r.projected ? ' projected' : ''}: ${RIVAL} ${fmt(a)}, ${US} ${fmt(b)}${sofar}, ${withChange(b - a, prev)}`;
    svg += hoverSlot(Math.max(L, monthX(i) - colW / 2), Math.min(W - R, monthX(i) + colW / 2), tip, { a: f.y(a), b: f.y(b), diff: b - a, prev });
  });
  svg += endLabels(ends);
  return wrap(
    title,
    svg,
    [
      cumulative
        ? `Each point is a streamer's total bits from Jan 1 through that month: {accent} is ${US}, orange is ${RIVAL}.`
        : `Each point is the bits a streamer earned in that month alone: {accent} is ${US}, orange is ${RIVAL}.`,
      left > 0 && 'Dashed lines and open dots include days that have not happened yet, estimated from each year-to-date daily average.',
      HOVER_NOTE,
    ],
    cumulative
      ? 'The two lines move closer together, and the {accent} line finishes on top in December.'
      : `The {accent} point is above the orange one: ${US} earned more that month and gained ground.`,
  );
}

// ---------- page ----------
const htmlTable = (head, rows) =>
  `<div class="scroll"><table><tr>${head.map((h) => `<th>${esc(h)}</th>`).join('')}</tr>${rows
    .map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`)
    .join('')}</table></div>`;
const avatar = (s) => (avatarData[s] ? `<img class="avatar s${s}" src="${avatarData[s]}" alt="">` : '');
const tile = (name, value, s) =>
  `<div class="tile${s === undefined ? '' : ` s${s}`}">${s === undefined ? '' : avatar(s)}<div><span>${esc(name)}</span><b>${esc(value)}</b></div></div>`;

// The goal for the rest of the month in TTS commands: each tier on its own, then one mix of the big ones. Rounded up so it covers the goal.
function dandyCard() {
  const goal = Math.round(required * left); // everything still needed by Dec 31
  if (left === 0 || goal <= 0) return '';
  // On the day of the event stream, the event card has the real goal, so this one would only confuse.
  if (EVENT.n === asOf + 1) return '';
  const streamText = streamsLeft > 0 ? `with ${streamsLeft} stream${streamsLeft === 1 ? '' : 's'} left` : 'and no streams are scheduled';
  const rows = DANDIES.map(
    (d) =>
      `<tr><td>${d.image ? `<img class="dandy" src="${d.image}" alt="">` : '<span class="dandy"></span>'}${d.plain ? d.name : `<code>${d.name}</code>`}</td><td>${fmt(d.cost)}</td><td><b>${fmt(Math.ceil(goal / d.cost))}</b></td></tr>`,
  ).join('');
  // Biggest tiers first, whole units only; whatever is left is covered with standard messages.
  const mix = [];
  let rest = goal;
  for (const d of [...DANDIES].reverse().slice(0, -1)) {
    const n = Math.floor(rest / d.cost);
    if (n > 0) mix.push(`${fmt(n)} <code>${d.name}</code>`);
    rest -= n * d.cost;
  }
  if (rest > 0) mix.push(`${fmt(Math.ceil(rest / DANDIES[0].cost))} ${DANDIES[0].name}`);
  return card(
    `<h2>The goal in dandies</h2><p class="note">To finish first, the campaign needs <b>${fmt(goal)}</b> more bits by Dec 31, ${streamText}${streamsLeft > 0 ? ` (about ${fmt(goal / streamsLeft)} per stream)` : ''}. Here is that in TTS monkeys.</p>` +
      `<div class="scroll"><table><tr><th>Command</th><th>Bits each</th><th>Needed if only this one</th></tr>${rows}</table></div>` +
      `<p class="guide"><b>Or a mix:</b> ${mix.join(' + ')} (rounded up).</p>`,
  );
}

// What the event stream has to bring in so that normal streams do the rest. Only shown until the event is in the data.
function eventCard() {
  if (left === 0 || EVENT.n <= asOf || !scheduled(EVENT.n)) return '';
  const typical = median(realStreams[1]);
  const others = streamsLeft - 1; // scheduled streams after today, not counting the event
  const base = scenarios.find((c) => c.name.includes('base case'));
  const goalFor = (c) => Math.max(0, Math.ceil(c.need - typical * others));
  const dollars = (bits) => `$${fmt(bits / 100)}`;
  const rows = scenarios.map((c) => {
    const g = goalFor(c);
    return [c.name, fmt(c.rate), fmt(g), dollars(g), fmt(Math.ceil(g / 10000)), fmt(Math.ceil(g / 100000))];
  });
  const g = goalFor(base);
  return card(
    `<h2>${esc(EVENT.name)}</h2>` +
      `<p class="note">${esc(US)} is holding ${esc(EVENT.name)}, ${EVENT.blurb}. The bits show up in the data on ${label(EVENT.n)}.</p>` +
      `<p class="guide"><b>The goal: ${fmt(g)} bits (${dollars(g)}) in that one stream.</b> That is ${fmt(Math.ceil(g / 10000))} king dandies, or ${fmt(Math.ceil(g / 100000))} superdandies.</p>` +
      `<p class="note">How it is worked out: ${esc(US)} needs ${fmt(base.need)} more bits by Dec 31 to finish first (if ${esc(RIVAL)} keeps his year average). The other ${others} scheduled streams are assumed to bring in a typical ${fmt(typical)} each (the median stream since ${label(first.n)}), which covers ${fmt(typical * others)}. ${esc(EVENT.name)} has to cover the rest. Small bits on off days are not counted, so the real goal could be a bit lower.</p>` +
      `<div class="scroll">${htmlTable(
        [`${RIVAL} pace`, 'Their per day', `${EVENT.name} goal (bits)`, 'In dollars (1 bit = 1 cent)', 'King dandies', 'Superdandies'],
        rows,
      )}</div>` +
      `<p class="note">Without it, normal streams all the way leave ${esc(US)} about ${fmt(g)} bits short of first place for the year.</p>`,
  );
}

// Shown while the last day of data is still being filled in (a stream that ran past midnight).
const PROVISIONAL = { n: doy(12, 27), text: 'Not all of the data from Money Monday is in yet. The stream ran past midnight, so the rest of its bits will show up in the data on Dec 28. Until then, totals, the gap and the goals on this page are a little too low.' };
const provisionalCard = () =>
  asOf === PROVISIONAL.n ? card(`<b>Money Monday data is not complete.</b><p class="note">${esc(PROVISIONAL.text)}</p>`) : '';

const tiles = [
  tile(`${RIVAL} total`, fmt(total[0]), 0),
  tile(`${US} total`, fmt(total[1]), 1),
  tile(gap === 0 ? 'Gap' : `${leader} ahead by`, fmt(Math.abs(gap))),
  ...(left > 0
    ? [tile('Needed per day', fmt(required)), tile(`${US} last ${Math.min(7, days.length)} days, per day`, fmt(lastDays(1, 7)))]
    : []),
].join('');

const html = `<!doctype html>
<html lang="en" data-theme="koko"><head><meta charset="utf-8">
<script>try{var t=localStorage.getItem("theme");if(["koko","snowko","hohonuts"].includes(t))document.documentElement.dataset.theme=t}catch(e){}</script>
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${YEAR} bits: ${esc(spoken.join(' vs '))}</title>
<style>
/* Three themes, picked with the buttons at the top right (and remembered in the browser):
   Koko (yellow and pink, the default), SnowKo (blue and white, her December look) and HoHoNuts (red and green).
   Cards are always a deep shade of the page color, because her accent color would disappear on the page itself. */
:root, :root[data-theme="koko"] { color-scheme: dark; --bg:#ba6392; --card:#1f1519; --ink:#ffedcb; --muted:#dccbc0; --grid:#3d2b33; --axis:#9a8189; --accent:#eec062; --accent-rgb:238,192,98; --mark:#fd5df8; --glow:rgba(255,237,203,.28); --accent-name:"yellow"; --accent-name-cap:"Yellow"; --white:#ffedcb; --on-white:#1f1519; --s0:#e06c00; --s1:var(--accent); }
:root[data-theme="snowko"] { --bg:#273aa7; --card:#142358; --ink:#f3f6fd; --muted:#c5d0f5; --grid:#2c3d7c; --axis:#8393cc; --accent:#8968f7; --accent-rgb:137,104,247; --mark:#8968f7; --glow:rgba(137,104,247,.45); --accent-name:"purple"; --accent-name-cap:"Purple"; --white:#f3f6fd; --on-white:#142358; }
:root[data-theme="hohonuts"] { --bg:#9e1b2c; --card:#0c3a27; --ink:#f8f5ee; --muted:#cfe6d8; --grid:#1d5a3f; --axis:#7fb59a; --accent:#ffd24a; --accent-rgb:255,210,74; --mark:#ffd24a; --glow:rgba(255,210,74,.45); --accent-name:"gold"; --accent-name-cap:"Gold"; --white:#f8f5ee; --on-white:#0c3a27; }
.cn::after { content:var(--accent-name); } .cnc::after { content:var(--accent-name-cap); }
.themes { display:flex; justify-content:flex-end; gap:8px; margin:0 0 10px; }
.themes button { width:38px; height:38px; padding:0; display:grid; place-items:center; font-size:20px; line-height:1; cursor:pointer; color:var(--ink); background:var(--card); border:1px solid var(--white); border-radius:50%; }
.themes button svg { width:22px; min-width:0; height:22px; }
.themes button:hover { background:rgba(var(--accent-rgb),.35); }
.themes button[aria-pressed="true"] { border:3px solid var(--accent); }
* { box-sizing:border-box; }
body { background:var(--bg) radial-gradient(ellipse 900px 420px at 50% -80px, var(--glow), transparent) no-repeat; color:var(--ink); font:14px/1.5 ui-rounded,"Nunito","Quicksand",system-ui,sans-serif; max-width:960px; margin:0 auto; padding:24px 16px 40px; }
header { display:flex; align-items:center; gap:18px; padding:18px 22px; background:var(--card); border:2px solid var(--white); border-radius:22px; }
header .avatar { width:84px; height:84px; border-width:3px; flex:none; }
h1 { font-size:23px; line-height:1.3; margin:0 0 8px; color:var(--white); }
h2 { font-size:16px; margin:0 0 4px; color:var(--white); }
h2::after { content:""; display:block; width:36px; height:3px; margin-top:5px; border-radius:2px; background:var(--mark); }
.pill { display:inline-block; margin:0; padding:2px 12px; border-radius:99px; background:var(--accent); color:var(--on-white); font-weight:700; font-size:12px; }
.card { background:var(--card); border:1px solid var(--white); border-radius:18px; padding:16px 18px; margin-top:16px; }
.note { color:var(--muted); margin:6px 0; }
.guide { color:var(--muted); font-size:12px; margin:8px 0 0; } .guide + .guide { margin-top:3px; } .guide b { color:var(--white); }
ul { padding-left:20px; margin:0; } li { margin:3px 0; } li::marker { color:var(--mark); }
.tiles { display:flex; flex-wrap:wrap; gap:10px; margin-top:16px; }
.tile { flex:1 1 160px; display:flex; align-items:center; gap:12px; background:var(--card); border:1px solid var(--white); border-radius:16px; padding:10px 16px; }
.tile.s0, .tile.s1 { flex-basis:calc(50% - 40px); } .tile.s0 { border:2px solid var(--s0); }
.tile.s1 { border:2px solid var(--accent); }
.tile span { display:block; color:var(--muted); font-size:12px; } .tile b { font-size:22px; }
.avatar { width:48px; height:48px; border-radius:50%; border:2px solid var(--s0); background:var(--s0); object-fit:cover; }
.avatar.s1 { border-color:var(--accent); background:var(--card); }
.avatar-bg.s0 { fill:var(--s0); } .avatar-bg.s1 { fill:var(--card); }
.avatar-ring { fill:none; stroke-width:2; } .avatar-ring.s0 { stroke:var(--s0); } .avatar-ring.s1 { stroke:var(--s1); }
.legend { display:flex; justify-content:center; gap:24px; width:max-content; margin:22px auto 0; padding:8px 20px; background:var(--card); border:1px solid var(--white); border-radius:99px; font-weight:700; }
.legend span { display:flex; align-items:center; gap:8px; } .legend .avatar { width:28px; height:28px; }
.key { display:inline-block; width:22px; height:4px; border-radius:2px; }
.scroll { overflow-x:auto; }
code { background:rgba(var(--accent-rgb),.25); border-radius:6px; padding:1px 6px; font-size:13px; }
.dandy { display:inline-block; width:40px; height:40px; object-fit:contain; vertical-align:middle; margin-right:10px; }
svg { width:100%; min-width:640px; height:auto; display:block; } svg text { fill:var(--muted); font-size:11px; } svg .label { fill:var(--ink); }
.grid { stroke:var(--grid); } .axis { stroke:var(--axis); }
.line { fill:none; stroke-width:2.5; stroke-linejoin:round; stroke-linecap:round; }
.line.projected, .line.needed { stroke-dasharray:6 5; }
.line.s0 { stroke:var(--s0); } .line.s1 { stroke:var(--s1); } .line.neutral { stroke:var(--ink); } .line.needed { stroke:var(--muted); }
.dot { stroke:var(--card); stroke-width:1.5; }
.dot.s0, .bar.s0 { fill:var(--s0); } .dot.s1, .bar.s1 { fill:var(--s1); } .dot.neutral { fill:var(--ink); } .dot.needed { fill:var(--muted); }
.dot.open { fill:var(--card); stroke-width:2; } .dot.open.s0 { stroke:var(--s0); } .dot.open.s1 { stroke:var(--s1); } .dot.open.neutral { stroke:var(--ink); }
.break { stroke:var(--card); stroke-width:2; }
.band.s0 { fill:var(--s0); fill-opacity:.18; } .band.s1 { fill:var(--s1); fill-opacity:.18; }
.today { stroke:var(--muted); stroke-dasharray:2 3; }
.slot .cmp { display:none; pointer-events:none; } .slot:hover .cmp { display:block; }
.cmp line { stroke-width:3; stroke-linecap:round; } .cmp circle { stroke:none; }
.cmp text { font-size:11px; font-weight:600; paint-order:stroke; stroke:var(--card); stroke-width:4px; stroke-linejoin:round; } .cmp text.big { font-size:13px; font-weight:800; }
.cmp.up line, .cmp.up circle { stroke:#3ddc84; fill:#3ddc84; } .cmp.up text { fill:#3ddc84; }
.cmp.down line, .cmp.down circle { stroke:#ff6b6b; fill:#ff6b6b; } .cmp.down text { fill:#ff6b6b; }
.cmp.flat line, .cmp.flat circle { stroke:var(--ink); fill:var(--ink); } .cmp.flat text { fill:var(--ink); }
.hit { fill:transparent; } .hit:hover { fill:var(--ink); fill-opacity:.07; }
table { width:100%; border-collapse:collapse; font-variant-numeric:tabular-nums; margin-top:8px; }
th { color:var(--muted); font-size:12px; }
td,th { text-align:right; padding:5px 10px; border-bottom:1px solid var(--grid); white-space:nowrap; }
td:first-child, th:first-child { text-align:left; padding-left:0; }
tr:last-child td { border-bottom:0; }
tr:hover td { background:rgba(var(--accent-rgb),.22); }
#tip { position:fixed; display:none; pointer-events:none; background:var(--white); color:var(--on-white); font-weight:600; padding:5px 10px; border-radius:8px; font-size:12px; max-width:320px; }
</style></head><body>
<nav class="themes" aria-label="Color theme">
<button type="button" data-theme-pick="koko" title="Koko theme (yellow and pink)" aria-label="Koko theme">🐵</button>
<button type="button" data-theme-pick="snowko" title="SnowKo theme (blue and white)" aria-label="SnowKo theme"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10" fill="#f3f6fd" stroke="#9fb3e8" stroke-width="1.5"/><path d="M5.5 15.5a8 8 0 0 0 13 0" fill="none" stroke="#b9c8f0" stroke-width="2" stroke-linecap="round"/><circle cx="8.5" cy="8.5" r="2.2" fill="#fff"/></svg></button>
<button type="button" data-theme-pick="hohonuts" title="HoHoNuts theme (red and green)" aria-label="HoHoNuts theme">🎄</button>
</nav>
<header>${avatar(1)}<div><h1>${esc(headline)}</h1>${headlineNote ? `
<p class="note">${esc(headlineNote)}</p>` : ''}
<p class="pill">Data through ${label(asOf)}, ${YEAR} · ${daysText(left)} left</p></div></header>
${card(`<b>About the dates: this data runs one day behind.</b><p class="note">Bits show up in our data the day after they are given. A date on this page is the day the bits showed up in the data, not the day they were given.</p><p class="note"><b>Example:</b> bits given during the stream on Friday, Dec 4 are charted under Dec 5.</p>`)}
${provisionalCard()}
<div class="tiles">${tiles}</div>
${card(`<ul>${findings.map((f) => `<li>${esc(f)}</li>`).join('')}</ul>`)}
${dandyCard()}
${eventCard()}
<p class="legend">${names.map((n, s) => `<span>${avatar(s)}<i class="key" style="background:var(--s${s})"></i>${esc(n)}</span>`).join('')}</p>
${seasonChart()}
${paceChart()}
${gapChart()}
${dailyChart()}
${monthChart(`Bits per month, ${YEAR}`, false)}
${monthChart(`Running total, ${YEAR}`, true)}
${
  left > 0
    ? card(`<h2>What ${esc(US)} needs, by how ${esc(RIVAL)} does from here</h2>${htmlTable(
        [`${RIVAL} pace`, 'Their per day', 'Their year total', `${US} still needs`, 'Needed per day'],
        scenarios.map((s) => [s.name, fmt(s.rate), fmt(s.final), fmt(s.need), fmt(s.perDay)]),
      )}`) +
      card(`<h2>Where ${esc(US)} finishes at past paces</h2><p class="note">Compared with the ${esc(RIVAL)} base case. A positive margin means ${esc(US)} finishes first.</p>${htmlTable(
        [`${US} pace`, 'Per day', 'Year total', 'Finish margin'],
        paces.map((p) => [p.name, fmt(p.rate), fmt(p.final), signed(p.margin)]),
      )}`)
    : ''
}
${card(`<h2>Daily data</h2><p class="note">Daily figures show the trend. They can add up to a little less than the monthly totals, which are the more accurate count, so totals and the lead come from the monthly figures.</p>${htmlTable(
  ['Date', ...names, `${RIVAL} lead`],
  [...days].reverse().map((d) => [label(d.n), ...d.bits.map((v) => (v === null ? '-' : fmt(v))), fmt(gapAt(d.n))]),
)}`)}
${card(`<h2>Monthly data</h2>${htmlTable(
  ['Month', ...names],
  [
    ...monthTotals.map((t) => [`${MONTHS[t.m - 1]}${t.complete ? '' : ' (so far)'}`, ...t.bits.map(fmt)]),
    ['Total', ...total.map(fmt)],
  ],
)}`)}
<div id="tip"></div>
<script>
const root = document.documentElement;
const picks = document.querySelectorAll('[data-theme-pick]');
const showTheme = () => picks.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.themePick === root.dataset.theme)));
picks.forEach((b) => b.addEventListener('click', () => {
  root.dataset.theme = b.dataset.themePick;
  try { localStorage.setItem('theme', b.dataset.themePick); } catch (e) {}
  showTheme();
}));
showTheme();
const tip = document.getElementById('tip');
document.addEventListener('pointermove', (e) => {
  const text = e.target.dataset && e.target.dataset.tip;
  tip.style.display = text ? 'block' : 'none';
  if (!text) return;
  tip.textContent = text;
  tip.style.left = Math.max(4, Math.min(e.clientX + 12, innerWidth - tip.offsetWidth - 8)) + 'px';
  tip.style.top = (e.clientY + 14) + 'px';
});
</script>
</body></html>
`;

const out = path.join(__dirname, 'index.html');
fs.writeFileSync(out, html.replaceAll('{accent}', '<span class="cn"></span>').replaceAll('{Accent}', '<span class="cnc"></span>'));
console.log(`\nCharts written to ${out}`);
