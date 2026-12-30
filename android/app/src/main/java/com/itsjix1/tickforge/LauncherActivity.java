package com.itsjix1.tickforge;

import androidx.browser.customtabs.CustomTabsCallback;

/**
 * Opens the site as a Trusted Web Activity. Everything else is set in the manifest.
 *
 * <p>By default the library ends the app with a crash if the first page cannot be loaded, for
 * example without a network. The browser explains the problem better and offers to try again.
 */
public class LauncherActivity
        extends com.google.androidbrowserhelper.trusted.LauncherActivity {
    @Override
    protected CustomTabsCallback getCustomTabsCallback() {
        return new CustomTabsCallback();
    }
}
