package org.slirc.app;

import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.webkit.WebView;
import com.getcapacitor.Logger;
import java.util.function.Consumer;

/**
 * Watches workspace page loads so a hung or unresponsive server returns to the picker
 * with ?unreachable=<origin> instead of leaving a blank WebView.
 */
public final class WorkspaceLoadWatch {
    private static final long TIMEOUT_MS = 5_000L;
    private static final String READY_SCRIPT =
        "!!document.querySelector('[data-client-root]') && !document.documentElement.classList.contains('booting')";

    private final WorkspaceNavigationState workspaceState;
    private final Consumer<String> onFailure;
    private final Handler main = new Handler(Looper.getMainLooper());
    private WebView webView;
    private String watching;
    private boolean loaded = false;
    private int generation = 0;

    public WorkspaceLoadWatch(WorkspaceNavigationState workspaceState, Consumer<String> onFailure) {
        this.workspaceState = workspaceState;
        this.onFailure = onFailure;
    }

    public void start(Uri url, WebView view) {
        main.post(() -> {
            stopInternal();
            String origin = WorkspaceNavigationState.originOf(url);
            if (origin == null) return;
            this.webView = view;
            this.watching = origin;
            int current = generation;
            main.postDelayed(() -> {
                if (generation == current && !loaded) {
                    Logger.warn("SlircShell", "Workspace did not answer in time: " + origin);
                    failInternal(null);
                }
            }, TIMEOUT_MS);
        });
    }

    public void stop() {
        main.post(this::stopInternal);
    }

    private void stopInternal() {
        generation++;
        watching = null;
        loaded = false;
    }

    public void didCommit(WebView view, String url) {
        main.post(() -> {
            if (watching == null || loaded || url == null) return;
            Uri uri = Uri.parse(url);
            if (!workspaceState.isActiveOrigin(uri)) return;
            loaded = true;
            int current = generation;
            main.postDelayed(() -> {
                if (generation != current || view == null) return;
                view.evaluateJavascript(READY_SCRIPT, result -> {
                    if (generation != current) return;
                    if ("true".equals(result)) {
                        stopInternal();
                    } else {
                        Logger.warn("SlircShell", "Workspace client did not start in time");
                        failInternal(null);
                    }
                });
            }, TIMEOUT_MS);
        });
    }

    public boolean didFail() {
        String origin = watching;
        if (origin == null) {
            Uri active = workspaceState.getActiveOrigin();
            if (active != null) origin = WorkspaceNavigationState.originOf(active);
        }
        if (origin == null) return false;
        String target = origin;
        main.post(() -> failInternal(target));
        return true;
    }

    private void failInternal(String known) {
        String origin = known != null ? known : watching;
        if (origin == null) return;
        stopInternal();
        if (webView != null) webView.stopLoading();
        onFailure.accept(origin);
    }
}
