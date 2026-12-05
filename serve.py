"""Production WSGI entry point that works on Windows, Linux and macOS."""

import os
from threading import Thread
from waitress import serve
from app import create_app

def warm_news(app):
    if 'shared_news' in app.extensions:
        # Shared mode loads the saved Worker snapshot through the normal read path.
        return
    news = app.extensions['market_services']['news']
    if not (app.config.get('NEWS69_D1_SETTINGS_TOKEN') or app.config.get('NEWS69_ADMIN_BRIDGE_SECRET')):
        news.fast_snapshot()
        return

    def load_configured_sources():
        settings = app.extensions['site_settings']
        try:
            settings.refresh()
            with news.lock:
                settings.apply(news_lock_held=True)
                access = settings.value.get('settings', {}).get('tab_access') or {}
            if access.get('global') is not True and (access.get('tabs') or {}).get('news') is not False:
                news.fast_snapshot()
        except Exception:
            app.logger.warning('Startup news collection deferred until saved settings are available')

    Thread(target=load_configured_sources, name='startup-news', daemon=True).start()


if __name__ == "__main__":
    app = create_app()
    warm_news(app)
    serve(app, host=os.getenv("HOST", "0.0.0.0"), port=app.config["PORT"], threads=12)
