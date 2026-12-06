package org.slirc.app;

import android.Manifest;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.content.ContextCompat;
import com.google.firebase.messaging.FirebaseMessagingService;
import com.google.firebase.messaging.RemoteMessage;
import java.util.Map;

/**
 * Receives FCM data messages from Slirc workspaces, suppresses banners when that conversation
 * is already visible in the foreground, and routes notification taps to MainActivity.
 */
public class SlircMessagingService extends FirebaseMessagingService {
    public static final String CHANNEL_ID = "slirc_messages";
    public static final String EXTRA_ORIGIN = "slirc_origin";
    public static final String EXTRA_URL = "slirc_url";

    public static void ensureChannel(Context context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        if (manager == null || manager.getNotificationChannel(CHANNEL_ID) != null) return;
        NotificationChannel channel = new NotificationChannel(
            CHANNEL_ID,
            "Messages",
            NotificationManager.IMPORTANCE_HIGH
        );
        channel.setDescription("New messages and mentions from your Slirc workspaces");
        manager.createNotificationChannel(channel);
    }

    @Override
    public void onNewToken(String token) {
        // The web client syncs the current token via SlircShell.notificationStatus() when opened.
    }

    @Override
    public void onMessageReceived(RemoteMessage message) {
        Map<String, String> data = message.getData();
        String title = data.get("title");
        String body = data.get("body");
        if (title == null && message.getNotification() != null) {
            title = message.getNotification().getTitle();
        }
        if (body == null && message.getNotification() != null) {
            body = message.getNotification().getBody();
        }
        if ((title == null || title.isEmpty()) && (body == null || body.isEmpty())) return;

        String rawOrigin = data.get("origin");
        Uri origin = null;
        if (rawOrigin != null && !rawOrigin.isEmpty()) {
            Uri parsed = Uri.parse(rawOrigin);
            if (WorkspaceNavigationState.isValidWorkspaceUrl(parsed)) origin = parsed;
        }
        String rawPath = data.get("url");
        String path = (rawPath != null && rawPath.startsWith("/") && !rawPath.startsWith("//")) ? rawPath : "/";
        String thread = data.get("thread");

        Uri finalOrigin = origin;
        String finalTitle = title != null ? title : "Slirc";
        String finalBody = body != null ? body : "";
        String tag = (finalOrigin != null ? finalOrigin.toString() : "") + "|" + (thread != null ? thread : path);

        MainActivity active = MainActivity.getRunningInstance();
        if (active != null) {
            active.isShowingConversation(finalOrigin, path, showing -> {
                if (!showing) showNotification(finalTitle, finalBody, finalOrigin, path, tag);
            });
        } else {
            showNotification(finalTitle, finalBody, finalOrigin, path, tag);
        }
    }

    private void showNotification(String title, String body, Uri origin, String path, String tag) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            return;
        }
        ensureChannel(this);

        Intent intent = new Intent(this, MainActivity.class);
        intent.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        if (origin != null) intent.putExtra(EXTRA_ORIGIN, origin.toString());
        intent.putExtra(EXTRA_URL, path);

        int requestCode = tag.hashCode();
        PendingIntent pending = PendingIntent.getActivity(
            this,
            requestCode,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        NotificationCompat.Builder builder = new NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.mipmap.ic_launcher_round)
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(new NotificationCompat.BigTextStyle().bigText(body))
            .setAutoCancel(true)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setContentIntent(pending);

        NotificationManagerCompat.from(this).notify(tag, 0, builder.build());
    }
}
