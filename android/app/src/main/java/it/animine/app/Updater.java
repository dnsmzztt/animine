package it.animine.app;

import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageInstaller;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.regex.Pattern;

/**
 * Aggiornamenti dell'app Android, con gli stessi stati e controlli dell'app per computer:
 * cerca l'APK nell'ultima release su GitHub, lo scarica solo su richiesta, ne verifica dimensione,
 * SHA-256, versione e firma, poi apre la conferma di installazione di Android.
 */
final class Updater {
    interface Listener {
        void onState(JSONObject state);
    }

    private static final String REPO = "dnsmzztt/anymine";
    private static final String LATEST = "https://api.github.com/repos/" + REPO + "/releases/latest";
    private static final String DOWNLOADS = "https://github.com/" + REPO + "/releases/download/";
    private static final Set<String> ASSET_HOSTS = new HashSet<>(Arrays.asList(
        "release-assets.githubusercontent.com", "objects.githubusercontent.com", "github-releases.githubusercontent.com"));
    private static final Pattern VERSION = Pattern.compile("(0|[1-9]\\d{0,8})\\.(0|[1-9]\\d{0,8})\\.(0|[1-9]\\d{0,8})");
    private static final Pattern DIGEST = Pattern.compile("sha256:[a-f0-9]{64}");
    private static final long MAX_SIZE = 256L * 1024 * 1024;
    private static final String INVALID_RELEASE = "I dati della nuova versione non sono validi. Riprova più tardi.";
    private static final String INVALID_FILE = "Il pacchetto non corrisponde alla release. Ripeti il download.";
    static final String ACTION_RESULT = "it.animine.app.UPDATE_RESULT";

    private static Updater instance;

    private final Context context;
    private final String current;
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private Listener listener;
    private JSONObject state;
    private String version, url, digest;
    private long size;
    private File apk;
    private boolean awaitingPermission;

    static synchronized Updater get(Context context) {
        if (instance == null) instance = new Updater(context.getApplicationContext());
        return instance;
    }

    private Updater(Context context) {
        this.context = context;
        this.current = BuildConfig.VERSION_NAME;
        show("idle", null, null, -1);
        // Gli APK di una sessione precedente non servono più.
        File[] old = folder().listFiles();
        if (old != null) for (File file : old) file.delete();
    }

    synchronized void setListener(Listener listener) {
        this.listener = listener;
    }

    synchronized JSONObject status() {
        return state;
    }

    synchronized JSONObject check() {
        String phase = state.optString("phase");
        if (!phase.equals("idle") && !phase.equals("current") && !phase.equals("available") && !phase.equals("error")) return state;
        show("checking", null, null, -1);
        worker.execute(() -> {
            try {
                boolean found = lookup();
                synchronized (this) {
                    if (found) show("available", version, null, -1);
                    else show("current", null, null, -1);
                }
            } catch (UpdateException e) {
                fail(e.getMessage());
            }
        });
        return state;
    }

    synchronized JSONObject download() {
        if (!state.optString("phase").equals("available")) return state;
        show("downloading", version, null, -1);
        worker.execute(() -> {
            try {
                File file = fetch();
                synchronized (this) {
                    apk = file;
                    show("ready", version, null, -1);
                }
            } catch (UpdateException e) {
                fail(e.getMessage());
            }
        });
        return state;
    }

    synchronized JSONObject install(android.app.Activity activity) {
        if (!state.optString("phase").equals("ready") || apk == null) return state;
        if (Build.VERSION.SDK_INT >= 26 && !context.getPackageManager().canRequestPackageInstalls()) {
            // Senza questo permesso Android rifiuta l'installazione: si apre la sua schermata per concederlo.
            awaitingPermission = true;
            activity.startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                Uri.parse("package:" + context.getPackageName())));
            return show("ready", version,
                "Consenti ad AnyMine di installare app, poi torna qui e premi di nuovo Installa.", -1);
        }
        show("installing", version, null, -1);
        File file = apk;
        worker.execute(() -> {
            try {
                commit(file);
            } catch (IOException | RuntimeException e) {
                synchronized (this) {
                    show("ready", version, "Installazione non avviata. Riprova.", -1);
                }
            }
        });
        return state;
    }

    /** Al ritorno dalle impostazioni: con il permesso concesso il pannello torna pronto, senza avvisi. */
    synchronized void onResume() {
        if (!awaitingPermission || !state.optString("phase").equals("ready")) return;
        if (Build.VERSION.SDK_INT < 26 || context.getPackageManager().canRequestPackageInstalls()) {
            awaitingPermission = false;
            show("ready", version, null, -1);
        }
    }

    /** Esito dell'installazione inviato da Android. */
    synchronized void onInstallResult(Context activityContext, Intent intent) {
        int status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE);
        if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
            Intent confirm = intent.getParcelableExtra(Intent.EXTRA_INTENT);
            if (confirm != null) {
                confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                activityContext.startActivity(confirm);
            }
            return;
        }
        if (status == PackageInstaller.STATUS_SUCCESS) return; // L'app viene sostituita e riavviata.
        String error = status == PackageInstaller.STATUS_FAILURE_ABORTED
            ? "Installazione annullata. Puoi riprovare quando vuoi."
            : status == PackageInstaller.STATUS_FAILURE_STORAGE
                ? "Spazio insufficiente per installare l’aggiornamento."
                : "Android non ha installato l’aggiornamento. Riprova.";
        show("ready", version, error, -1);
    }

    private boolean lookup() throws UpdateException {
        JSONObject release;
        try {
            HttpURLConnection connection = connect(LATEST);
            connection.setRequestProperty("Accept", "application/vnd.github+json");
            connection.setInstanceFollowRedirects(false);
            int code = connection.getResponseCode();
            if (code == 403 || code == 429) throw new UpdateException("GitHub ha limitato le richieste. Riprova più tardi.");
            if (code != 200) throw new UpdateException("Impossibile controllare gli aggiornamenti su GitHub. Riprova più tardi.");
            release = new JSONObject(readSmall(connection));
        } catch (UpdateException e) {
            throw e;
        } catch (Exception e) {
            throw new UpdateException("Impossibile verificare gli aggiornamenti. Controlla la connessione e riprova.");
        }
        if (release.optBoolean("draft", true) || release.optBoolean("prerelease", true)) return false;
        String tag = release.optString("tag_name");
        if (!tag.startsWith("v")) throw new UpdateException(INVALID_RELEASE);
        String next = tag.substring(1);
        if (!newer(next, current)) return false;
        String name = "AnyMine-" + next + "-Android.apk";
        JSONArray assets = release.optJSONArray("assets");
        JSONObject file = null;
        for (int i = 0; assets != null && i < assets.length(); i++) {
            JSONObject asset = assets.optJSONObject(i);
            if (asset != null && name.equals(asset.optString("name"))) file = asset;
        }
        if (file == null || !"uploaded".equals(file.optString("state"))) {
            throw new UpdateException("La nuova versione non è ancora disponibile per Android.");
        }
        String link = file.optString("browser_download_url");
        String hash = file.optString("digest");
        long bytes = file.optLong("size", -1);
        if (!link.equals(DOWNLOADS + "v" + next + "/" + name) || bytes <= 0 || bytes > MAX_SIZE || !DIGEST.matcher(hash).matches()) {
            throw new UpdateException(INVALID_RELEASE);
        }
        synchronized (this) {
            version = next;
            url = link;
            digest = hash;
            size = bytes;
        }
        return true;
    }

    private File fetch() throws UpdateException {
        String expected, link, next;
        long bytes;
        synchronized (this) {
            expected = digest;
            link = url;
            bytes = size;
            next = version;
        }
        File file = new File(folder(), "AnyMine-" + next + ".apk");
        file.delete();
        try {
            HttpURLConnection connection = null;
            for (int hop = 0; hop <= 3; hop++) {
                connection = connect(link);
                connection.setInstanceFollowRedirects(false);
                int code = connection.getResponseCode();
                if (code == 200) break;
                String location = connection.getHeaderField("Location");
                connection.disconnect();
                connection = null;
                if (location == null || code < 300 || code > 308) break;
                URL target = new URL(new URL(link), location);
                if (!"https".equals(target.getProtocol()) || target.getUserInfo() != null || target.getPort() != -1
                    || !ASSET_HOSTS.contains(target.getHost())) {
                    throw new UpdateException("Il collegamento al pacchetto non è attendibile.");
                }
                link = target.toString();
            }
            if (connection == null) throw new UpdateException("Pacchetto non disponibile. Riprova più tardi.");
            long length = connection.getContentLengthLong();
            if (length != -1 && length != bytes) throw new UpdateException(INVALID_FILE);
            MessageDigest sha = MessageDigest.getInstance("SHA-256");
            long received = 0;
            int progress = 0;
            try (InputStream in = connection.getInputStream(); OutputStream out = new FileOutputStream(file)) {
                byte[] buffer = new byte[64 * 1024];
                int read;
                while ((read = in.read(buffer)) != -1) {
                    received += read;
                    if (received > bytes) throw new UpdateException(INVALID_FILE);
                    sha.update(buffer, 0, read);
                    out.write(buffer, 0, read);
                    int percent = (int) Math.min(99, 100 * received / bytes);
                    if (percent > progress) {
                        progress = percent;
                        synchronized (this) {
                            show("downloading", next, null, percent);
                        }
                    }
                }
            }
            if (received != bytes || !expected.equals("sha256:" + hex(sha.digest()))) throw new UpdateException(INVALID_FILE);
            synchronized (this) {
                show("downloading", next, null, 100);
            }
            verifyPackage(file, next);
            return file;
        } catch (UpdateException e) {
            file.delete();
            throw e;
        } catch (Exception e) {
            file.delete();
            throw new UpdateException(file.getUsableSpace() < bytes
                ? "Spazio insufficiente per scaricare l’aggiornamento."
                : "Download non riuscito. Controlla la connessione e riprova.");
        }
    }

    /** L'APK deve essere AnyMine, più recente e firmato con la stessa chiave dell'app installata. */
    @SuppressWarnings("deprecation")
    private void verifyPackage(File file, String next) throws UpdateException {
        PackageManager pm = context.getPackageManager();
        int flags = Build.VERSION.SDK_INT >= 28 ? PackageManager.GET_SIGNING_CERTIFICATES : PackageManager.GET_SIGNATURES;
        PackageInfo archive = pm.getPackageArchiveInfo(file.getPath(), flags);
        PackageInfo installed;
        try {
            installed = pm.getPackageInfo(context.getPackageName(), flags);
        } catch (PackageManager.NameNotFoundException e) {
            throw new UpdateException(INVALID_FILE);
        }
        if (archive == null || !context.getPackageName().equals(archive.packageName) || !next.equals(archive.versionName)
            || archive.versionCode <= installed.versionCode || !sameSigner(archive, installed)) {
            throw new UpdateException(INVALID_FILE);
        }
    }

    @SuppressWarnings("deprecation")
    private static boolean sameSigner(PackageInfo a, PackageInfo b) {
        Signature[] first, second;
        if (Build.VERSION.SDK_INT >= 28) {
            if (a.signingInfo == null || b.signingInfo == null) return false;
            first = a.signingInfo.getApkContentsSigners();
            second = b.signingInfo.getApkContentsSigners();
        } else {
            first = a.signatures;
            second = b.signatures;
        }
        if (first == null || second == null || first.length == 0) return false;
        Set<String> left = new HashSet<>(), right = new HashSet<>();
        for (Signature s : first) left.add(s.toCharsString());
        for (Signature s : second) right.add(s.toCharsString());
        return left.equals(right);
    }

    private void commit(File file) throws IOException {
        PackageInstaller installer = context.getPackageManager().getPackageInstaller();
        PackageInstaller.SessionParams params = new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
        params.setAppPackageName(context.getPackageName());
        if (Build.VERSION.SDK_INT >= 31) params.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_REQUIRED);
        int id = installer.createSession(params);
        try (PackageInstaller.Session session = installer.openSession(id)) {
            try (InputStream in = new FileInputStream(file); OutputStream out = session.openWrite("anymine.apk", 0, file.length())) {
                byte[] buffer = new byte[64 * 1024];
                int read;
                while ((read = in.read(buffer)) != -1) out.write(buffer, 0, read);
                session.fsync(out);
            }
            Intent result = new Intent(ACTION_RESULT).setPackage(context.getPackageName());
            int flags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0);
            PendingIntent pending = PendingIntent.getBroadcast(context, id, result, flags);
            session.commit(pending.getIntentSender());
        }
    }

    private synchronized void fail(String message) {
        apk = null;
        show("error", null, message, -1);
    }

    private JSONObject show(String phase, String next, String error, int progress) {
        JSONObject value = new JSONObject();
        try {
            value.put("phase", phase);
            value.put("current", current);
            if (next != null) value.put("version", next);
            if (error != null) value.put("error", error);
            if (progress >= 0) value.put("progress", progress);
        } catch (org.json.JSONException ignored) {
            // Valori sempre validi.
        }
        state = value;
        if (listener != null) listener.onState(value);
        return value;
    }

    private File folder() {
        File dir = new File(context.getCacheDir(), "updates");
        dir.mkdirs();
        return dir;
    }

    private static HttpURLConnection connect(String address) throws IOException {
        HttpURLConnection connection = (HttpURLConnection) new URL(address).openConnection();
        connection.setConnectTimeout(15000);
        connection.setReadTimeout(45000);
        connection.setRequestProperty("User-Agent", "AnyMine-Updater");
        connection.setRequestProperty("Accept-Encoding", "identity");
        return connection;
    }

    private static String readSmall(HttpURLConnection connection) throws IOException {
        try (InputStream in = connection.getInputStream()) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buffer = new byte[16 * 1024];
            int read;
            while ((read = in.read(buffer)) != -1) {
                out.write(buffer, 0, read);
                if (out.size() > 4 * 1024 * 1024) throw new IOException("Risposta troppo grande");
            }
            return out.toString("UTF-8");
        }
    }

    static boolean newer(String next, String current) throws UpdateException {
        long[] a = parts(next), b = parts(current);
        for (int i = 0; i < 3; i++) if (a[i] != b[i]) return a[i] > b[i];
        return false;
    }

    private static long[] parts(String version) throws UpdateException {
        if (version == null || !VERSION.matcher(version).matches()) throw new UpdateException(INVALID_RELEASE);
        String[] pieces = version.split("\\.");
        return new long[] {Long.parseLong(pieces[0]), Long.parseLong(pieces[1]), Long.parseLong(pieces[2])};
    }

    private static String hex(byte[] bytes) {
        StringBuilder text = new StringBuilder();
        for (byte b : bytes) text.append(String.format(Locale.ROOT, "%02x", b));
        return text.toString();
    }

    static final class UpdateException extends Exception {
        UpdateException(String message) {
            super(message);
        }
    }

    /** Riceve l'esito dell'installazione da Android (non esportato). */
    public static final class ResultReceiver extends BroadcastReceiver {
        @Override
        public void onReceive(Context context, Intent intent) {
            Updater.get(context).onInstallResult(context, intent);
        }
    }
}
