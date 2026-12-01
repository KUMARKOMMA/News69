# News69 Android download

Store the approved signed build as a versioned object in Cloudflare R2. Use the bucket `news69-android-releases` and the key `releases/<version>/News69.apk`. Render serves the stable URL `/downloads/News69.apk`, which redirects to the configured HTTPS object. Keep the object outside the Git repository and serve it with content type `application/vnd.android.package-archive` and attachment filename `News69.apk`.

Keep `NEWS69_ANDROID_APK_ENABLED` unset until the release is approved. Configure `NEWS69_ANDROID_APK_URL`, `NEWS69_ANDROID_APK_VERSION`, `NEWS69_ANDROID_APK_SIZE`, and `NEWS69_ANDROID_APK_MINIMUM` in Render. Use the verified release APK metadata and object URL. Enable the feature by setting `NEWS69_ANDROID_APK_ENABLED=true`.

Before enabling, verify the release signer and package, test the downloaded bytes against the signed file, and check a regular Android browser and the installed reader on initial load, refresh, and navigation. Earlier installed readers lack the identifying token and show browser controls if the feature is enabled while they are still in use.
