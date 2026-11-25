"""Public dashboard pages rendered by Flask and the Netlify static build."""

ORIGIN = "https://news69.online"

PAGES = {
    "news": {
        "path": "/",
        "title": "Latest Financial Market News | News69",
        "heading": "Latest financial market news",
        "description": "Follow financial headlines from India, the US, Europe and Asia. Filter by publisher, sector or region, and open the original report for the full story.",
    },
    "assets": {
        "path": "/commodities/",
        "title": "Gold, Silver, Oil and Natural Gas News | News69",
        "heading": "Gold, silver, oil and natural gas",
        "description": "Compare gold and silver futures with WTI crude, Brent crude and natural gas. Session changes show how each contract has moved since its previous close.",
    },
    "horizon": {
        "path": "/events/",
        "title": "Upcoming Economic and Market Events | News69",
        "heading": "Upcoming economic and market events",
        "description": "Track upcoming central bank decisions and corporate earnings in India and the US. Filter the calendar by event type and read dates in each event’s local time.",
    },
}
