package it.anymine.app;

import android.content.Context;
import android.content.pm.PackageInfo;
import android.content.res.AssetManager;
import android.util.Log;

import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.SecureRandom;

/**
 * Il server di AnyMine (lo stesso del desktop) gira dentro l'app, con Node per Android.
 * Node si può avviare una sola volta per processo: l'istanza resta viva finché vive l'app.
 */
public final class NodeRuntime {
    private static final String TAG = "AnyMine";
    private static final String PROJECT = "nodejs-project";
    private static NodeRuntime instance;

    static {
        System.loadLibrary("node");
        System.loadLibrary("native-lib");
    }

    private static native int startNode(String logPath, String[] arguments);

    private volatile int port = -1;
    private final File portFile;
    public final String token;
    private volatile String failure;
    private volatile File log;

    private NodeRuntime(Context context, String token) {
        this.portFile = new File(context.getFilesDir(), "node-port");
        this.token = token;
        // Il file della porta lasciato dall'avvio precedente va tolto prima che qualcuno lo legga:
        // altrimenti l'app aspetterebbe sulla porta vecchia e potrebbe mandare la chiave a un altro programma.
        portFile.delete();
    }

    public static synchronized NodeRuntime get(Context context) {
        if (instance == null) {
            instance = new NodeRuntime(context.getApplicationContext(), newToken());
            instance.launch(context.getApplicationContext());
        }
        return instance;
    }

    public static synchronized NodeRuntime current() {
        return instance;
    }

    public int port() {
        return port;
    }

    public String baseUrl() {
        return "http://127.0.0.1:" + port;
    }

    public String failure() {
        return failure;
    }

    /** Ultime righe scritte da Node, per capire perché si è fermato. */
    public String logTail() {
        File file = log;
        if (file == null || !file.exists()) return "";
        String text = read(file).trim();
        return text.isEmpty() ? "" : "\n\n" + text.substring(Math.max(0, text.length() - 1500));
    }

    /** Attende che il server risponda; false se Node si è fermato o il tempo è scaduto. */
    public boolean waitUntilReady(long timeoutMs) {
        long end = System.currentTimeMillis() + timeoutMs;
        while (System.currentTimeMillis() < end && failure == null) {
            // La porta la sceglie Node e la scrive solo dopo essersi messo in ascolto: prima di allora
            // non si contatta nessuno, così la chiave non può finire a un altro programma.
            if (port < 0 && portFile.exists()) {
                try {
                    port = Integer.parseInt(read(portFile).trim());
                } catch (NumberFormatException ignored) {
                    // File non ancora completo.
                }
            }
            if (port < 0) {
                try {
                    Thread.sleep(150);
                } catch (InterruptedException e) {
                    return false;
                }
                continue;
            }
            try {
                HttpURLConnection connection = open("/api/capabilities");
                int code = connection.getResponseCode();
                connection.disconnect();
                if (code == 200) return true;
            } catch (IOException ignored) {
                // Il server non ascolta ancora.
            }
            try {
                Thread.sleep(150);
            } catch (InterruptedException e) {
                return false;
            }
        }
        return false;
    }

    /** Richiesta al server con la chiave di sessione dell'app. */
    public HttpURLConnection open(String path) throws IOException {
        if (port < 0) throw new IOException("Server non ancora pronto");
        HttpURLConnection connection = (HttpURLConnection) new URL(baseUrl() + path).openConnection();
        connection.setConnectTimeout(2000);
        connection.setReadTimeout(5000);
        connection.setRequestProperty("x-anymine-token", token);
        return connection;
    }

    private void launch(Context context) {
        Thread thread = new Thread(null, () -> {
            try {
                File project = new File(context.getFilesDir(), PROJECT);
                prepareProject(context, project);
                File data = new File(context.getFilesDir(), "library");
                data.mkdirs();
                // Configurazione in un file privato che Node legge e cancella subito.
                JSONObject config = new JSONObject();
                config.put("portFile", portFile.getAbsolutePath());
                config.put("token", token);
                config.put("dataDir", data.getAbsolutePath());
                config.put("downloadsDir", Storage.defaultFolder(context).getAbsolutePath());
                config.put("tmpDir", context.getCacheDir().getAbsolutePath());
                config.put("homeDir", context.getFilesDir().getAbsolutePath());
                File configFile = new File(context.getFilesDir(), "node-config.json");
                try (OutputStream out = new FileOutputStream(configFile)) {
                    out.write(config.toString().getBytes("UTF-8"));
                }
                log = new File(context.getFilesDir(), "node.log");
                java.util.List<String> args = new java.util.ArrayList<>();
                args.add("node");
                // Solo build di prova: opzioni extra per Node da files/node-flags (una per riga).
                File flags = new File(context.getFilesDir(), "node-flags");
                if (BuildConfig.DEBUG && flags.exists()) {
                    for (String line : read(flags).split("\n")) if (!line.trim().isEmpty()) args.add(line.trim());
                }
                if (!args.contains("-e")) {
                    args.add(new File(project, "main.js").getAbsolutePath());
                    args.add(configFile.getAbsolutePath());
                }
                int code = startNode(log.getAbsolutePath(), args.toArray(new String[0]));
                failure = "Il motore di AnyMine si è fermato (codice " + code + ")." + logTail();
            } catch (Throwable error) {
                Log.e(TAG, "Avvio di Node non riuscito", error);
                failure = "Avvio non riuscito: " + error.getMessage();
            }
        }, "anymine-node", 16 * 1024 * 1024);
        thread.setDaemon(true);
        thread.start();
    }

    /** Copia server e interfaccia fuori dall'APK, solo dopo un'installazione o un aggiornamento. */
    private static void prepareProject(Context context, File project) throws Exception {
        PackageInfo info = context.getPackageManager().getPackageInfo(context.getPackageName(), 0);
        String stamp = info.lastUpdateTime + ":" + info.versionName;
        File marker = new File(project, ".installed");
        if (marker.exists() && stamp.equals(read(marker))) return;
        delete(project);
        copyAssets(context.getAssets(), PROJECT, project);
        try (OutputStream out = new FileOutputStream(marker)) {
            out.write(stamp.getBytes("UTF-8"));
        }
    }

    private static void copyAssets(AssetManager assets, String path, File target) throws IOException {
        String[] children = assets.list(path);
        if (children == null || children.length == 0) {
            target.getParentFile().mkdirs();
            try (InputStream in = assets.open(path); OutputStream out = new FileOutputStream(target)) {
                byte[] buffer = new byte[64 * 1024];
                int size;
                while ((size = in.read(buffer)) > 0) out.write(buffer, 0, size);
            }
            return;
        }
        target.mkdirs();
        for (String child : children) copyAssets(assets, path + "/" + child, new File(target, child));
    }

    private static String read(File file) {
        try (InputStream in = new java.io.FileInputStream(file)) {
            byte[] bytes = new byte[(int) file.length()];
            int size = in.read(bytes);
            return new String(bytes, 0, Math.max(0, size), "UTF-8");
        } catch (IOException e) {
            return "";
        }
    }

    private static void delete(File file) {
        File[] children = file.listFiles();
        if (children != null) for (File child : children) delete(child);
        file.delete();
    }

    private static String newToken() {
        byte[] bytes = new byte[32];
        new SecureRandom().nextBytes(bytes);
        StringBuilder hex = new StringBuilder();
        for (byte value : bytes) hex.append(String.format("%02x", value));
        return hex.toString();
    }
}
