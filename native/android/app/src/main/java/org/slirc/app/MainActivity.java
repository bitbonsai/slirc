package org.slirc.app;

import android.Manifest;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import androidx.activity.OnBackPressedCallback;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.content.ContextCompat;
import androidx.core.splashscreen.SplashScreen;
import androidx.webkit.ScriptHandler;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebViewClient;
import com.getcapacitor.JSObject;
import com.getcapacitor.Logger;
import com.google.firebase.FirebaseApp;
import com.google.firebase.messaging.FirebaseMessaging;
import java.lang.ref.WeakReference;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Set;
import java.util.function.Consumer;
import org.json.JSONArray;
import org.json.JSONObject;

public class MainActivity extends BridgeActivity {
    private static final String WORKSPACE_BRIDGE_NAME = "slircWorkspaceBridge";
    private static WeakReference<MainActivity> runningInstance = new WeakReference<>(null);

    private final WorkspaceNavigationState workspaceState = new WorkspaceNavigationState();
    private StartCover startCover;
    private WorkspaceLoadWatch loadWatch;
    private boolean initialized = false;
    private ScriptHandler workspaceScriptHandler;
    private Consumer<JSObject> pendingPermissionCallback;
    private ActivityResultLauncher<String> notificationPermissionLauncher;

    public static MainActivity getRunningInstance() {
        return runningInstance.get();
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        SplashScreen.installSplashScreen(this);
        registerPlugin(SlircShellPlugin.class);
        super.onCreate(savedInstanceState);
        runningInstance = new WeakReference<>(this);

        SlircMessagingService.ensureChannel(this);

        startCover = new StartCover(this, () -> {
            Uri active = workspaceState.getActiveOrigin();
            return active != null ? active.getHost() : null;
        });
        loadWatch = new WorkspaceLoadWatch(workspaceState, this::showUnreachable);

        notificationPermissionLauncher = registerForActivityResult(
            new ActivityResultContracts.RequestPermission(),
            granted -> {
                Consumer<JSObject> cb = pendingPermissionCallback;
                pendingPermissionCallback = null;
                if (cb != null) resolveNotificationState(cb);
            }
        );

        startCover.show();

        WebView webView = getBridge().getWebView();
        int bg = ContextCompat.getColor(this, R.color.launchBackground);
        getWindow().getDecorView().setBackgroundColor(bg);
        webView.setBackgroundColor(bg);

        installLocalShellInfo(webView);
        installWebViewClient(webView);
        installBackHandler(webView);

        initialized = true;
        handleIncomingIntent(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        if (initialized) handleIncomingIntent(intent);
    }

    @Override
    public void onDestroy() {
        if (runningInstance.get() == this) runningInstance.clear();
        super.onDestroy();
    }

    private void installLocalShellInfo(WebView webView) {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) return;
        String localUrl = getBridge().getLocalUrl();
        if (localUrl == null) return;
        WebViewCompat.addDocumentStartJavaScript(webView, shellInfoScript(), Collections.singleton(localUrl));
    }

    private void installWebViewClient(WebView webView) {
        getBridge().setWebViewClient(new BridgeWebViewClient(getBridge()) {
            @Override
            public void onPageStarted(WebView view, String url, Bitmap favicon) {
                super.onPageStarted(view, url, favicon);
            }

            @Override
            public void onPageCommitVisible(WebView view, String url) {
                super.onPageCommitVisible(view, url);
                loadWatch.didCommit(view, url);
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                if (url != null && workspaceState.isActiveOrigin(Uri.parse(url))) {
                    startCover.settle(view);
                }
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request != null && request.isForMainFrame()) {
                    Logger.warn("SlircShell", "Load failed: " + (error != null ? error.getDescription() : "unknown"));
                    if (loadWatch.didFail()) return;
                }
                super.onReceivedError(view, request, error);
            }

            @Override
            public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse errorResponse) {
                if (request != null && request.isForMainFrame() && errorResponse != null && errorResponse.getStatusCode() >= 500) {
                    Logger.warn("SlircShell", "HTTP error: " + errorResponse.getStatusCode());
                    if (loadWatch.didFail()) return;
                }
                super.onReceivedHttpError(view, request, errorResponse);
            }
        });
    }

    private void installBackHandler(WebView webView) {
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                if (webView.canGoBack()) {
                    webView.goBack();
                } else {
                    setEnabled(false);
                    getOnBackPressedDispatcher().onBackPressed();
                    setEnabled(true);
                }
            }
        });
    }

    public boolean isActiveWorkspaceOrigin(Uri url) {
        return workspaceState.isActiveOrigin(url);
    }

    public void markReady() {
        startCover.ready();
    }

    public void openWorkspace(Uri url) {
        runOnUiThread(() -> {
            workspaceState.setActive(url);
            WebView webView = getBridge().getWebView();
            attachWorkspaceBridge(webView, url);
            startCover.show();
            startCover.opening();
            loadWatch.start(url, webView);
            webView.loadUrl(url.toString());
        });
    }

    public void switchWorkspace(String link) {
        runOnUiThread(() -> {
            if (link != null && !link.isEmpty()) {
                showPicker("link", link);
            } else {
                showPicker("pick", "1");
            }
        });
    }

    public void showUnreachable(String origin) {
        runOnUiThread(() -> showPicker("unreachable", origin));
    }

    private void showPicker(String queryKey, String value) {
        startCover.show();
        loadWatch.stop();
        workspaceState.clear();
        WebView webView = getBridge().getWebView();
        detachWorkspaceBridge(webView);
        String encoded = URLEncoder.encode(value, StandardCharsets.UTF_8);
        String localUrl = getBridge().getLocalUrl();
        webView.loadUrl(localUrl + "/index.html?" + queryKey + "=" + encoded);
    }

    private void handleIncomingIntent(Intent intent) {
        if (intent == null) return;
        String notifOrigin = intent.getStringExtra(SlircMessagingService.EXTRA_ORIGIN);
        String notifUrl = intent.getStringExtra(SlircMessagingService.EXTRA_URL);
        if (notifOrigin != null || notifUrl != null) {
            intent.removeExtra(SlircMessagingService.EXTRA_ORIGIN);
            intent.removeExtra(SlircMessagingService.EXTRA_URL);
            Uri origin = null;
            if (notifOrigin != null) {
                Uri parsed = Uri.parse(notifOrigin);
                if (WorkspaceNavigationState.isValidWorkspaceUrl(parsed)) origin = parsed;
            }
            openNotification(origin, notifUrl != null ? notifUrl : "/");
            return;
        }

        if (Intent.ACTION_VIEW.equals(intent.getAction()) && intent.getData() != null) {
            Uri data = intent.getData();
            String scheme = data.getScheme();
            if ("slirc".equalsIgnoreCase(scheme) || "https".equalsIgnoreCase(scheme)) {
                runOnUiThread(() -> showPicker("link", data.toString()));
            }
        }
    }

    public void openNotification(Uri origin, String rawPath) {
        String path = (rawPath != null && rawPath.startsWith("/") && !rawPath.startsWith("//")) ? rawPath : "/";
        runOnUiThread(() -> {
            WebView webView = getBridge().getWebView();
            if (origin == null || workspaceState.isActiveOrigin(origin)) {
                String jsonPath = JSONObject.quote(path);
                webView.evaluateJavascript(
                    "(() => { const path = " + jsonPath + "; history.pushState(null, '', path); dispatchEvent(new PopStateEvent('popstate', { state: null })); })()",
                    null
                );
            } else {
                String base = WorkspaceNavigationState.originOf(origin);
                if (base != null) showPicker("link", base + path);
            }
        });
    }

    public void isShowingConversation(Uri origin, String path, Consumer<Boolean> callback) {
        if (path == null || path.equals("/") || origin == null || !workspaceState.isActiveOrigin(origin)) {
            callback.accept(false);
            return;
        }
        runOnUiThread(() -> {
            WebView webView = getBridge().getWebView();
            webView.evaluateJavascript(
                "document.visibilityState === 'visible' ? location.pathname + location.hash : ''",
                raw -> {
                    String current = "";
                    if (raw != null && raw.length() >= 2 && raw.startsWith("\"") && raw.endsWith("\"")) {
                        try {
                            current = new JSONArray("[" + raw + "]").getString(0);
                        } catch (Exception ignored) {}
                    }
                    callback.accept(path.equals(current));
                }
            );
        });
    }

    public List<String> readSavedWorkspaces() {
        SharedPreferences prefs = getSharedPreferences("CapacitorStorage", Context.MODE_PRIVATE);
        String raw = prefs.getString("workspaces", "[]");
        List<String> out = new ArrayList<>();
        try {
            JSONArray arr = new JSONArray(raw);
            for (int i = 0; i < arr.length(); i++) {
                String item = arr.optString(i, null);
                if (item != null && !item.isEmpty()) out.add(item);
            }
        } catch (Exception ignored) {}
        return out;
    }

    public void notificationStatus(Consumer<JSObject> callback) {
        resolveNotificationState(callback);
    }

    public void enableNotifications(Consumer<JSObject> callback) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            pendingPermissionCallback = callback;
            notificationPermissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS);
            return;
        }
        resolveNotificationState(callback);
    }

    private void resolveNotificationState(Consumer<JSObject> callback) {
        String permission = currentNotificationPermission();
        if (!"granted".equals(permission)) {
            JSObject res = new JSObject();
            res.put("permission", permission);
            res.put("platform", "fcm");
            callback.accept(res);
            return;
        }

        if (FirebaseApp.getApps(this).isEmpty()) {
            JSObject res = new JSObject();
            res.put("permission", permission);
            res.put("platform", "fcm");
            callback.accept(res);
            return;
        }

        try {
            FirebaseMessaging.getInstance().getToken().addOnCompleteListener(task -> {
                JSObject res = new JSObject();
                res.put("permission", permission);
                res.put("platform", "fcm");
                if (task.isSuccessful() && task.getResult() != null && !task.getResult().isEmpty()) {
                    res.put("token", task.getResult());
                }
                callback.accept(res);
            });
        } catch (Exception ex) {
            Logger.warn("SlircShell", "FCM token fetch failed: " + ex.getMessage());
            JSObject res = new JSObject();
            res.put("permission", permission);
            res.put("platform", "fcm");
            callback.accept(res);
        }
    }

    private String currentNotificationPermission() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            if (ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED) {
                return NotificationManagerCompat.from(this).areNotificationsEnabled() ? "granted" : "denied";
            }
            return shouldShowRequestPermissionRationale(Manifest.permission.POST_NOTIFICATIONS) ? "denied" : "default";
        }
        return NotificationManagerCompat.from(this).areNotificationsEnabled() ? "granted" : "denied";
    }

    /**
     * Attaches a restricted, origin-scoped JS bridge exclusively for the active verified workspace.
     * Remote workspaces only get the 5 allowlisted SlircShell methods — never Preferences,
     * CapacitorHttp, CapacitorCookies, or SlircShell.openWorkspace.
     */
    private void attachWorkspaceBridge(WebView webView, Uri workspaceUrl) {
        detachWorkspaceBridge(webView);
        String origin = WorkspaceNavigationState.originOf(workspaceUrl);
        if (origin == null) return;
        Set<String> allowed = Collections.singleton(origin);

        if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            WebViewCompat.addWebMessageListener(webView, WORKSPACE_BRIDGE_NAME, allowed, (view, message, sourceOrigin, isMainFrame, replyProxy) -> {
                if (!isMainFrame || !origin.equalsIgnoreCase(sourceOrigin.toString())) return;
                handleWorkspaceMessage(message.getData(), replyProxy);
            });
        }

        if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
            workspaceScriptHandler = WebViewCompat.addDocumentStartJavaScript(
                webView,
                shellInfoScript() + "\n" + WORKSPACE_SHIM_SCRIPT,
                allowed
            );
        }
    }

    private void detachWorkspaceBridge(WebView webView) {
        if (workspaceScriptHandler != null) {
            workspaceScriptHandler.remove();
            workspaceScriptHandler = null;
        }
        if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            WebViewCompat.removeWebMessageListener(webView, WORKSPACE_BRIDGE_NAME);
        }
    }

    private void handleWorkspaceMessage(String raw, androidx.webkit.JavaScriptReplyProxy replyProxy) {
        try {
            JSONObject req = new JSONObject(raw);
            String id = req.optString("id", "");
            String method = req.optString("method", "");
            JSONObject options = req.optJSONObject("options");

            switch (method) {
                case "ready":
                    markReady();
                    replySuccess(replyProxy, id, new JSONObject());
                    break;
                case "switchWorkspace":
                    switchWorkspace(options != null ? options.optString("link", null) : null);
                    replySuccess(replyProxy, id, new JSONObject());
                    break;
                case "workspaces": {
                    JSONObject data = new JSONObject();
                    JSONArray arr = new JSONArray();
                    for (String item : readSavedWorkspaces()) arr.put(item);
                    data.put("workspaces", arr);
                    replySuccess(replyProxy, id, data);
                    break;
                }
                case "notificationStatus":
                    notificationStatus(res -> replySuccess(replyProxy, id, res));
                    break;
                case "enableNotifications":
                    enableNotifications(res -> replySuccess(replyProxy, id, res));
                    break;
                default:
                    replyError(replyProxy, id, "This page can't use that feature of the app.");
                    break;
            }
        } catch (Exception ex) {
            Logger.warn("SlircShell", "Workspace bridge error: " + ex.getMessage());
        }
    }

    private void replySuccess(androidx.webkit.JavaScriptReplyProxy replyProxy, String id, JSONObject data) {
        try {
            JSONObject msg = new JSONObject();
            msg.put("id", id);
            msg.put("ok", true);
            msg.put("data", data);
            runOnUiThread(() -> replyProxy.postMessage(msg.toString()));
        } catch (Exception ignored) {}
    }

    private void replyError(androidx.webkit.JavaScriptReplyProxy replyProxy, String id, String message) {
        try {
            JSONObject msg = new JSONObject();
            msg.put("id", id);
            msg.put("ok", false);
            msg.put("error", message);
            runOnUiThread(() -> replyProxy.postMessage(msg.toString()));
        } catch (Exception ignored) {}
    }

    private String shellInfoScript() {
        try {
            JSONObject info = new JSONObject();
            info.put("version", BuildConfig.VERSION_NAME);
            info.put("build", String.valueOf(BuildConfig.VERSION_CODE));
            info.put("platform", "android");
            return "window.SlircShellInfo = Object.freeze(" + info.toString() + ");";
        } catch (Exception ex) {
            return "window.SlircShellInfo = Object.freeze({ platform: 'android' });";
        }
    }

    private static final String WORKSPACE_SHIM_SCRIPT =
        "(() => {" +
        "  if (!window.slircWorkspaceBridge || window.Capacitor) return;" +
        "  let nextId = 1;" +
        "  const pending = new Map();" +
        "  window.slircWorkspaceBridge.onmessage = (event) => {" +
        "    try {" +
        "      const msg = JSON.parse(event.data);" +
        "      const entry = pending.get(msg.id);" +
        "      if (!entry) return;" +
        "      pending.delete(msg.id);" +
        "      if (msg.ok) entry.resolve(msg.data || {});" +
        "      else entry.reject(new Error(msg.error || 'Unavailable'));" +
        "    } catch (_) {}" +
        "  };" +
        "  const call = (method, options) => new Promise((resolve, reject) => {" +
        "    const id = String(nextId++);" +
        "    pending.set(id, { resolve, reject });" +
        "    window.slircWorkspaceBridge.postMessage(JSON.stringify({ id, method, options: options || {} }));" +
        "  });" +
        "  const SlircShell = Object.freeze({" +
        "    ready: () => call('ready')," +
        "    switchWorkspace: (options) => call('switchWorkspace', options)," +
        "    workspaces: () => call('workspaces')," +
        "    notificationStatus: () => call('notificationStatus')," +
        "    enableNotifications: () => call('enableNotifications')," +
        "  });" +
        "  window.Capacitor = Object.freeze({" +
        "    isNativePlatform: () => true," +
        "    getPlatform: () => 'android'," +
        "    isPluginAvailable: (name) => name === 'SlircShell'," +
        "    Plugins: Object.freeze({ SlircShell })," +
        "  });" +
        "})();";
}
