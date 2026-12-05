"""Plain-language policies reflecting the dashboard's actual data flows."""

UPDATED = '11 November 2026'
CONTACT = 'kommasvjc@gmail.com'
PAGES = {
    'privacy': {
        'title': 'Privacy Policy',
        'updated': '4 December 2026',
        'intro': 'This policy explains how News69 handles information when you use this market-news dashboard.',
        'sections': [
            ('Who operates this site', [
                'News69 is operated by Kumar. For privacy questions, corrections or deletion requests, email kommasvjc@gmail.com. This policy covers the public News69 website. Linked publishers, Telegram and other external services have their own policies.'
            ]),
            ('Information used by the website', [
                'The public dashboard does not require a visitor account, payment details or a portfolio. Your browser requests headlines, quotes, calendars and summaries from our server. Those requests may include the selected source, region, search keywords and article identifiers.',
                'Hosting and infrastructure providers may process technical information such as IP address, browser information, request paths and timestamps for delivery, security and troubleshooting. Avoid entering sensitive information in the headline search. We do not intentionally include API keys or private credentials in application logs.'
            ]),
            ('Browser storage', [
                'The website uses localStorage to remember your theme and a recent news snapshot. The news snapshot contains public headlines and short summaries, not an account profile. The app displays a saved snapshot only if it is no more than 24 hours old; stored bytes may remain until replaced or cleared in your browser. Theme preferences remain until replaced or cleared. The optional Save button stores up to 100 bookmarked headlines, short briefs, publisher names, publication times and original links in this browser. Bookmarks remain until removed or browser site data is cleared, do not sync between devices, and are not uploaded to the website server. Publisher images and full articles are not saved.',
                'You can remove this data using your browser’s site-data controls. The dashboard works if browser storage is blocked, although preferences and saved headlines will not persist. The public dashboard does not set a visitor login cookie. If configured, optional Google Analytics runs by default unless you turn it off; the separate analytics section below explains it. Owner administration uses a secure session cookie on News69, only after the owner signs in through the connected Telegram bot.'
            ]),
            ('Feeds, market data and AI summaries', [
                'News69 fetches public RSS headlines, market quotes and calendar information from third-party sources. News69 caches shared results to reduce requests and stores its news archive in Cloudflare D1. Collected headlines, short publisher briefs, original links, regions and publication/collection timestamps are also kept in a rolling seven-day news history. Records older than seven days are excluded from results and removed; hosting backups may retain data for longer. Full articles are not archived. News is normally cached for five minutes and quotes for 60 seconds; manual news refresh can start a new check sooner.',
                'Where enabled, Google Gemini receives a news headline and a short source excerpt to prepare a summary. This feature does not intentionally send your contact details, browser-storage contents or headline-search keywords to Gemini. AI-provider processing is governed by that provider’s terms and policies. AI output may contain errors.'
            ]),
            ('Telegram content', [
                'The Telegram section displays text or captions received from the designated public Telegram channel. Website copies and moderation settings are kept in the site’s backend storage. The connected Telegram bot forwards channel posts and owner changes. Do not post private or sensitive information in a public chat expecting it to remain private.',
                'Website posts normally disappear 30 minutes after Telegram posting, but an owner may change or cancel a timer. Moderation queues, decision records, deletion identifiers, backups and original Telegram messages may have different retention periods. Hiding a post on News69 does not delete it from Telegram; deleting it in Telegram does not automatically remove the website copy. Contact us to request removal of a website copy.'
            ]),
            ('Contact messages and service providers', [
                'Owner settings, custom feed URLs, policy text, website Telegram copies, and a bounded history of configuration changes are kept in the site’s backend storage. API keys and login credentials are not included in downloadable settings backups. Only the configured owner can access administration controls. The separate Telegram bot service handles Telegram sign-in and forwards channel posts and owner changes to News69. If you email us, your email address and message are used to respond and handle your request. Email services may retain those messages. Do not send account passwords, bot tokens, trading credentials or sensitive financial documents.',
                'Render hosts the public website. Cloudflare Workers run shared collection services, and Cloudflare D1 stores the news archive. Information may be processed in countries other than your own. Clicking a publisher, email or Telegram link connects you to an independent service, which may receive technical information about your visit. We do not sell personal information collected through this dashboard.'
            ]),
            ('Retention, requests and security', [
                'Backend market caches are temporary. Browser storage and contact correspondence follow the purposes described above. Technical logs and backups are subject to provider settings and retention. We do not promise a fixed deletion period for all provider records.',
                'Email us to request access, correction or deletion of personal information we hold, or to raise a concern about public content. We may need proportionate identity or ownership verification. Available rights and exceptions depend on applicable law. Reasonable security measures are used, but no internet service can guarantee absolute security.',
                'This dashboard is intended for a general audience interested in market news; it is not designed to collect information from children. Contact us if you believe a child’s personal information has been submitted. Updates to this policy will carry a revised date on this page.'
            ])
        ]
    },
    'terms': {
        'title': 'Terms of Use',
        'intro': 'These terms describe the permitted use and practical limitations of the News69 dashboard.',
        'sections': [
            ('Purpose of the service', [
                'News69 aggregates market headlines, short briefs, quotes, upcoming events and designated public Telegram posts for general information and education. It does not offer personalised investment advice, portfolio management, trade execution or brokerage services. Using the site does not create an adviser-client or fiduciary relationship.',
                'Use of this website is subject to these terms and applicable law. If you do not agree, stop using the website. These terms do not limit rights that cannot lawfully be excluded.'
            ]),
            ('Your responsibility', [
                'Verify important facts, prices, timestamps, corporate actions and event dates with the original publisher, exchange or other authoritative source before acting. Quotes can be delayed, indicative, cached or unavailable, and they may not represent an executable price.',
                'You are responsible for your investment and trading decisions. Do not rely on an isolated headline, generated summary, technical indicator or Telegram post as a recommendation to buy, sell or hold any asset.'
            ]),
            ('Acceptable use', [
                'Use the dashboard lawfully. Do not attempt to bypass authentication, access private administration functions, interfere with availability, inject malicious content or harvest personal information. Do not use automated requests in a way that disrupts this site or its data providers.',
                'Do not submit confidential information, unlawful content or material you lack permission to share. Owners may restrict or remove website content and protect the service against abuse. Telegram imports can be filtered, held for review, rejected or removed from the website.'
            ]),
            ('Publisher content and ownership', [
                'Headlines, excerpts, quotes, brands and linked articles belong to their respective publishers or rights holders. News69 displays brief context and links to original sources; it does not grant you a licence to reproduce full articles, images, feeds or proprietary market data.',
                'A source’s appearance does not imply affiliation, sponsorship or endorsement. Publisher access conditions, subscriptions, redistribution restrictions and other third-party terms still apply. If you believe content infringes your rights, email us with the affected URL and supporting details.'
            ]),
            ('Accuracy and availability', [
                'Content is provided as available. Feeds can fail, sources can change their output, markets may be closed, calendar dates can be estimates, and summaries may omit context or contain errors. Automatic refresh checks available feeds; it cannot make a publisher release a new story.',
                'We may update or discontinue features or sources. We do not guarantee uninterrupted access, completeness, immediate corrections or suitability for a particular decision. Third-party websites and Telegram services are outside our control.'
            ]),
            ('Risk and limitations', [
                'Investments can fall in value, and you may lose some or all of your capital. Derivatives, leverage, foreign exchange and cryptoassets can carry significant additional risks. Past performance, projections and historical market moves do not guarantee future results.',
                'To the extent permitted by applicable law, News69 and its operator are not responsible for trading losses, lost profits or other losses arising from reliance on dashboard content or third-party services. Nothing here excludes liability, protections or remedies that cannot lawfully be excluded.'
            ]),
            ('Privacy, changes and contact', [
                'Our Privacy Policy explains how the site handles information and browser storage. The Disclaimer gives additional context about market information and AI summaries. These documents should be read together.',
                'We may revise these terms as the service changes; the date at the top identifies the current version. For questions, content corrections or complaints, contact Kumar at kommasvjc@gmail.com.'
            ])
        ]
    },
    'disclaimer': {
        'title': 'Market & Investment Disclaimer',
        'intro': 'News69 provides market information, not investment advice. Please read this notice before using the dashboard to inform any financial decision.',
        'sections': [
            ('Not investment advice', [
                'All headlines, summaries, prices, charts, calendar entries, market commentary and Telegram posts are provided for general informational and educational purposes only. They are not investment, trading, financial, legal or tax advice, and are not a personalised recommendation or an offer or solicitation to buy, sell or hold any security or other asset.',
                'The dashboard does not consider your financial position, investment objectives, experience, risk tolerance or needs. Seek advice from an appropriately qualified and authorised professional where needed. Investors in India can verify an investment adviser’s registration with SEBI through its official website. News69’s display of this notice does not represent regulatory approval or registration.'
            ]),
            ('Market risk', [
                'Investing and trading involve risk, including the loss of capital. Prices, currencies and market conditions can change rapidly. Leveraged products, derivatives and cryptoassets can involve especially high risk. Past returns, forecasts and examples are not reliable guarantees of future performance.'
            ]),
            ('Data can be delayed or incomplete', [
                'Quotes may be delayed, indicative or cached. Markets use different time zones, holidays and closing times. Event and earnings dates may change or be estimates. Confirm prices and schedules with the relevant exchange, issuer or official source.',
                'A “Feeds checked” timestamp records a website feed check, not proof that a publisher has released every recent story. Auto-refresh and manual refresh do not guarantee real-time coverage or executable prices.'
            ]),
            ('AI, excerpts and original reporting', [
                'Some briefs are publisher excerpts, automatic extracts or AI-generated summaries. Short summaries can lose context, and AI may misstate facts. Read the original reporting and verify important statements independently.',
                'A headline appearing alongside a market move does not establish that it caused that move. Selected news stories are not a complete record of all events or competing explanations.'
            ]),
            ('Third-party and Telegram material', [
                'Linked publishers and designated public Telegram posts are independent sources. Their statements, forecasts and opinions are not automatically endorsed or verified by News69. Moderation controls reduce unwanted website imports but do not guarantee that all misleading, harmful or inappropriate material will be caught.',
                'Do not treat a forwarded message, claimed price target, promised return or urgent trading instruction as verified advice. News69 does not ask you to transfer funds or share broker credentials to read the dashboard.'
            ]),
            ('Corrections and contact', [
                'Report an error, broken source, inappropriate post or rights concern to Kumar at kommasvjc@gmail.com. Include a website URL or post identifier and describe the issue without sending sensitive account information. We may correct or remove website material when appropriate.',
                'This notice explains the service’s limitations; it does not remove obligations imposed by law or exclude rights that cannot lawfully be excluded.'
            ])
        ]
    }
}

