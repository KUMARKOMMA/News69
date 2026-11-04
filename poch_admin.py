"""Optional owner login issuer for @poch69bot; uses the existing admin session."""
import hmac
import secrets
import time
from threading import Lock
from flask import Blueprint, current_app, jsonify, render_template, request, session
from werkzeug.exceptions import Unauthorized, Forbidden, BadRequest, TooManyRequests, ServiceUnavailable


def install(app, secret, owner_id):
    bp=Blueprint('poch_admin',__name__,url_prefix='/admin/poch')
    tickets={};lock=Lock();attempts=[]
    def configured():
        if len(secret)<32 or not owner_id.isascii() or not owner_id.isdigit() or int(owner_id)<1:
            raise ServiceUnavailable('News69 bot sign-in is not configured')
    def body():
        if request.content_length is None or request.content_length>2048:raise BadRequest('Invalid request size')
        data=request.get_json(silent=True)
        if not isinstance(data,dict):raise BadRequest('Invalid request')
        return data
    def same_origin():
        if request.headers.get('Origin')!=current_app.config['ADMIN_ORIGIN']:raise Forbidden('Origin rejected')
    @bp.after_request
    def headers(response):
        response.headers.update({'Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff'})
        return response
    @bp.get('')
    @bp.get('/')
    def page():
        configured();return render_template('poch_login.html')
    @bp.post('/tickets')
    def issue():
        configured()
        if not hmac.compare_digest(request.headers.get('Authorization','').encode(),('Bearer '+secret).encode()):raise Unauthorized('Unauthorized')
        if body().get('owner')!=owner_id:raise Forbidden('Owner rejected')
        with lock:
            now=time.monotonic()
            while attempts and attempts[0]<now-60:attempts.pop(0)
            if len(attempts)>=10:raise TooManyRequests('Please wait before requesting another link')
            attempts.append(now)
            # Only the latest unconsumed login works; all expire on restart.
            tickets.clear();token=secrets.token_urlsafe(32);tickets[token]=now+60
        return jsonify(ticket=token,expires_in=60)
    @bp.post('/session')
    def login():
        configured();same_origin();token=body().get('ticket')
        if not isinstance(token,str) or not 32<=len(token)<=128:raise Unauthorized('Invalid login link')
        with lock:
            expiry=tickets.pop(token,0)
            if expiry<=time.monotonic():raise Unauthorized('Expired or used login link. Send /news69 again.')
            now=time.time();sessions=current_app.extensions['admin_sessions']
            for key,until in list(sessions.items()):
                if until<now:sessions.pop(key,None)
            if len(sessions)>=16:sessions.pop(next(iter(sessions)))
            sid=secrets.token_urlsafe(24);sessions[sid]=now+1800
            session.clear();session.permanent=True
            session.update(owner_until=now+1800,csrf=secrets.token_urlsafe(32),sid=sid)
        return jsonify(ok=True)
    app.register_blueprint(bp)
