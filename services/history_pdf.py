"""Build a paginated News History PDF with clickable article titles."""
from io import BytesIO
from pathlib import Path
from xml.sax.saxutils import escape, quoteattr

from reportlab.lib.colors import HexColor
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.platypus import Paragraph, SimpleDocTemplate


FONT = 'NewsHistorySans'
pdfmetrics.registerFont(TTFont(FONT, str(Path(__file__).with_name('fonts') / 'DejaVuSans-NewsHistory.ttf')))
MARGIN = 42
INK = HexColor('#152338')
MUTED = HexColor('#516176')
LINK = HexColor('#174d83')


def page_header(canvas, document):
    width, height = document.pagesize
    canvas.setFillColor(INK)
    canvas.setFont('Helvetica-Bold', 17)
    canvas.drawString(MARGIN, height - 41, 'News69 | News History')
    canvas.setFillColor(MUTED)
    canvas.setFont('Helvetica', 9)
    canvas.drawString(MARGIN, height - 56, document.subject)
    canvas.setStrokeColor(HexColor('#cbd5e1'))
    canvas.line(MARGIN, height - 65, width - MARGIN, height - 65)
    canvas.drawString(MARGIN, 32, 'news69.online')
    canvas.drawRightString(width - MARGIN, 32, str(document.page))


def build_pdf(rows, count):
    result = BytesIO()
    document = SimpleDocTemplate(
        result, pagesize=A4, leftMargin=MARGIN - 6, rightMargin=MARGIN - 6,
        topMargin=77, bottomMargin=52, pageCompression=1,
        title='News69 News History', author='News69',
        subject=f'{count:,} headlines | Publication times in IST',
    )
    date_style = ParagraphStyle('Date', fontName=FONT, fontSize=11, leading=15, spaceBefore=7,
                                spaceAfter=5, textColor=INK, keepWithNext=True)
    headline_style = ParagraphStyle('Headline', fontName=FONT, fontSize=10, leading=13,
                                    textColor=LINK, keepWithNext=True)
    details_style = ParagraphStyle('Details', fontName=FONT, fontSize=8, leading=11,
                                   textColor=MUTED, spaceAfter=7)
    content = []
    previous_date = None
    for headline, publisher, published, url in rows:
        date, separator, time = published.partition(', ')
        if not separator:
            date, time = 'Publication date unavailable', published
        if date != previous_date:
            content.append(Paragraph(escape(date), date_style))
            previous_date = date
        title = escape(headline or 'Open article')
        content.append(Paragraph(f'<link href={quoteattr(url)}>{title}</link>', headline_style))
        details = f'{time.replace(" Asia/Kolkata", " IST")} · {publisher}' if publisher else time.replace(' Asia/Kolkata', ' IST')
        content.append(Paragraph(escape(details), details_style))
    document.build(content, onFirstPage=page_header, onLaterPages=page_header)
    return result.getvalue()
