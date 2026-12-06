package org.slirc.app;

import android.net.Uri;
import java.util.Locale;

/**
 * Tracks the verified workspace origin currently loaded in the WebView.
 * Only the bundled picker may set it (via SlircShell.openWorkspace); SlircShellPlugin.shouldOverrideLoad
 * allows main-frame navigation only within this origin, and MainActivity attaches the restricted
 * workspace JS bridge exclusively to this origin.
 */
public final class WorkspaceNavigationState {
    private Uri activeOrigin;

    public synchronized Uri getActiveOrigin() {
        return activeOrigin;
    }

    public synchronized void setActive(Uri uri) {
        this.activeOrigin = uri;
    }

    public synchronized void clear() {
        this.activeOrigin = null;
    }

    public static boolean isValidWorkspaceUrl(Uri uri) {
        if (uri == null) return false;
        String scheme = uri.getScheme();
        if (scheme == null || !scheme.equalsIgnoreCase("https")) return false;
        if (uri.getUserInfo() != null) return false;
        String host = uri.getHost();
        if (host == null || host.isEmpty()) return false;
        int port = uri.getPort();
        if (port != -1) {
            if (BuildConfig.DEBUG) {
                if (port < 1 || port > 65535) return false;
            } else {
                if (port != 443) return false;
            }
        }
        return true;
    }

    public static String originOf(Uri uri) {
        if (!isValidWorkspaceUrl(uri)) return null;
        String host = uri.getHost().toLowerCase(Locale.ROOT);
        int port = uri.getPort();
        String portSuffix = (port == -1 || port == 443) ? "" : ":" + port;
        return "https://" + host + portSuffix;
    }

    public synchronized boolean isActiveOrigin(Uri uri) {
        if (activeOrigin == null || !isValidWorkspaceUrl(uri)) return false;
        String host = uri.getHost();
        String activeHost = activeOrigin.getHost();
        if (host == null || activeHost == null) return false;
        int port = uri.getPort() == -1 ? 443 : uri.getPort();
        int activePort = activeOrigin.getPort() == -1 ? 443 : activeOrigin.getPort();
        return host.equalsIgnoreCase(activeHost) && port == activePort;
    }
}
