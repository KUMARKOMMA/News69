"""Return Android release information only when the website download is enabled."""

import os
from urllib.parse import urlsplit


def browser_apk(user_agent):
    if 'News69Android/1' in user_agent.split() or os.getenv('NEWS69_ANDROID_APK_ENABLED') != 'true':
        return None

    url = os.getenv('NEWS69_ANDROID_APK_URL', '').strip()
    try:
        parsed = urlsplit(url)
        if (
            parsed.scheme != 'https' or not parsed.hostname or
            parsed.hostname in {'news69.online', 'www.news69.online', 'news69-kumar2.onrender.com'} or
            parsed.username or parsed.password or parsed.fragment
        ):
            return None
    except ValueError:
        return None

    details = {
        'url': url,
        'version': os.getenv('NEWS69_ANDROID_APK_VERSION', '').strip(),
        'size': os.getenv('NEWS69_ANDROID_APK_SIZE', '').strip(),
        'minimum': os.getenv('NEWS69_ANDROID_APK_MINIMUM', '').strip(),
    }
    return details if all(details.values()) else None
