import { readJSON, writeJSON } from "./store.mjs";
import { itemsFromXml } from "./news.mjs";
import { fetchFeed } from "./feed-fetch.mjs";

export const INSTRUMENTS = [
  ["sp500", "S&P 500", "^GSPC", "US", "America/New_York", "USD", "index", "points"],
  ["nasdaq", "Nasdaq", "^IXIC", "US", "America/New_York", "USD", "index", "points"],
  ["dow", "Dow Jones", "^DJI", "US", "America/New_York", "USD", "index", "points"],
  ["sox", "PHLX Semiconductor", "^SOX", "US", "America/New_York", "USD", "index", "points"],
  ["nikkei", "Nikkei 225", "^N225", "Asia", "Asia/Tokyo", "JPY", "index", "points"],
  ["hangseng", "Hang Seng", "^HSI", "Asia", "Asia/Hong_Kong", "HKD", "index", "points"],
  ["ftse", "FTSE 100", "^FTSE", "Europe", "Europe/London", "GBP", "index", "points"],
  ["dax", "DAX", "^GDAXI", "Europe", "Europe/Berlin", "EUR", "index", "points"],
  ["sensex", "Sensex", "^BSESN", "India", "Asia/Kolkata", "INR", "index", "points"],
  ["nifty", "Nifty 50", "^NSEI", "India", "Asia/Kolkata", "INR", "index", "points"],
  ["giftnifty", "GIFT Nifty futures", "NIFTY", "India", "Asia/Kolkata", "USD", "index", "points"],
  ["usdinr", "USD/INR", "INR=X", "India", "Asia/Kolkata", "INR", "asset", "INR/USD"],
  ["wti", "WTI Crude", "CL=F", "Macro", "America/New_York", "USD", "asset", "USD/bbl"],
  ["brent", "Brent Crude", "BZ=F", "Macro", "America/New_York", "USD", "asset", "USD/bbl"],
  ["gold", "Gold", "GC=F", "Macro", "America/New_York", "USD", "asset", "USD/oz"],
  ["silver", "Silver futures", "SI=F", "Macro", "America/New_York", "USD", "asset", "USD/troy oz"],
  ["naturalgas", "Natural gas futures", "NG=F", "Macro", "America/New_York", "USD", "asset", "USD/MMBtu"],
  ["bitcoin", "Bitcoin", "BTC-USD", "Macro", "UTC", "USD", "asset", "USD"],
  ["dollar", "Dollar Index", "DX-Y.NYB", "Macro", "America/New_York", "USD", "asset", "points"],
];

async function chart(symbol, range = "1d", interval = "5m", period1 = null, period2 = null) {
  const args = new URLSearchParams({ range, interval, events: "history" });
  if (period1) { args.delete("range"); args.set("period1", String(period1)); args.set("period2", String(period2)); }
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?${args}`;
  const response = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0 News69/2.0", Accept: "application/json" }, signal: AbortSignal.timeout(7000) });
  if (!response.ok) throw new Error(`Quote provider HTTP ${response.status}`);
  const payload = await response.json();
  const result = payload?.chart?.result?.[0];
  if (!result) throw new Error("No quote data from provider");
  return result;
}

async function fyersQuote(instrument) {
  const symbols = { nifty: "NSE:NIFTY50-INDEX", sensex: "BSE:SENSEX-INDEX" };
  const symbol = symbols[instrument[0]];
  if (!symbol) return null;
  const clientId = process.env.FYERS_CLIENT_ID || "";
  const accessToken = process.env.FYERS_ACCESS_TOKEN || "";
  if (!clientId || !accessToken) throw new Error("FYERS credentials are not configured");
  const response = await fetch(`https://api-t1.fyers.in/data/quotes?symbols=${encodeURIComponent(symbol)}`, {
    headers: { Authorization: `${clientId}:${accessToken}`, Accept: "application/json" }, signal: AbortSignal.timeout(7000),
  });
  if (!response.ok) throw new Error("FYERS quote unavailable");
  const payload = await response.json();
  if (payload?.s !== "ok") throw new Error("FYERS authorization or quote failure");
  const item = payload.d?.find((entry) => entry.n === symbol && entry.s === "ok");
  const value = item?.v || {};
  const finite = (raw) => raw == null || raw === "" ? null : Number.isFinite(Number(raw)) ? Number(raw) : null;
  const price = finite(value.lp), previous = finite(value.prev_close_price);
  const epoch = finite(value.tt);
  if (!Number.isFinite(price)) throw new Error("FYERS quote missing");
  return {
    id: instrument[0], name: instrument[1], symbol: instrument[2], region: instrument[3], timezone: instrument[4], currency: instrument[5], kind: instrument[6], unit: instrument[7],
    price, previous_close: Number.isFinite(previous) ? previous : null,
    change: Number.isFinite(previous) ? price - previous : null,
    change_percent: Number.isFinite(previous) && previous !== 0 ? (price / previous - 1) * 100 : null,
    observed_at: Number.isFinite(epoch) ? new Date(epoch * 1000).toISOString() : null,
    fetched_at: new Date().toISOString(), session_close: null, market_state: "unknown", provider: "fyers", status: "ok", stale: false,
    delay_note: "FYERS · exchange timestamp when supplied", change_basis: "previous session close",
  };
}

async function giftNifty(instrument) {
  const response = await fetch("https://www.nseix.com/api/streamer-market-watch/", { headers: { Accept: "application/json", "User-Agent": "Mozilla/5.0 News69/2.0" }, signal: AbortSignal.timeout(7000) });
  if (!response.ok) throw new Error("NSE IX quote unavailable");
  const payload = await response.json();
  const now = new Date();
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  const rows = (payload.MBP_data_Market_Watch || []).flatMap((group) => group.token_data || []).filter((row) => row.SYMBOL === "NIFTY" && ["FUTIDX", "Index Futures"].includes(row.INSTRUMENTTYPE)).map((row) => {
    const expiry = row.EXPIRYDATE?.match(/^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/);
    const month = expiry && { jan: "01", feb: "02", mar: "03", apr: "04", may: "05", jun: "06", jul: "07", aug: "08", sep: "09", oct: "10", nov: "11", dec: "12" }[expiry[2].toLowerCase()];
    const expiryDay = expiry && month ? `${expiry[3]}-${month}-${expiry[1].padStart(2, "0")}` : "";
    const observedMatch = row.LTT?.match(/^(\d{1,2})-([A-Za-z]{3})-(\d{4}) (\d{2}:\d{2}:\d{2})$/);
    const observedMonth = observedMatch && { jan: "01", feb: "02", mar: "03", apr: "04", may: "05", jun: "06", jul: "07", aug: "08", sep: "09", oct: "10", nov: "11", dec: "12" }[observedMatch[2].toLowerCase()];
    const observed = observedMatch && observedMonth ? new Date(`${observedMatch[3]}-${observedMonth}-${observedMatch[1].padStart(2, "0")}T${observedMatch[4]}+05:30`) : null;
    const price = Number(row.LASTPRICE);
    if (!expiryDay || expiryDay < today || !Number.isFinite(price) || price <= 0 || !observed || observed.getTime() > now.getTime() + 600_000) return null;
    return { expiry: expiryDay, row, price, observed };
  }).filter(Boolean).sort((a, b) => a.expiry.localeCompare(b.expiry));
  const chosen = rows[0];
  if (!chosen) throw new Error("No usable GIFT Nifty futures quote");
  const previous = Number(chosen.row.CLOSE);
  const instrumentData = { id: instrument[0], name: instrument[1], symbol: instrument[2], region: instrument[3], timezone: instrument[4], currency: instrument[5], kind: instrument[6], unit: instrument[7] };
  return { ...instrumentData, price: chosen.price, previous_close: Number.isFinite(previous) ? previous : null, change: Number.isFinite(Number(chosen.row.CHANGE)) ? Number(chosen.row.CHANGE) : null, change_percent: Number.isFinite(Number(chosen.row.PERCHANGE)) ? Number(chosen.row.PERCHANGE) : null, observed_at: chosen.observed.toISOString(), fetched_at: now.toISOString(), session_close: null, market_state: "unknown", provider: "NSE IX", status: "ok", stale: now.getTime() - chosen.observed.getTime() > 900_000, contract_expiry: chosen.expiry, source_url: "https://www.nseix.com/", delay_note: `NSE IX public feed · may be delayed · futures expiry ${chosen.expiry}`, change_basis: "previous session close" };
}

async function mapLimit(items, limit, mapper) {
  const output = new Array(items.length); let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) { const index = next++; if (index >= items.length) return; output[index] = await mapper(items[index], index); }
  }));
  return output;
}

function fromChart(meta, result, instrument) {
  const quote = result.indicators?.quote?.[0] || {};
  const closes = (quote.close || []).filter((value) => Number.isFinite(value));
  const price = Number.isFinite(meta.regularMarketPrice) ? meta.regularMarketPrice : closes.at(-1);
  const previous = Number.isFinite(meta.previousClose) ? meta.previousClose : meta.chartPreviousClose;
  const stamp = meta.regularMarketTime || result.timestamp?.at(-1);
  const regular = meta.currentTradingPeriod?.regular || {};
  const now = Date.now() / 1000;
  const state = instrument[0] === "bitcoin" ? "24/7" : regular.start && regular.end ? (now >= regular.start && now < regular.end ? "open" : "closed") : "unknown";
  const instrumentData = { id: instrument[0], name: instrument[1], symbol: instrument[2], region: instrument[3], timezone: instrument[4], currency: instrument[5], kind: instrument[6], unit: instrument[7] };
  if (!Number.isFinite(price) || !stamp) throw new Error("Provider returned no usable quote");
  const lows = (quote.low || []).filter(Number.isFinite), highs = (quote.high || []).filter(Number.isFinite);
  return { ...instrumentData, price, previous_close: previous, change: Number.isFinite(previous) ? price - previous : null, change_percent: Number.isFinite(previous) && previous !== 0 ? (price / previous - 1) * 100 : null, observed_at: new Date(stamp * 1000).toISOString(), fetched_at: new Date().toISOString(), session_close: regular.end ? new Date(regular.end * 1000).toISOString() : null, market_state: state, session_low: lows.length ? Math.min(...lows) : null, session_high: highs.length ? Math.max(...highs) : null, provider: "Yahoo Finance", status: "ok", stale: false, delay_note: "Yahoo Finance · may be delayed", change_basis: instrument[0] === "bitcoin" ? "previous daily close (UTC)" : "previous session close" };
}

export async function getQuotes(scope = null) {
  const key = scope ? "market:quotes:" + scope : "market:quotes";
  const old = await readJSON(key, null);
  const quotes = await mapLimit(scope ? INSTRUMENTS.filter(item => (item[6] === "asset" ? "assets" : "markets") === scope) : INSTRUMENTS, 6, async (instrument) => {
    try {
      if (instrument[0] === "giftnifty") return await giftNifty(instrument);
      if (process.env.QUOTE_PROVIDER === "fyers" && ["nifty", "sensex"].includes(instrument[0])) return await fyersQuote(instrument);
      const result = await chart(instrument[2]);
      return fromChart(result.meta, result, instrument);
    } catch (error) {
      const previous = old?.quotes?.find((quote) => quote.id === instrument[0]);
      if (previous?.price != null && Date.now() - Date.parse(previous.fetched_at || 0) < 6 * 3_600_000) return { ...previous, stale: true, status: "stale", error: "Provider unavailable; showing last successful quote" };
      return { id: instrument[0], name: instrument[1], symbol: instrument[2], region: instrument[3], timezone: instrument[4], currency: instrument[5], kind: instrument[6], unit: instrument[7], price: null, change: null, change_percent: null, observed_at: null, fetched_at: null, provider: "Yahoo Finance", status: "unavailable", stale: false, error: "Quote unavailable" };
    }
  });
  const good = quotes.filter((quote) => quote.status === "ok").length;
  const any = quotes.some((quote) => quote.price != null);
  const result = { quotes, updated_at: good ? new Date().toISOString() : old?.updated_at || null, status: good === quotes.length ? "ok" : any ? "degraded" : "unavailable", sources: [{ name: "Yahoo Finance", status: good === quotes.length ? "ok" : any ? "degraded" : "unavailable" }] };
  if (good || !old) await writeJSON(key, result);
  return result;
}

export async function getWeekly() {
  const todayText = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  const today = new Date(`${todayText}T00:00:00Z`);
  const monday = new Date(today.getTime() - ((today.getUTCDay() + 6) % 7) * 86_400_000);
  const start = new Date(monday.getTime() - 7 * 86_400_000);
  const startDay = start.toISOString().slice(0, 10), endDay = new Date(monday.getTime() - 86_400_000).toISOString().slice(0, 10), mondayDay = monday.toISOString().slice(0, 10);
  const startEpoch = Math.floor(Date.parse(`${startDay}T00:00:00+05:30`) / 1000), endEpoch = Math.floor(Date.parse(`${mondayDay}T00:00:00+05:30`) / 1000);
  const markets = await mapLimit(INSTRUMENTS.filter((instrument) => instrument[0] !== "giftnifty"), 6, async (instrument) => {
    try {
      const data = await chart(instrument[2], null, "1d", startEpoch - 14 * 86_400, endEpoch);
      const rows = (data.timestamp || []).map((stamp, index) => [new Intl.DateTimeFormat("en-CA", { timeZone: instrument[4], year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(stamp * 1000)), data.indicators?.quote?.[0]?.close?.[index]]).filter(([, value]) => Number.isFinite(value));
      const baseline = rows.filter(([day]) => day < startDay).at(-1);
      const final = rows.filter(([day]) => day >= startDay && day < mondayDay).at(-1);
      if (!baseline || !final || baseline[1] <= 0) throw new Error("No weekly closing prices");
      return { id: instrument[0], name: instrument[1], symbol: instrument[2], region: instrument[3], timezone: instrument[4], currency: instrument[5], kind: instrument[6], unit: instrument[7], start_close: baseline[1], end_close: final[1], baseline_date: baseline[0], end_date: final[0], change: final[1] - baseline[1], change_percent: (final[1] / baseline[1] - 1) * 100, status: "ok", stale: false, provider: "yfinance", fetched_at: new Date().toISOString() };
    } catch {
      return { id: instrument[0], name: instrument[1], symbol: instrument[2], region: instrument[3], timezone: instrument[4], currency: instrument[5], kind: instrument[6], unit: instrument[7], status: "unavailable", stale: false, change_percent: null, start_close: null, end_close: null };
    }
  });
  const cached = await readJSON(`weekly:${startDay}`, null);
  const queries = {
    US: '"Federal Reserve" OR "Wall Street" OR "S&P 500" OR Nasdaq',
    Europe: 'ECB OR "European stocks" OR FTSE OR DAX',
    Asia: '"Bank of Japan" OR "China stocks" OR Nikkei OR "Hang Seng"',
    India: 'Nifty OR Sensex OR RBI OR "India stocks"',
    Macro: '"oil prices" OR "gold prices" OR inflation OR "interest rates"',
  };
  const publishers = {
    "reuters.com": ["Reuters", "Macro"], "cnbc.com": ["CNBC", "US"],
    "economictimes.indiatimes.com": ["Economic Times", "India"], "moneycontrol.com": ["Moneycontrol", "India"],
    "livemint.com": ["Livemint", "India"], "finance.yahoo.com": ["Yahoo Finance", "US"],
    "asia.nikkei.com": ["Nikkei Asia", "Asia"], "investing.com": ["Investing.com", "Macro"],
  };
  const publishedAfter = Date.parse(`${startDay}T00:00:00+05:30`);
  const publishedBefore = Date.parse(`${mondayDay}T00:00:00+05:30`);
  const weeklyNews = await mapLimit(Object.entries(queries), 5, async ([region, query]) => {
    const params = new URLSearchParams({ q: `(${query}) after:${startDay} before:${mondayDay}`, hl: "en-US", gl: "US", ceid: "US:en" });
    const url = `https://news.google.com/rss/search?${params}`;
    try {
      const raw = await fetchFeed(url, 7000);
      const results = await Promise.all(Object.entries(publishers).map(async ([domain, [name, fallback]]) => {
        try {
          return itemsFromXml(raw, { id: `weekly-${domain}`, name: `${name} (via Google News)`, region: fallback, publisher_domain: domain, via_google: true }, { publishedAfter, publishedBefore });
        } catch { return []; }
      }));
      return results.flat();
    } catch { return []; }
  });
  const previous = cached && cached.period_start === startDay ? cached : null;
  const regions = Object.keys(queries);
  const live = weeklyNews.flat();
  const missing = new Set(regions.filter(region => !live.some(item => item.region === region)));
  const utcDay = Date.parse(new Date().toISOString().slice(0, 10));
  const savedDays = missing.size ? await Promise.all(Array.from({ length: 8 }, (_, i) =>
    readJSON(`history:${new Date(utcDay - i * 86_400_000).toISOString().slice(0, 10)}`, []).catch(() => [])
  )) : [];
  const archive = savedDays.flatMap(rows => Array.isArray(rows) ? rows : []).filter(item => {
    const published = Date.parse(item?.published_at || "");
    return missing.has(item?.region) && item.url && item.headline && published >= publishedAfter && published < publishedBefore;
  });
  const savedRegions = new Set(archive.map(item => item.region));
  const fallback = (previous?.items || []).filter(item => missing.has(item.region) && !savedRegions.has(item.region));
  const regionalSources = regions.map(region => {
    const name = `${region} weekly headlines`;
    if (!missing.has(region)) return { name, status: "ok" };
    if (savedRegions.has(region)) return { name, status: "ok", note: "Source-linked headlines from the News69 archive" };
    if (fallback.some(item => item.region === region)) return { name, status: "stale", note: "Showing the prior saved report" };
    return { name, status: "unavailable" };
  });
  const score = (item) => (item.headline.match(/\b(fed|ecb|rbi|boj|inflation|rates|earnings|tariff|gdp|oil|gold|nifty|sensex|nasdaq|stocks|markets|bank|jobs|payrolls)\b/gi) || []).length;
  const unique = new Map();
  for (const item of [...live, ...archive, ...fallback.map(item => ({ ...item, stale: true }))]) {
    if (!unique.has(item.url)) unique.set(item.url, item);
  }
  const counts = {};
  const items = [...unique.values()].sort((a, b) => score(b) - score(a) || (b.published_at || "").localeCompare(a.published_at || "")).filter((item) => {
    counts[item.region] ||= 0;
    if (counts[item.region] >= 4) return false;
    counts[item.region] += 1;
    return true;
  }).slice(0, 20);
  const finalItems = items.length ? items : previous?.items?.map((item) => ({ ...item, stale: true })) || [];
  const marketGood = markets.filter((market) => market.status === "ok").length;
  const newsGood = regionalSources.filter((source) => source.status === "ok").length;
  const anyData = finalItems.length || markets.some((market) => market.end_close != null);
  const result = {
    status: marketGood === markets.length && newsGood === regionalSources.length ? "ok" : anyData ? "degraded" : "unavailable",
    period_start: startDay, period_end: endDay, news_timezone: "Asia/Kolkata", markets, items: finalItems,
    headlines_updated_at: items.some(item => !item.stale) ? new Date().toISOString() : previous?.headlines_updated_at || null,
    sources: [{ name: "Yahoo Finance weekly closing prices", status: marketGood === markets.length ? "ok" : "degraded" }, ...regionalSources],
    updated_at: marketGood || newsGood ? new Date().toISOString() : previous?.updated_at || null,
    methodology: "Previous completed Mon–Sun. News timestamps use Asia/Kolkata. Price changes compare the last available close before Monday to the last available close within that week, in each market’s local calendar. Futures may be affected by contract rolls. Headlines are selected by market keywords; co-occurrence is not proof of causation.",
  };
  if (marketGood || newsGood || !previous) await writeJSON(`weekly:${startDay}`, result);
  return result;
}


