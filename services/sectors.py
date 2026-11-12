"""Read-time sector tags from publisher headlines and briefs; no extra network calls."""
import re

SECTOR_PATTERNS = {
    'Banking': r'\b(?:banks?|banking|bankers?|lenders?|hdfc|icici|sbi|kotak|jpmorgan|hsbc|citigroup|wells fargo|goldman sachs|morgan stanley|bank nifty|nifty bank)\b',
    'IT': r'\b(?:information technology|software|tech(?:nology)?|semiconductors?|chips?|artificial intelligence|cloud computing|infosys|tcs|wipro|hcl|cognizant|accenture|microsoft|nvidia|alphabet|google|apple|amd|intel|tsmc)\b|\bIT\s+(?:sector|stocks?|shares?|services|firms?|companies)\b',
    'Energy': r'\b(?:energy|oil|crude|gas|petroleum|refiner(?:y|ies)|renewables?|solar|wind power|power generation|electricity|ongc|bpcl|ioc|ntpc|exxon|chevron|shell|brent|wti)\b',
    'Auto': r'\b(?:auto(?:mobile|motive)?s?|carmakers?|cars?|vehicles?|evs?|electric vehicles?|maruti|tata motors|mahindra|tesla|toyota|hyundai|volkswagen|ford|general motors)\b',
    'Pharma': r'\b(?:pharma(?:ceuticals?)?|biotech(?:nology)?|drugmakers?|medicines?|vaccines?|clinical trials?|healthcare|hospitals?|sun pharma|cipla|dr reddy|pfizer|moderna|eli lilly|novo nordisk)\b',
    'FMCG': r'\b(?:fmcg|consumer staples|fast.moving consumer goods|packaged foods?|beverages?|hindustan unilever|hul|itc|nestle|britannia|dabur|marico|coca.cola|pepsico|procter.{1,5}gamble)\b',
    'Metals': r'\b(?:metals?|steel|copper|alumini?um|iron ore|mining|miners?|zinc|nickel|gold|silver|tata steel|jsw|hindalco|vedanta|bhp|rio tinto)\b',
    'Realty': r'\b(?:realty|real estate|property|properties|housing|homebuilders?|commercial buildings?|reits?|dlf|godrej properties|prestige estates|lodha|oberoi realty)\b',
}
# Use explicit industry phrases rather than the ordinary English pronoun "it".
SECTOR_RULES = {name: re.compile(pattern, re.I) for name, pattern in SECTOR_PATTERNS.items()}
SECTORS = tuple(SECTOR_RULES)


def sectors_for(item):
    text = str(item.get('headline') or '') + ' ' + str(item.get('summary') or '')
    return [name for name, pattern in SECTOR_RULES.items() if pattern.search(text)]
