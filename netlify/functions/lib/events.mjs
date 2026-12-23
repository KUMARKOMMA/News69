import * as cheerio from "cheerio";
import { fetchPublicPage } from "./feed-fetch.mjs";
import snapshot from "./calendar_snapshot.json" with { type: "json" };
import { readJSON, writeJSON } from "./store.mjs";

const BANKS = {
  Fed: ["US", "America/New_York", "https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm"],
  ECB: ["Europe", "Europe/Berlin", "https://www.ecb.europa.eu/press/calendars/mgcgc/html/index.en.html"],
  BoJ: ["Asia", "Asia/Tokyo", "https://www.boj.or.jp/en/mopo/mpmsche_minu/index.htm"],
  RBI: ["India", "Asia/Kolkata", "https://www.rbi.org.in/scripts/BS_PressReleaseDisplay.aspx?prid=62422"],
};
const MONTHS = Object.fromEntries(["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"].map((month, index) => [month, index + 1]));
const EARNINGS_SYMBOLS = (process.env.EARNINGS_SYMBOLS || "AAPL,MSFT,NVDA,AMZN,GOOGL,META,TSLA").split(",").map((x) => x.trim().toUpperCase()).filter(Boolean).slice(0, 20);

const nowIso = () => new Date().toISOString();
function eventFor(bank, day) {
  const [region, timezone, source_url] = BANKS[bank];
  return { id: `${bank}-${day}`, title: `${bank} policy decision`, kind: "central_bank", region, date: day, starts_at: null, timezone, source: bank, source_url, status: "scheduled", verified_at: nowIso(), note: "Decision day; exact release time not specified here. Schedule may change." };
}
function validDate(year, month, day) {
  const value = new Date(Date.UTC(year, month - 1, day));
  if (value.getUTCFullYear() !== year || value.getUTCMonth() !== month - 1 || value.getUTCDate() !== day) return null;
  return value.toISOString().slice(0, 10);
}
function parseBank(bank, html) {
  const $ = cheerio.load(html);
  const days = new Set();
  if (bank === "Fed") {
    $(".fomc-meeting").each((_index, node) => {
      const heading = $(node).closest(".panel").find(".panel-heading h4").first().text();
      const year = Number(heading.match(/(20\d{2})\s+FOMC/i)?.[1]);
      const monthText = $(node).find(".fomc-meeting__month").text().split("/").at(-1)?.trim().slice(0, 3).toLowerCase();
      const numberText = $(node).find(".fomc-meeting__date").text().match(/\d+/g)?.at(-1);
      const month = MONTHS[monthText];
      const day = validDate(year, month, Number(numberText));
      if (year && month && day) days.add(day);
    });
  } else if (bank === "ECB") {
    $("dt").each((_index, node) => {
      const definition = $(node).next("dd").text();
      if (/monetary policy/i.test(definition) && /Day 2/i.test(definition)) {
        const match = $(node).text().trim().match(/^(\d{2})\/(\d{2})\/(20\d{2})$/);
        if (match) days.add(validDate(Number(match[3]), Number(match[2]), Number(match[1])));
      }
    });
  } else if (bank === "BoJ") {
    $("table").each((_index, table) => {
      const year = Number($(table).find("caption").text().match(/20\d{2}/)?.[0]);
      if (!year) return;
      $(table).find("tbody tr").each((_row, row) => {
        const cell = $(row).find("td").first().text().replace(/\[.*?\]/g, "");
        const month = MONTHS[cell.match(/^\s*([A-Za-z]+)/)?.[1]?.slice(0, 3).toLowerCase()];
        const dayText = cell.match(/\b(\d{1,2})\b/g)?.at(-1);
        const day = validDate(year, month, Number(dayText));
        if (day) days.add(day);
      });
    });
  } else if (bank === "RBI") {
    const content = $("body").text().replace(/\s+/g, " ");
    if (!/Meeting Schedule/i.test(content) || !/Monetary Policy Committee/i.test(content)) throw new Error("RBI schedule not present");
    const pattern = /\b(January|February|March|April|May|June|July|August|September|October|November|December)\s+([\d,\s]+(?:and\s+\d+)?)\s*,?\s*(20\d{2})/gi;
    for (const match of content.matchAll(pattern)) {
      const month = MONTHS[match[1].slice(0, 3).toLowerCase()];
      const dayText = match[2].match(/\d+/g)?.at(-1);
      const day = validDate(Number(match[3]), month, Number(dayText));
      if (day) days.add(day);
    }
  }
  if (!days.size) throw new Error("Calendar format changed or no dates returned");
  return [...days].sort().map((day) => eventFor(bank, day));
}

async function fetchJson(url, headers = {}) {
  const body = await fetchPublicPage(url, [new URL(url).hostname], 7000, { "User-Agent": "Mozilla/5.0 News69/2.0", Accept: "application/json,text/html,*/*", ...headers });
  return { ok: true, status: 200, text: async () => body, json: async () => JSON.parse(body) };
}

function localDate(timezone) {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date());
  return `${parts.find((part) => part.type === "year").value}-${parts.find((part) => part.type === "month").value}-${parts.find((part) => part.type === "day").value}`;
}
function upcoming(events) {
  return events.filter((event) => {
    const today = localDate(event.timezone || "Asia/Kolkata");
    const latest = new Date(Date.parse(`${today}T00:00:00Z`) + 366 * 86_400_000).toISOString().slice(0, 10);
    return event.date >= today && event.date <= latest;
  }).sort((a, b) => `${a.date}|${a.title}`.localeCompare(`${b.date}|${b.title}`));
}

async function bankLoad(bank, previous) {
  const [region, timezone, source_url] = BANKS[bank];
  try {
    const response = await fetchJson(source_url);
    const events = parseBank(bank, await response.text());
    return { events, source: { name: bank, status: "ok", checked_at: nowIso() } };
  } catch {
    const recent = (previous?.events || []).filter((event) => event.source === bank && Date.now() - Date.parse(event.verified_at || 0) < 7 * 86_400_000);
    const events = recent.length ? recent : (snapshot.events || []).filter((event) => event.id.startsWith(`${bank}-`));
    return { events: events.map((event) => ({ ...event, status: "snapshot", note: "Saved schedule; live source unavailable. Check the linked source." })), source: { name: bank, status: "unavailable", checked_at: nowIso(), note: events.length ? "Showing dated saved schedule" : "No schedule available" } };
  }
}

// The US quote summary JSON endpoint requires authorization. Read the
// public, labeled estimate instead, matching the security and a single date.
// Never guess from a price timestamp, a date range or another ticker.
async function publicEarnings(symbol) {
  const url = "https://finance.yahoo.com/quote/" + encodeURIComponent(symbol) + "/";
  // Only the page title and the complete, short quote row are needed.
  const complete = (html, offset) => /title="Earnings Date(?: \(est\.\))?"[\s\S]{0,600}?<\/li>/i
    .test(html.slice(Math.max(0, offset - 650)));
  const html = await fetchPublicPage(url, ["finance.yahoo.com"], 7000, {Accept:"text/html"}, complete);
  const title = /<title[^>]*>([^<]{1,400})<\/title>/i.exec(html)?.[1] || "";
  if (!title.includes("(" + symbol + ")")) throw new Error("Invalid earnings calendar");
  const label = /title="Earnings Date(?: \(est\.\))?"/i.exec(html);
  if (!label) throw new Error("No earnings dates returned");
  const end = html.indexOf("</li>", label.index);
  if (end < 0 || end - label.index > 600) throw new Error("Invalid earnings calendar");
  const row = html.slice(label.index, end);
  const dates = [...row.matchAll(/title="([A-Z][a-z]{2}) (\d{1,2}), (20\d{2})"/g)];
  const match = dates.length === 1 && dates[0];
  const date = match && validDate(+match[3], MONTHS[match[1].toLowerCase()], +match[2]);
  if (!date) throw new Error("No earnings dates returned");
  const result = upcoming([{id:`earnings-${symbol}-${date}`, title:symbol+" earnings", kind:"earnings",
    region:"US", date, starts_at:null, timezone:"America/New_York", source:"Yahoo Finance",
    source_url:url, status:"estimated", verified_at:nowIso(),
    note:"Provider estimate; confirm with company investor relations."}]);
  if (!result.length) throw new Error("No earnings dates returned");
  return result;
}

async function earnings(symbol) {
  if (!/\.(NS|BO)$/.test(symbol)) return publicEarnings(symbol);
  const url = `https://query1.finance.yahoo.com/v10/finance/quoteSummary/${encodeURIComponent(symbol)}?modules=calendarEvents`;
  const response = await fetchJson(url);
  const payload = await response.json();
  const rows = payload?.quoteSummary?.result?.[0]?.calendarEvents?.earnings?.earningsDate || [];
  const india = symbol.endsWith(".NS") || symbol.endsWith(".BO");
  const timezone = india ? "Asia/Kolkata" : "America/New_York";
  const values = rows.map((entry) => Number(entry.raw)).filter(Number.isFinite);
  const events = values.map((stamp) => {
    const date = new Date(stamp * 1000).toLocaleDateString("en-CA", { timeZone: timezone });
    return { id: `earnings-${symbol}-${date}`, title: `${symbol.replace(/\.(NS|BO)$/, "")} earnings`, kind: "earnings", region: india ? "India" : "US", date, starts_at: null, timezone, source: "Yahoo Finance", source_url: `https://finance.yahoo.com/quote/${encodeURIComponent(symbol)}/calendar/`, status: "estimated", note: "Provider estimate; confirm with company investor relations.", verified_at: nowIso() };
  });
  const upcomingDates = upcoming(events);
  if (!upcomingDates.length) throw new Error("No earnings dates returned");
  return upcomingDates;
}

async function indiaEarnings() {
  const response = await fetchJson("https://www.nseindia.in/api/event-calendar?index=equities", { Accept: "application/json,text/plain,*/*", Referer: "https://www.nseindia.com/" });
  const rows = await response.json();
  if (!Array.isArray(rows)) throw new Error("NSE response not a list");
  const events = rows.slice(0, 5000).filter((row) => /financial result/i.test(String(row.purpose || row.bm_purpose || ""))).map((row) => {
    const match = String(row.date || row.bm_date || "").match(/^(\d{1,2})-([A-Za-z]{3})-(20\d{2})$/);
    if (!match) return null;
    const day = validDate(Number(match[3]), MONTHS[match[2].toLowerCase()], Number(match[1]));
    if (!day) return null;
    return { id: `earnings-India-${row.symbol || row.bm_symbol}-${day}`, title: `${row.symbol || row.bm_symbol} financial results`, kind: "earnings", region: "India", date: day, starts_at: null, timezone: "Asia/Kolkata", source: "NSE India", source_url: "https://www.nseindia.in/companies-listing/corporate-filings-event-calendar", status: "scheduled", verified_at: nowIso(), note: "Company board meeting to consider financial results; release time is not confirmed." };
  }).filter(Boolean);
  return events;
}


function calendarError(error) {
  const message = String(error?.message || '');
  const status = /HTTP (\d{3})/.exec(message);
  if (status) return 'HTTP_' + status[1];
  if (message === 'No earnings dates returned') return 'NoUpcomingDate';
  if (/Invalid earnings calendar/.test(message) || error?.name === 'SyntaxError') return 'InvalidCalendar';
  return error?.name === 'TimeoutError' ? 'Timeout' : 'ProviderUnavailable';
}

async function nasdaqEarnings() {
  const today = localDate("America/New_York");
  const days = Array.from({length:14}, (_, i) => new Date(Date.parse(today + "T12:00:00Z") + i * 86400000).toISOString().slice(0,10));
  const events = [];
  let checked = 0;
  const failures = {}, checkedDates = new Set();
  // Bound provider concurrency; fetch each day once for all configured symbols.
  for (let i = 0; i < days.length; i += 3) {
    await Promise.all(days.slice(i, i+3).map(async date => {
      try {
        const response = await fetchJson("https://api.nasdaq.com/api/calendar/earnings?date=" + date);
        const payload = await response.json();
        const rows = payload?.data?.rows;
        const emptyDay = rows === null && payload?.status?.rCode === 200 && Boolean(payload?.data?.asOf);
        if (!Array.isArray(rows) && !emptyDay) throw new Error("Invalid earnings calendar");
        checked++;
        checkedDates.add(date);
        for (const row of rows || []) {
          const symbol = String(row.symbol || "").toUpperCase();
          if (!EARNINGS_SYMBOLS.includes(symbol)) continue;
          events.push({id:`earnings-${symbol}-${date}`, title:symbol + " earnings", kind:"earnings", region:"US",
            date, starts_at:null, timezone:"America/New_York", source:"Nasdaq",
            source_url:"https://www.nasdaq.com/market-activity/earnings",
            status:"estimated", verified_at:nowIso(), note:"Nasdaq calendar estimate; confirm with company investor relations. Fallback coverage: next 14 days."});
        }
      } catch (error) {
        const reason = calendarError(error);
        failures[reason] = (failures[reason] || 0) + 1;
      }
    }));
    // Three identical transport failures are sufficient evidence of an
    // outage. A rate limit also ends this pass. Unchecked dates stay unknown.
    if (failures.HTTP_429 || (!checked && Object.values(failures).some(n => n >= 3))) break;
  }
  return {events, complete:checked === days.length, checked, failures, checkedDates};
}

export async function getEvents(force = false) {
  const previous = await readJSON("market:events", null);
  if (!force && previous && Date.now() - Date.parse(previous.updated_at || 0) < 3_600_000) {
    return { ...previous, events: upcoming(previous.events || []) };
  }
  const banks = await Promise.all(Object.keys(BANKS).map((bank) => bankLoad(bank, previous)));
  const symbols = [];
  // Bound concurrent page bodies, especially when the US site is slow.
  for (let offset = 0; offset < EARNINGS_SYMBOLS.length; offset += 2) {
    symbols.push(...await Promise.all(EARNINGS_SYMBOLS.slice(offset, offset+2).map(async (symbol) => {
      const region = /\.(NS|BO)$/.test(symbol) ? 'India' : 'US';
      const source = {region, name:symbol + " earnings", checked_at:nowIso()};
      try {
        return {events:await earnings(symbol), source:{...source, status:"ok"}};
      } catch (error) {
        const events = (previous?.events || []).filter(event => event.id.startsWith("earnings-" + symbol + "-"));
        return {events:events.map(event => ({...event, status:"stale"})),
          source:{...source, primary_failure:calendarError(error), status:"unavailable"}};
      }
    })));
  }
  const failedUS = symbols.filter((group, index) => group.source.status !== "ok" && !/\.(NS|BO)$/.test(EARNINGS_SYMBOLS[index]));
  if (failedUS.length) {
    const fallback = await nasdaqEarnings();
    for (const group of failedUS) {
      const symbol = group.source.name.split(" ")[0];
      const found = fallback.events.filter(event => event.id.startsWith("earnings-" + symbol + "-"));
      // Only supersede saved estimates for dates the fallback actually checked.
      group.events = group.events.filter(event => !fallback.checkedDates.has(event.date));
      group.events.push(...found);
      group.source = {...group.source, name:symbol + ' earnings (Nasdaq fallback)',
        status:fallback.complete ? 'ok' : fallback.checked ? 'partial' : 'unavailable',
        region:'US', days_checked:fallback.checked, fallback_failures:fallback.failures,
        checked_at:nowIso(), note:'Yahoo did not supply a usable date. Nasdaq checked ' +
          fallback.checked + ' of 14 days. Dates beyond this window are unconfirmed.'};
    }
  }
  let india = { events: [], source: { name: "India earnings (NSE)", status: "unavailable", checked_at: nowIso() } };
  try { india = { events: await indiaEarnings(), source: { name: "India earnings (NSE)", status: "ok", checked_at: nowIso() } }; }
  catch { india.events = (previous?.events || []).filter((event) => event.kind === "earnings" && event.region === "India").map(event => ({...event, status:"stale"})); }
  const groups = [...banks, ...symbols, india];
  const events = upcoming(groups.flatMap((group) => group.events));
  const sources = groups.map((group) => group.source);
  const good = sources.filter((item) => item.status === "ok").length;
  const result = { events, sources, updated_at: good ? nowIso() : previous?.updated_at || null, status: good === sources.length ? "ok" : events.length ? "degraded" : "unavailable" };
  // Persist failure metadata too. An unsuccessful check never advances updated_at.
  await writeJSON("market:events", result);
  return result;
}


