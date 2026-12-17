package it.anymine.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;

/**
 * Tiene vivi i download quando l'app va in secondo piano o lo schermo si spegne.
 * Chiede lo stato al server ogni pochi secondi e si chiude da solo quando la coda è vuota.
 */
public class DownloadService extends Service {
    private static final String CHANNEL = "downloads";
    private static final int NOTIFICATION = 1;
    private static final long INTERVAL = 5000;

    private final Handler handler = new Handler(Looper.getMainLooper());
    private PowerManager.WakeLock wakeLock;
    private boolean running;
    private int failures;
    private int lastStartId;

    static void start(Context context) {
        Intent intent = new Intent(context, DownloadService.class);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) context.startForegroundService(intent);
        else context.startService(intent);
    }

    @Override
    public void onCreate() {
        super.onCreate();
        NotificationManager manager = getSystemService(NotificationManager.class);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && manager != null) {
            NotificationChannel channel = new NotificationChannel(CHANNEL, "Download", NotificationManager.IMPORTANCE_LOW);
            channel.setShowBadge(false);
            manager.createNotificationChannel(channel);
        }
        PowerManager power = (PowerManager) getSystemService(POWER_SERVICE);
        wakeLock = power.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "AnyMine:downloads");
        wakeLock.setReferenceCounted(false);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        lastStartId = startId;
        Notification notification = build("Download in corso", "Preparazione…", 0);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(NOTIFICATION, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
        } else {
            startForeground(NOTIFICATION, notification);
        }
        wakeLock.acquire(6 * 60 * 60 * 1000L);
        if (!running) {
            running = true;
            handler.post(this::poll);
        }
        return START_NOT_STICKY;
    }

    private void poll() {
        new Thread(() -> {
            JSONObject state = fetchState();
            handler.post(() -> apply(state));
        }, "anymine-download-state").start();
    }

    private JSONObject fetchState() {
        NodeRuntime node = NodeRuntime.current();
        if (node == null) return null;
        try {
            HttpURLConnection connection = node.open("/api/downloads");
            try (InputStream in = connection.getInputStream()) {
                ByteArrayOutputStream out = new ByteArrayOutputStream();
                byte[] buffer = new byte[16 * 1024];
                int size;
                while ((size = in.read(buffer)) > 0) out.write(buffer, 0, size);
                return new JSONObject(out.toString("UTF-8"));
            } finally {
                connection.disconnect();
            }
        } catch (Exception e) {
            return null;
        }
    }

    private void apply(JSONObject state) {
        if (!running) return;
        JSONObject current = null;
        int waiting = 0;
        JSONArray items = state == null ? null : state.optJSONArray("items");
        for (int i = 0; items != null && i < items.length(); i++) {
            JSONObject item = items.optJSONObject(i);
            if (item == null) continue;
            String status = item.optString("status");
            if ("downloading".equals(status)) current = item;
            // In coda su un disco scollegato non conta: non può partire finché non lo ricolleghi.
            else if ("queued".equals(status) && item.optBoolean("available", true)) waiting++;
        }
        // Una risposta mancata (server occupato) non basta per chiudere: si ferma dopo tre di fila.
        if (state == null) {
            if (++failures >= 3) stop();
            else handler.postDelayed(this::poll, INTERVAL);
            return;
        }
        failures = 0;
        if (current == null && waiting == 0) {
            stop();
            return;
        }
        String title = "Download in corso";
        String text = waiting + (waiting == 1 ? " episodio in coda" : " episodi in coda");
        int progress = 0;
        if (current != null) {
            JSONObject series = current.optJSONObject("series");
            JSONObject episode = current.optJSONObject("episode");
            title = series != null ? series.optString("title", title) : title;
            progress = (int) Math.round(current.optDouble("progress", 0) * 100);
            text = "Episodio " + (episode != null ? episode.optString("number") : "") + " · " + progress + "%"
                + (waiting > 0 ? " · altri " + waiting + " in coda" : "");
        } else if (state.optBoolean("pausedForStreaming")) {
            text = "In pausa mentre guardi un episodio";
        }
        NotificationManager manager = getSystemService(NotificationManager.class);
        if (manager != null) manager.notify(NOTIFICATION, build(title, text, progress));
        handler.postDelayed(this::poll, INTERVAL);
    }

    private Notification build(String title, String text, int progress) {
        Intent open = new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent pending = PendingIntent.getActivity(this, 0, open, PendingIntent.FLAG_IMMUTABLE);
        Notification.Builder builder = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
            ? new Notification.Builder(this, CHANNEL) : new Notification.Builder(this);
        return builder.setSmallIcon(R.drawable.ic_download)
            .setContentTitle(title)
            .setContentText(text)
            .setProgress(100, progress, progress == 0)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setContentIntent(pending)
            .build();
    }

    private void stop() {
        running = false;
        handler.removeCallbacksAndMessages(null);
        if (wakeLock.isHeld()) wakeLock.release();
        stopForeground(true);
        stopSelf(lastStartId);
    }

    /** Android 15 limita i servizi di sincronizzazione a 6 ore al giorno: allo scadere si chiude. */
    @Override
    public void onTimeout(int startId, int fgsType) {
        stop();
    }

    @Override
    public void onDestroy() {
        running = false;
        handler.removeCallbacksAndMessages(null);
        if (wakeLock != null && wakeLock.isHeld()) wakeLock.release();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
