"""Experimental Cloudflare Python Workers entry point for the existing Flask app.

This adapter is a migration starting point. It does not make Render-specific
background jobs, native dependencies, filesystem templates, or process-local
state durable on Workers.
"""
from workers import wsgi
from app import create_app

application = create_app()
Default = wsgi.entrypoint(application)
