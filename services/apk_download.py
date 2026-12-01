"""Resolve the browser-only Android release from the Render deployment."""

import os
import re
from pathlib import Path


ANDROID_WEBVIEW = re.compile(r'\bAndroid\b[^)]*;\s*wv\s*[;)]', re.IGNORECASE)


def browser_apk(user_agent, application_root):
    if os.getenv('NEWS69_ANDROID_APK_ENABLED') != 'true':
        return None

    # Older News69 builds use the default Android WebView user agent.
    if 'News69Android/1' in user_agent.split() or ANDROID_WEBVIEW.search(user_agent):
        return None

    version = os.getenv('NEWS69_ANDROID_APK_VERSION', '').strip()
    minimum = os.getenv('NEWS69_ANDROID_APK_MINIMUM', '').strip()
    if not version or not minimum:
        return None

    path = Path(application_root) / 'releases' / 'android' / 'News69.apk'
    if not path.is_file():
        return None
    size = path.stat().st_size
    if not size:
        return None

    return {
        'path': path,
        'version': version,
        'size': f'{size / 1_000_000:.2f} MB',
        'minimum': minimum,
    }
