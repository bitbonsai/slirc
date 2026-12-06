package org.slirc.app;

import android.net.Uri;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.List;

/**
 * Capacitor plugin for the bundled picker (https://localhost) and navigation policy.
 * Remote workspace pages never get Capacitor's full androidBridge; instead MainActivity exposes
 * only the 5 allowlisted workspace methods over a dedicated origin-scoped WebMessageListener.
 */
@CapacitorPlugin(name = "SlircShell")
public class SlircShellPlugin extends Plugin {

    private MainActivity mainActivity() {
        return getActivity() instanceof MainActivity ? (MainActivity) getActivity() : null;
    }

    @Override
    public Boolean shouldOverrideLoad(Uri url) {
        MainActivity activity = mainActivity();
        if (activity == null || url == null) return null;
        if (activity.isActiveWorkspaceOrigin(url)) {
            return Boolean.FALSE;
        }
        return null;
    }

    @PluginMethod
    public void openWorkspace(PluginCall call) {
        MainActivity activity = mainActivity();
        String raw = call.getString("url");
        if (activity == null || raw == null) {
            call.reject("Invalid workspace address.");
            return;
        }
        Uri uri = Uri.parse(raw);
        if (!WorkspaceNavigationState.isValidWorkspaceUrl(uri)) {
            call.reject("Invalid workspace address.");
            return;
        }
        activity.openWorkspace(uri);
        call.resolve();
    }

    @PluginMethod
    public void ready(PluginCall call) {
        MainActivity activity = mainActivity();
        if (activity != null) activity.markReady();
        call.resolve();
    }

    @PluginMethod
    public void switchWorkspace(PluginCall call) {
        MainActivity activity = mainActivity();
        if (activity == null) {
            call.reject("The picker is unavailable.");
            return;
        }
        activity.switchWorkspace(call.getString("link"));
        call.resolve();
    }

    @PluginMethod
    public void workspaces(PluginCall call) {
        MainActivity activity = mainActivity();
        JSArray list = new JSArray();
        if (activity != null) {
            List<String> items = activity.readSavedWorkspaces();
            for (String item : items) list.put(item);
        }
        JSObject result = new JSObject();
        result.put("workspaces", list);
        call.resolve(result);
    }

    @PluginMethod
    public void notificationStatus(PluginCall call) {
        MainActivity activity = mainActivity();
        if (activity == null) {
            call.reject("Activity unavailable.");
            return;
        }
        activity.notificationStatus(result -> call.resolve(result));
    }

    @PluginMethod
    public void enableNotifications(PluginCall call) {
        MainActivity activity = mainActivity();
        if (activity == null) {
            call.reject("Activity unavailable.");
            return;
        }
        activity.enableNotifications(result -> call.resolve(result));
    }
}
