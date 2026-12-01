# News69 Android download

Include the verified signed release file at `releases/android/News69.apk` in the Render deployment. This path is outside Flask’s public static directory. The website responds at `/downloads/News69.apk` with the APK bytes as a file attachment. The file size shown in the panel comes from that deployed file.

Keep `NEWS69_ANDROID_APK_ENABLED` unset until the release is approved. Set `NEWS69_ANDROID_APK_VERSION` and `NEWS69_ANDROID_APK_MINIMUM` from the signed APK metadata in Render. Set `NEWS69_ANDROID_APK_ENABLED=true` once the signed file and settings are ready. Each release replaces the file and updates its metadata in the deployment.

Before enabling, verify the release signer and package, compare a browser download with the signed file, and check the installed reader on first load, reload, and navigation. Earlier readers lack the identifying token and must be updated before enabling the website feature for those installations.
