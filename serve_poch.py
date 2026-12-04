"""Opt-in production entry point; existing website initialization is preserved."""
import os
from waitress import serve
from serve import warm_news
from app import create_app as existing_app
from poch_admin import install

def create_app():
    app=existing_app()
    install(app,os.getenv('POCH_NEWS69_SECRET',''),os.getenv('POCH_NEWS69_OWNER_ID',''))
    return app

if __name__=='__main__':
    app=create_app()
    warm_news(app)
    serve(app,host=os.getenv('HOST','0.0.0.0'),port=app.config['PORT'],threads=12)
