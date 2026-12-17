package it.animine.app;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.UiModeManager;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;

/** Una WebView a schermo intero sull'interfaccia di AnyMine, servita dal server dentro l'app. */
public class MainActivity extends Activity {
    private WebView web;
    private FrameLayout root;
    private View fullscreen;
    private WebChromeClient.CustomViewCallback fullscreenCallback;
    private boolean askedNotifications;
    private boolean pendingService;
    private volatile boolean localPage;
    private boolean checkedUpdates;
    private final android.os.Handler handler = new android.os.Handler(android.os.Looper.getMainLooper());
    private final Runnable periodicCheck = new Runnable() {
        @Override
        public void run() {
            Updater.get(MainActivity.this).check();
            handler.postDelayed(this, 4 * 60 * 60 * 1000L);
        }
    };

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().setStatusBarColor(Color.parseColor("#0b0d14"));
        getWindow().setNavigationBarColor(Color.parseColor("#0b0d14"));
        root = new FrameLayout(this);
        root.setBackgroundColor(Color.parseColor("#0b0d14"));
        web = new WebView(this);
        web.setBackgroundColor(Color.parseColor("#0b0d14"));
        root.addView(web, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        setContentView(root);
        // Da Android 15 l'app si disegna sotto barra di stato e barra dei gesti: i margini tengono
        // l'interfaccia fra le due (e fuori dal foro della fotocamera). Video a schermo intero e TV: nessun margine.
        root.setOnApplyWindowInsetsListener((view, insets) -> {
            if (fullscreen != null || isTv()) {
                view.setPadding(0, 0, 0, 0);
            } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                android.graphics.Insets bars = insets.getInsets(WindowInsets.Type.systemBars()
                    | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                view.setPadding(bars.left, bars.top, bars.right, bars.bottom);
            } else {
                view.setPadding(insets.getSystemWindowInsetLeft(), insets.getSystemWindowInsetTop(),
                    insets.getSystemWindowInsetRight(), insets.getSystemWindowInsetBottom());
            }
            return insets;
        });
        if (isTv()) hideSystemBars();

        // Ispezione della pagina solo nelle build di prova, mai nell'APK di rilascio.
        if (BuildConfig.DEBUG) WebView.setWebContentsDebuggingEnabled(true);
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setSupportZoom(false);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setUserAgentString(settings.getUserAgentString() + " AniMineAndroid/" + BuildConfig.VERSION_NAME);
        CookieManager.getInstance().setAcceptCookie(true);
        web.addJavascriptInterface(new Bridge(), "aniMineAndroid");
        web.setWebViewClient(new Client());
        web.setWebChromeClient(new Chrome());
        web.loadDataWithBaseURL(null, page("Avvio di AnyMine…"), "text/html", "UTF-8", null);
        // Android 13+: il tasto e il gesto Indietro arrivano qui (onBackPressed non viene più chiamato
        // nelle versioni recenti); la pagina decide se tornare indietro di un passo o uscire.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                android.window.OnBackInvokedDispatcher.PRIORITY_DEFAULT, this::handleBack);
        }

        // Lo stato degli aggiornamenti arriva alla pagina solo quando mostra l'interfaccia di AnyMine.
        Updater.get(this).setListener(update -> runOnUiThread(() -> {
            if (localPage && web != null) {
                web.evaluateJavascript("window.__aniMineUpdateState && window.__aniMineUpdateState(" + update + ")", null);
            }
        }));

        NodeRuntime node = NodeRuntime.get(this);
        new Thread(() -> {
            boolean ready = node.waitUntilReady(180000);
            runOnUiThread(() -> {
                if (isFinishing()) return;
                if (ready) web.loadUrl(node.baseUrl() + "/__start?t=" + node.token);
                else web.loadDataWithBaseURL(null, page(node.failure() != null ? node.failure()
                    : "AnyMine non si è avviato in tempo. Chiudi e riapri l'app." + node.logTail()), "text/html", "UTF-8", null);
            });
        }, "animine-wait").start();
    }

    private boolean isTv() {
        UiModeManager modes = (UiModeManager) getSystemService(UI_MODE_SERVICE);
        return modes != null && modes.getCurrentModeType() == Configuration.UI_MODE_TYPE_TELEVISION;
    }

    @SuppressWarnings("deprecation")
    private void hideSystemBars() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            WindowInsetsController controller = getWindow().getInsetsController();
            if (controller != null) {
                controller.hide(WindowInsets.Type.systemBars());
                controller.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
            }
        } else {
            getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_FULLSCREEN
                | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY);
        }
    }

    @SuppressWarnings("deprecation")
    private void showSystemBars() {
        if (isTv()) return;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            WindowInsetsController controller = getWindow().getInsetsController();
            if (controller != null) controller.show(WindowInsets.Type.systemBars());
        } else {
            getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_VISIBLE);
        }
    }

    private static String page(String message) {
        String safe = message.replace("&", "&amp;").replace("<", "&lt;");
        return "<!doctype html><meta name=viewport content='width=device-width'><body style='margin:0;height:100vh;"
            + "display:grid;place-items:center;background:#0b0d14;color:#eef1f8;font:16px system-ui,sans-serif'>"
            + "<p style='padding:24px;text-align:center;white-space:pre-wrap;max-width:900px'>" + safe + "</p>";
    }

    @SuppressWarnings("deprecation")
    @Override
    public void onBackPressed() {
        handleBack();
    }

    private void handleBack() {
        if (fullscreen != null) {
            fullscreenCallback.onCustomViewHidden();
            return;
        }
        web.evaluateJavascript("window.aniMineBack ? window.aniMineBack() : false", result -> {
            if (!"true".equals(result)) moveTaskToBack(true);
        });
    }

    @Override
    protected void onPause() {
        super.onPause();
        web.onPause();
    }

    @Override
    protected void onResume() {
        super.onResume();
        web.onResume();
        Updater.get(this).onResume();
        if (pendingService) {
            pendingService = false;
            try {
                DownloadService.start(this);
            } catch (RuntimeException ignored) {
                // Riprova al prossimo download.
            }
        }
    }

    @Override
    protected void onDestroy() {
        // Node resta attivo nel processo (non si può riavviare): si chiude solo la WebView.
        handler.removeCallbacks(periodicCheck);
        Updater.get(this).setListener(null);
        localPage = false;
        root.removeView(web);
        web.destroy();
        super.onDestroy();
    }

    private final class Client extends WebViewClient {
        @Override
        public void onPageStarted(WebView view, String url, android.graphics.Bitmap favicon) {
            localPage = isLocal(Uri.parse(url));
        }

        @Override
        public void onPageFinished(WebView view, String url) {
            localPage = isLocal(Uri.parse(url));
            // Primo controllo appena l'interfaccia è pronta, poi ogni 4 ore come sul computer.
            if (localPage && !checkedUpdates) {
                checkedUpdates = true;
                handler.post(periodicCheck);
            }
        }

        @Override
        public void doUpdateVisitedHistory(WebView view, String url, boolean isReload) {
            localPage = isLocal(Uri.parse(url));
        }

        private boolean isLocal(Uri uri) {
            NodeRuntime node = NodeRuntime.current();
            return node != null && "http".equals(uri.getScheme()) && "127.0.0.1".equals(uri.getHost()) && uri.getPort() == node.port();
        }

        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            Uri uri = request.getUrl();
            NodeRuntime node = NodeRuntime.current();
            boolean local = "127.0.0.1".equals(uri.getHost());
            if (local && node != null && uri.getPort() == node.port()) return false;
            // I link esterni (fonti, pagine web) si aprono nel browser, mai dentro l'app; solo http e https,
            // così un link non può aprire file o altre app.
            String scheme = uri.getScheme();
            if (local || (!"http".equals(scheme) && !"https".equals(scheme))) return true;
            try {
                startActivity(new Intent(Intent.ACTION_VIEW, uri));
            } catch (Exception ignored) {
                // Nessun browser installato, per esempio su alcune TV.
            }
            return true;
        }
    }

    private final class Chrome extends WebChromeClient {
        @Override
        public void onShowCustomView(View view, CustomViewCallback callback) {
            if (fullscreen != null) {
                callback.onCustomViewHidden();
                return;
            }
            fullscreen = view;
            fullscreenCallback = callback;
            root.addView(view, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
            web.setVisibility(View.GONE);
            getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            hideSystemBars();
            root.requestApplyInsets();
        }

        @Override
        public void onHideCustomView() {
            if (fullscreen == null) return;
            root.removeView(fullscreen);
            fullscreen = null;
            fullscreenCallback = null;
            web.setVisibility(View.VISIBLE);
            getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            showSystemBars();
            root.requestApplyInsets();
        }
    }

    /** Funzioni native per la pagina: dischi, stato dei download e aggiornamenti. */
    private final class Bridge {
        @JavascriptInterface
        public String storageVolumes() {
            return Storage.volumes(MainActivity.this);
        }

        @JavascriptInterface
        public void setDownloading(boolean active) {
            if (!active) return;
            runOnUiThread(() -> {
                if (Build.VERSION.SDK_INT >= 33 && !askedNotifications
                    && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                    askedNotifications = true;
                    requestPermissions(new String[] {Manifest.permission.POST_NOTIFICATIONS}, 1);
                }
                try {
                    DownloadService.start(MainActivity.this);
                } catch (RuntimeException e) {
                    // Android 12+ vieta di avviarlo con l'app in secondo piano: riparte quando torna davanti.
                    pendingService = true;
                }
            });
        }

        @JavascriptInterface
        public String updateStatus() {
            return localPage ? Updater.get(MainActivity.this).status().toString() : "{}";
        }

        @JavascriptInterface
        public String updateCheck() {
            return localPage ? Updater.get(MainActivity.this).check().toString() : "{}";
        }

        @JavascriptInterface
        public String updateDownload() {
            return localPage ? Updater.get(MainActivity.this).download().toString() : "{}";
        }

        @JavascriptInterface
        public String updateInstall() {
            return localPage ? Updater.get(MainActivity.this).install(MainActivity.this).toString() : "{}";
        }

        @JavascriptInterface
        public void setPlaying(boolean playing) {
            runOnUiThread(() -> {
                if (playing) getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                else if (fullscreen == null) getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            });
        }
    }
}
