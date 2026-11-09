"""Owner routes and a scheduled-snapshot handoff, never visitor-triggered publishing."""
from flask import Blueprint, current_app, jsonify, request
from admin import owner, csrf, body
from services.admin_settings import bridge

publishing=Blueprint('telegram_publishing',__name__)

@publishing.get('/admin/api/publishing')
def state():
    owner();return jsonify(bridge(current_app.config,'publishing'))

@publishing.post('/admin/api/publishing')
def change():
    csrf();data=body()
    if data.get('action')=='preview':
        from services.news import plain_text
        from urllib.parse import urlsplit
        settings=data.get('config',{})
        if not isinstance(settings,dict):
            from werkzeug.exceptions import BadRequest
            raise BadRequest('Invalid preview settings')
        result=current_app.extensions['market_cache'].get('news',allow_stale=True) or {}
        blocks=[];posts=[];seen=set()
        for row in result.get('items',[]):
            if settings.get('publishers') and row.get('source_id') not in settings['publishers']:continue
            if settings.get('region','All')!='All' and row.get('region')!=settings['region']:continue
            url=row.get('url','');headline=plain_text(row.get('headline'),240,45)
            if not headline or url in seen or urlsplit(url).scheme not in ('http','https'):continue
            seen.add(url);parts=[headline,str(row.get('source',''))+' · '+str(row.get('region',''))]
            if settings.get('include_brief') and row.get('summary_kind') in ('publisher_excerpt','article_metadata','article_extract'):
                brief=plain_text(row.get('summary'),220,35)
                if brief:parts.append(brief)
            image = row.get('image_url') or ''
            posts.append({'text':'\n\n'.join(parts), 'url':url, 'label':'Read on '+str(row.get('source') or 'publisher'),
                          'image_url':image if image.startswith('https://') else None})
            blocks.append('\n\n'.join(parts))
            if len(blocks)==3:break
        if settings.get('format')=='digest':
            text='\n\n—\n\n'.join(blocks)+'\n\nNews69 RSS · #N69RSS' if blocks else 'No saved news matches these filters.'
        else:text='\n\n[Next post]\n\n'.join(b+'\n\nNews69 RSS · #N69RSS' for b in blocks) or 'No saved news matches these filters.'
        return jsonify(text=text, posts=posts)
    if data.get('action') not in ('settings','check'):
        from werkzeug.exceptions import BadRequest
        raise BadRequest('Invalid publishing action')
    return jsonify(bridge(current_app.config,'publishing',method='POST',payload=data))

def enqueue_snapshot(app,result):
    control=bridge(app.config,'publishing')
    enabled = control.get('enabled_any', control.get('config',{}).get('enabled'))
    if not control.get('delivery_unlocked') or not enabled:
        return {'queued':0,'reason':'paused'}
    items=[]
    for row in result.get('items',[]):
        items.append({k:row.get(k) for k in ('headline','url','source','source_id','region','summary','summary_kind','image_url')})
    return bridge(app.config,'publishing',method='POST',payload={'action':'enqueue','items':items})

