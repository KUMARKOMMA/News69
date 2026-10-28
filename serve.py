"""Production WSGI entry point that works on Windows, Linux and macOS."""

import os
from waitress import serve
from app import create_app

if __name__ == "__main__":
    app = create_app()
    serve(app, host=os.getenv("HOST", "0.0.0.0"), port=app.config["PORT"], threads=12)
