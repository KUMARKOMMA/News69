"""Read-only export of News69 records from the existing bot database.

Run beside the original bot with its existing DATABASE_URL environment setting.
No connection string or Telegram credential is written into the export.
"""
import argparse
import json
import os
from datetime import datetime, timezone, timedelta
from pathlib import Path
from sqlalchemy import create_engine, MetaData, Table, select, inspect, text

ALLOWED_CACHE_KEYS = ('news69:control:v1', 'public-channel:news69k:v1',
                      'news69:moderation:rules:v1', 'news69:telegram:retention:v1',
                      'news69:telegram:source:v1', 'news69:rss-publishing:v1')

def export(connection):
    meta=MetaData()
    tables=set(inspect(connection).get_table_names())
    cache={}
    if 'market_cache' in tables:
        table=Table('market_cache',meta,autoload_with=connection)
        for row in connection.execute(select(table.c.key,table.c.payload).where(table.c.key.in_(ALLOWED_CACHE_KEYS))).mappings():
            cache[row['key']]=json.loads(row['payload'])
    cutoff=(datetime.now(timezone.utc)-timedelta(days=8)).isoformat()
    history=[]
    if 'news69_news_history' in tables:
        table=Table('news69_news_history',meta,autoload_with=connection)
        history=[dict(row) for row in connection.execute(select(table).where(table.c.collected_at>=cutoff)).mappings()]
    email={}
    for name in ('config','subscribers','tokens','messages','quota','slot_editions','editions','events','attempts'):
        full='news69_email_'+name
        if full in tables:
            table=Table(full,meta,autoload_with=connection)
            query=select(table)
            if name=='messages':query=query.where(table.c.created_at>=(datetime.now(timezone.utc)-timedelta(days=180)).isoformat())
            email[name]=[dict(row) for row in connection.execute(query).mappings()]
        else:email[name]=[]
    config=json.loads(email['config'][0]['payload']) if email['config'] else {'enabled':False,'send_time':'20:00','timezone':'Asia/Kolkata','revision':0}
    feed=cache.get('public-channel:news69k:v1',{})
    rules=cache.get('news69:moderation:rules:v1',{})
    moderation={'rules':{'photo':True,'video':False,'document':False,'forwarded':False,'links':False,'words':False,'duplicate':True,'review':False},'words':'guaranteed profit, join vip','revision':0,**rules,'default_expiry_minutes':cache.get('news69:telegram:retention:v1',{}).get('minutes',30),'pending':feed.get('pending',[]),'log':list(reversed(feed.get('moderation_log',[])))}
    source=cache.get('news69:telegram:source:v1',{'channel':'news69k','revision':0})
    return {'format':'news69-migration-v2','exported_at':datetime.now(timezone.utc).isoformat(),
            'site_state':cache.get('news69:control:v1'),
            'telegram':{'feed':{**feed,'channel':source['channel'],'channel_url':'https://t.me/'+source['channel'],'items':feed.get('items',[])},'moderation':moderation,'source':source},
            'history':history,'publishing':cache.get('news69:rss-publishing:v1',{}),
            'email':{'settings':config,'subscribers':email['subscribers'],'tokens':email['tokens'],'messages':email['messages'],'quota':email['quota'],'editions':email['slot_editions']+email['editions'],'events':email['events'],'attempts':email['attempts']}}

def main():
    parser=argparse.ArgumentParser();parser.add_argument('output');args=parser.parse_args()
    url=os.getenv('DATABASE_URL','')
    if not url:raise SystemExit('DATABASE_URL is required in the existing service environment; do not paste it into a command or chat.')
    for prefix in ('postgres://','postgresql://'):
        if url.startswith(prefix):url='postgresql+psycopg://'+url[len(prefix):];break
    try:
        engine=create_engine(url,hide_parameters=True)
        with engine.connect() as connection,connection.begin():
            if engine.dialect.name=='postgresql':connection.execute(text('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY'))
            elif engine.dialect.name=='sqlite':connection.execute(text('PRAGMA query_only=ON'))
            bundle=export(connection)
        payload=json.dumps(bundle,ensure_ascii=False).encode()
        if len(payload)>4_500_000:raise SystemExit('Export exceeds the single-upload limit. Use a sectioned migration; no source records were changed.')
        target=Path(args.output)
        fd=os.open(target,os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600)
        with os.fdopen(fd,'wb') as handle:handle.write(payload)
        print('Private export saved. No source records changed. Keep this file out of GitHub and public links.')
    except SystemExit:raise
    except Exception:raise SystemExit('Could not export the existing database. Check its availability and environment configuration; no credentials were printed.') from None
if __name__=='__main__':main()
