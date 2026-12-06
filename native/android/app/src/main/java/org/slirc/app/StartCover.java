package org.slirc.app;

import android.app.Activity;
import android.os.Handler;
import android.os.Looper;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.WebView;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.TextView;
import androidx.core.content.ContextCompat;
import java.util.function.Supplier;

/**
 * Holds the app mark over the WebView from launch through the picker and workspace page load,
 * fading out once the picker or workspace paints and calls SlircShell.ready().
 */
public final class StartCover {
    private static final long CAPTION_DELAY_MS = 3_000L;
    private static final long GIVE_UP_MS = 12_000L;
    private static final long BUSY_GRACE_MS = 1_000L;
    private static final long PRESENT_LAG_MS = 350L;
    private static final long FADE_MS = 200L;
    private static final long POLL_MS = 50L;

    // -1 for a page that sends "ready" itself (html[data-shell]), 0 while booting,
    // 1 once shown but still animating, 2 when idle.
    private static final String STATE_SCRIPT =
        "(function(){" +
        "if (document.documentElement.dataset.shell) return -1;" +
        "if (!document.querySelector('[data-client-root]') || document.documentElement.classList.contains('booting')) return 0;" +
        "return document.getAnimations().some(function(a){ return a.playState === 'running'; }) ? 1 : 2;" +
        "})()";

    private final Activity activity;
    private final Supplier<String> hostNameSupplier;
    private final Handler main = new Handler(Looper.getMainLooper());
    private FrameLayout overlay;
    private TextView captionView;
    private int generation = 0;
    private int captionGeneration = 0;

    public StartCover(Activity activity, Supplier<String> hostNameSupplier) {
        this.activity = activity;
        this.hostNameSupplier = hostNameSupplier;
    }

    public void show() {
        main.post(() -> {
            generation++;
            int current = generation;
            if (overlay == null) {
                ViewGroup root = activity.findViewById(android.R.id.content);
                if (root == null) return;

                FrameLayout cover = new FrameLayout(activity);
                cover.setLayoutParams(new FrameLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.MATCH_PARENT
                ));
                cover.setBackgroundColor(ContextCompat.getColor(activity, R.color.launchBackground));
                cover.setClickable(false);
                cover.setFocusable(false);

                LinearLayout stack = new LinearLayout(activity);
                stack.setOrientation(LinearLayout.VERTICAL);
                stack.setGravity(Gravity.CENTER);
                FrameLayout.LayoutParams stackParams = new FrameLayout.LayoutParams(
                    ViewGroup.LayoutParams.WRAP_CONTENT,
                    ViewGroup.LayoutParams.WRAP_CONTENT,
                    Gravity.CENTER
                );

                ImageView mark = new ImageView(activity);
                int markPx = Math.round(TypedValue.applyDimension(
                    TypedValue.COMPLEX_UNIT_DIP, 72, activity.getResources().getDisplayMetrics()
                ));
                mark.setLayoutParams(new LinearLayout.LayoutParams(markPx, markPx));
                mark.setImageResource(R.mipmap.ic_launcher_round);
                stack.addView(mark);

                TextView caption = new TextView(activity);
                LinearLayout.LayoutParams capParams = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.WRAP_CONTENT,
                    ViewGroup.LayoutParams.WRAP_CONTENT
                );
                capParams.topMargin = Math.round(TypedValue.applyDimension(
                    TypedValue.COMPLEX_UNIT_DIP, 18, activity.getResources().getDisplayMetrics()
                ));
                caption.setLayoutParams(capParams);
                caption.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
                caption.setTextColor(ContextCompat.getColor(activity, R.color.launchCaption));
                caption.setAlpha(0f);
                stack.addView(caption);

                cover.addView(stack, stackParams);
                root.addView(cover);
                overlay = cover;
                captionView = caption;
            } else {
                overlay.animate().cancel();
                overlay.setAlpha(1f);
                if (captionView != null) {
                    captionView.animate().cancel();
                    captionView.setAlpha(0f);
                    captionView.setText("");
                }
            }

            main.postDelayed(() -> {
                if (generation == current) hide(0);
            }, GIVE_UP_MS);
        });
    }

    public void opening() {
        main.post(() -> {
            captionGeneration++;
            int token = captionGeneration;
            main.postDelayed(() -> {
                if (captionGeneration != token || overlay == null || captionView == null) return;
                String host = hostNameSupplier.get();
                if (host == null || host.isEmpty()) return;
                captionView.setText("Opening " + host + "\u2026");
                captionView.animate().alpha(1f).setDuration(FADE_MS).start();
            }, CAPTION_DELAY_MS);
        });
    }

    public void settle(WebView webView) {
        main.post(() -> {
            if (overlay == null || webView == null) return;
            poll(webView, generation, -1L);
        });
    }

    private void poll(WebView webView, int current, long bootedAtMs) {
        if (generation != current || overlay == null) return;
        webView.evaluateJavascript(STATE_SCRIPT, value -> {
            if (generation != current || overlay == null) return;
            int state = 0;
            try {
                if (value != null && !value.equals("null")) state = Integer.parseInt(value.trim());
            } catch (NumberFormatException ignored) {}
            if (state < 0) return;
            long booted = bootedAtMs;
            if (state > 0 && booted < 0) booted = System.currentTimeMillis();
            if (state == 2 || (booted >= 0 && System.currentTimeMillis() - booted > BUSY_GRACE_MS)) {
                hide(FADE_MS);
                return;
            }
            long nextBooted = booted;
            main.postDelayed(() -> poll(webView, current, nextBooted), POLL_MS);
        });
    }

    public void ready() {
        main.post(() -> {
            int current = generation;
            main.postDelayed(() -> {
                if (generation == current) hide(FADE_MS);
            }, PRESENT_LAG_MS);
        });
    }

    public void hide(long fadeMs) {
        main.post(() -> {
            generation++;
            captionGeneration++;
            View view = overlay;
            if (view == null) return;
            overlay = null;
            captionView = null;
            if (fadeMs <= 0) {
                ViewGroup parent = (ViewGroup) view.getParent();
                if (parent != null) parent.removeView(view);
                return;
            }
            view.animate().alpha(0f).setDuration(fadeMs).withEndAction(() -> {
                ViewGroup parent = (ViewGroup) view.getParent();
                if (parent != null) parent.removeView(view);
            }).start();
        });
    }
}
