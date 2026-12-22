export const DEFAULT_SOURCES = [
  { id: "reuters", name: "Reuters Business (via Google News)", url: "https://news.google.com/rss/search?q=site%3Areuters.com%2Fbusiness+when%3A7d&hl=en-US&gl=US&ceid=US%3Aen", region: "Macro", enabled: true, tab: true, publisher_domain: "reuters.com", via_google: true },
  { id: "cnbc", name: "CNBC Markets", url: "https://search.cnbc.com/rs/search/combinedcms/view.xml?partnerId=wrss01&id=20910258", region: "US", enabled: true, tab: true },
  { id: "et", name: "Economic Times Markets", url: "https://economictimes.indiatimes.com/markets/rssfeeds/1977021501.cms", region: "India", enabled: true, tab: true },
  { id: "moneycontrol", name: "Moneycontrol", url: "https://www.moneycontrol.com/rss/marketreports.xml", region: "India", enabled: true, tab: true, publisher_domain: "moneycontrol.com", fallback_url: "https://news.google.com/rss/search?q=site%3Amoneycontrol.com%2Fnews%2Fbusiness+when%3A7d&hl=en-US&gl=US&ceid=US%3Aen" },
  { id: "mint", name: "Livemint Markets", url: "https://www.livemint.com/rss/markets", region: "India", enabled: true, tab: true },
  { id: "yahoo", name: "Yahoo Finance", url: "https://feeds.finance.yahoo.com/rss/2.0/headline?s=AAPL,MSFT,NVDA,AMZN,GOOGL,META,TSLA&region=US&lang=en-US", region: "US", enabled: true, tab: true },
  { id: "nikkei", name: "Nikkei Asia", url: "https://asia.nikkei.com/rss/feed/nar", region: "Asia", enabled: true, tab: true },
  { id: "axios", name: "Axios", url: "https://api.axios.com/feed/", region: "US", enabled: true, tab: true, publisher_domain: "axios.com", fallback_url: "https://news.google.com/rss/search?q=site%3Aaxios.com+(business+OR+markets+OR+economy+OR+finance)+when%3A7d&hl=en-US&gl=US&ceid=US%3Aen" },
  { id: "guardian", name: "The Guardian Business", url: "https://www.theguardian.com/business/rss", region: "Europe", enabled: true, tab: true },
  { id: "bbc", name: "BBC Business", url: "https://feeds.bbci.co.uk/news/business/rss.xml", region: "Europe", enabled: true, tab: true },
  { id: "fed", name: "Federal Reserve", url: "https://www.federalreserve.gov/feeds/press_all.xml", region: "US", enabled: true, tab: true },
  { id: "investing", name: "Investing.com", url: "https://www.investing.com/rss/news_25.rss", region: "Macro", enabled: true, tab: true },
];

const reutersFeed = (process.env.REUTERS_RSS_URL || "").trim();
if (reutersFeed) {
  DEFAULT_SOURCES[0] = { ...DEFAULT_SOURCES[0], name: "Reuters Business", url: reutersFeed, fallback_url: DEFAULT_SOURCES[0].url, via_google: false, publisher_domain: "reuters.com" };
}

export const DEFAULT_SETTINGS = {
  name: "News 69", contact: "Kumar", email: "kommasvjc@gmail.com", telegram_url: "https://t.me/pikinava",
  theme: "dark", news_seconds: 300, quotes_seconds: 60, telegram_seconds: 10, saved_news: true,
  ai_summary: true, new_badge_seconds: 5, rss_images_enabled: false, news_alerts_enabled: false, tab_themes_enabled: true,
  tab_labels: { news: "Latest news", markets: "Markets & indices", assets: "COMMODITIES", horizon: "EVENTS", weekly: "Last Week", telegram: "Telegram", contact: "Contact Us" },
  notice: "Not investment advice. Market information is for education and general information only. Verify sources before making financial decisions.",
};

export function defaultAdminState() {
  return { revision: 0, sources: DEFAULT_SOURCES, settings: DEFAULT_SETTINGS, policies: {}, audit: [] };
}

