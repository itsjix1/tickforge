# The installable app

The web interface can be installed. There is one code base: the installed app, the Android
package and the browser tab all show the page that the server delivers.

| Where | How to install it |
| --- | --- |
| Android, with the package | Open the APK from the [latest release](https://github.com/itsjix1/tickforge/releases/latest) and allow the installation |
| Android, from the browser | Choose **Install app** on the page, or in the menu of Chrome |
| iPhone and iPad | In Safari, **Share**, **Add to Home Screen**, keep **Open as Web App** on, **Add** |
| Windows, macOS, Linux | Choose **Install app** on the page in Chrome or Edge |

The page offers this once, in a small line that can be dismissed. The help screen always keeps
the button.

An account belongs to the storage of one browser. The Android package shares it with Chrome,
if Chrome is the default browser. On an iPhone, an app on the Home Screen has a storage of its
own and starts with a new demo account.

## What works without the server

A [service worker](../packages/web/service-worker/sw.ts) stores the page, its scripts, styles
and fonts, so that the app opens at once while a sleeping server wakes up. It stores exactly
the files on a list that the build writes into it, and only while it is installed. Everything
else never passes through it: requests to the API, prices, balances and tokens. The API also
answers with `Cache-Control: no-store`.

Without a network the page says so. Prices that are still on the screen lose their color and
are marked as not live, with the time they are from. After a new start there are none at all.
No order can be sent until the connection is back.

## Updates

A new version is stored next to the old one and waits. The page then shows **Update
available**. It loads the new version only on request, and not before the outcome of an order
in progress is known. Without an answer, the new version is used once all windows of the app
have been closed.

If the server no longer supports the stored version, the page asks for a reload, which then
skips the stored files.

The Android package contains no copy of the page, so it needs no update when the site changes.

## The Android package

[`android/`](../android) is a
[Trusted Web Activity](https://developer.chrome.com/docs/android/trusted-web-activity): it
shows the live site in the installed browser, on the whole screen. Android and the browser
show no address bar if the app and the site vouch for each other:

- The app names the site, in `asset_statements`.
- The site names the application ID and the certificate of the app, in
  [`/.well-known/assetlinks.json`](../packages/web/public/.well-known/assetlinks.json).

### Build and sign it

This needs JDK 17 or later, and an Android SDK with platform 36 and build tools 36. Android
Studio contains the first and installs the second. Set `JAVA_HOME`, for example to the `jbr`
directory of Android Studio, and `ANDROID_HOME`. Then, on Windows:

```powershell
cd android
.\gradlew.bat assembleRelease
powershell -ExecutionPolicy Bypass -File .\sign.ps1
```

The script asks for the password of the signing key, signs the APK and prints the certificate.
On the first run it creates the key in `tickforge-signing` in your user directory. Neither the
key nor the password belongs in this repository.

**Back up the key and its password in two safe places.** Android installs an update only if it
has the same signature. Without the key, everybody would have to remove the app first.

For a site of your own, change `siteHost` and `applicationId` in
[`app/build.gradle.kts`](../android/app/build.gradle.kts), and put the application ID and the
SHA-256 fingerprint of your certificate into `assetlinks.json`. For every new APK, raise
`versionCode` in the same file.

### Check it

```sh
apksigner verify --print-certs tickforge-1.0.0.apk
curl https://tickforge-production.up.railway.app/.well-known/assetlinks.json
adb shell pm get-app-links com.itsjix1.tickforge
```

The first two must show the same fingerprint, and the last one `verified`. If the address bar
stays, the fingerprints differ or the site could not be reached when the app was installed.
