package net.smalltalkapps.chatbotjames;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.net.ConnectivityManager;
import android.net.NetworkInfo;
import android.net.Uri;
import android.os.Bundle;
import android.view.View;
import android.webkit.ConsoleMessage;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.ProgressBar;
import android.widget.LinearLayout;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.pm.PackageManager;
import android.os.Build;
import android.webkit.JavascriptInterface;
import androidx.core.app.ActivityCompat;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.activity.EdgeToEdge;
import androidx.activity.OnBackPressedCallback;
import androidx.activity.SystemBarStyle;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.appcompat.app.AppCompatActivity;

public class MainActivity extends AppCompatActivity {

    public static final String TARGET_URL = "https://chatbotjames.xyz";
    public static final String HOST_DOMAIN = "chatbotjames.xyz";
    private static final String LEGACY_HOST_DOMAIN = "chatbotjames.onrender.com";

    private static boolean isAllowedHost(String host) {
        return HOST_DOMAIN.equalsIgnoreCase(host) || LEGACY_HOST_DOMAIN.equalsIgnoreCase(host);
    }

    private WebView mWebView;
    private ProgressBar mProgressBar;
    private LinearLayout mOfflineLayout;
    private ValueCallback<Uri[]> mFilePathCallback;
    private ActivityResultLauncher<Intent> mFileChooserLauncher;

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        EdgeToEdge.enable(this, SystemBarStyle.dark(Color.TRANSPARENT), SystemBarStyle.dark(Color.TRANSPARENT));
        super.onCreate(savedInstanceState);
        new RateHelper(this).notifyAppLaunch();
        setContentView(R.layout.activity_main);

        if (Build.VERSION.SDK_INT >= 33
                && ActivityCompat.checkSelfPermission(this, android.Manifest.permission.POST_NOTIFICATIONS)
                != PackageManager.PERMISSION_GRANTED) {
            ActivityCompat.requestPermissions(this,
                    new String[]{ android.Manifest.permission.POST_NOTIFICATIONS }, 1001);
        }

        mFileChooserLauncher = registerForActivityResult(
                new ActivityResultContracts.StartActivityForResult(),
                result -> {
                    if (mFilePathCallback != null) {
                        Uri[] results = null;
                        if (result.getResultCode() == Activity.RESULT_OK && result.getData() != null) {
                            Intent data = result.getData();
                            if (data.getClipData() != null) {
                                int cnt = data.getClipData().getItemCount();
                                results = new Uri[cnt];
                                for (int i = 0; i < cnt; i++) {
                                    results[i] = data.getClipData().getItemAt(i).getUri();
                                }
                            } else if (data.getData() != null) {
                                results = new Uri[]{ data.getData() };
                            }
                        }
                        mFilePathCallback.onReceiveValue(results);
                        mFilePathCallback = null;
                    }
                }
        );

        mWebView = findViewById(R.id.webview);
        mProgressBar = findViewById(R.id.progressBar);
        mOfflineLayout = findViewById(R.id.offlineLayout);
        Button retryButton = findViewById(R.id.retryButton);

        // Window insets handling: ensure full screen edge-to-edge with visible title bar
        // and snug bottom edge without system status bar clock blocking web UI elements.
        View coordinator = findViewById(R.id.coordinatorLayout);
        if (coordinator != null) {
            ViewCompat.setOnApplyWindowInsetsListener(coordinator, (v, windowInsets) -> {
                Insets insets = windowInsets.getInsets(
                    WindowInsetsCompat.Type.systemBars()
                        | WindowInsetsCompat.Type.displayCutout()
                        | WindowInsetsCompat.Type.ime()
                );
                v.setPadding(insets.left, insets.top, insets.right, insets.bottom);
                return WindowInsetsCompat.CONSUMED;
            });
        }

        // Bridge for Web JavaScript to native Android notifications and tools
        mWebView.addJavascriptInterface(new AndroidBridge(this), "AndroidBridge");

        // Retry Button
        retryButton.setOnClickListener(v -> {
            mWebView.getSettings().setCacheMode(
                    isNetworkAvailable() ? WebSettings.LOAD_DEFAULT : WebSettings.LOAD_CACHE_ELSE_NETWORK
            );
            mOfflineLayout.setVisibility(View.GONE);
            mWebView.setVisibility(View.VISIBLE);
            mWebView.loadUrl(resolveDeepLinkUrl(getIntent()));
        });

        // Setup WebSettings
        boolean isDebuggable = (getApplicationInfo().flags & android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) != 0;
        WebView.setWebContentsDebuggingEnabled(isDebuggable);
        WebSettings webSettings = mWebView.getSettings();
        webSettings.setJavaScriptEnabled(true);
        webSettings.setDomStorageEnabled(true);
        webSettings.setDatabaseEnabled(true);
        webSettings.setAllowFileAccess(false);
        webSettings.setAllowContentAccess(false);
        webSettings.setMediaPlaybackRequiresUserGesture(false);
        webSettings.setLoadWithOverviewMode(true);
        webSettings.setUseWideViewPort(true);
        webSettings.setBuiltInZoomControls(true);
        webSettings.setDisplayZoomControls(false);
        webSettings.setCacheMode(isNetworkAvailable() ? WebSettings.LOAD_DEFAULT : WebSettings.LOAD_CACHE_ELSE_NETWORK);
        webSettings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);

        // Prevent pull-to-refresh & overscroll bounce completely
        mWebView.setOverScrollMode(View.OVER_SCROLL_NEVER);
        mWebView.setVerticalScrollBarEnabled(true);

        // WebChromeClient for Progress and Console logging
        mWebView.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onProgressChanged(WebView view, int newProgress) {
                if (newProgress < 100) {
                    mProgressBar.setVisibility(View.VISIBLE);
                    mProgressBar.setProgress(newProgress);
                } else {
                    mProgressBar.setVisibility(View.GONE);
                }
            }

            @Override
            public boolean onConsoleMessage(ConsoleMessage consoleMessage) {
                android.util.Log.d("ChatBotJamesWeb", consoleMessage.message() + " -- From line "
                        + consoleMessage.lineNumber() + " of "
                        + consoleMessage.sourceId());
                return true;
            }

            @Override
            public boolean onShowFileChooser(WebView webView, ValueCallback<Uri[]> filePathCallback, FileChooserParams fileChooserParams) {
                if (mFilePathCallback != null) {
                    mFilePathCallback.onReceiveValue(null);
                    mFilePathCallback = null;
                }
                mFilePathCallback = filePathCallback;
                Intent intent;
                try {
                    intent = fileChooserParams.createIntent();
                } catch (Exception e) {
                    intent = new Intent(Intent.ACTION_GET_CONTENT);
                    intent.addCategory(Intent.CATEGORY_OPENABLE);
                    intent.setType("*/*");
                }
                if (fileChooserParams != null && fileChooserParams.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE) {
                    intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                }
                try {
                    mFileChooserLauncher.launch(intent);
                    return true;
                } catch (ActivityNotFoundException e) {
                    if (mFilePathCallback != null) {
                        mFilePathCallback.onReceiveValue(null);
                        mFilePathCallback = null;
                    }
                    return false;
                }
            }
        });

        // WebViewClient
        mWebView.setWebViewClient(new WebViewClient() {
            private boolean handleUrl(Uri uri) {
                if (uri == null) return false;
                String scheme = uri.getScheme();
                String host = uri.getHost();
                if ("https".equalsIgnoreCase(scheme) && isAllowedHost(host)) {
                    return false; // Stay in WebView
                }
                // Open safe external links (https, http, mailto, tel) in default handler
                if ("https".equalsIgnoreCase(scheme) || "http".equalsIgnoreCase(scheme)
                        || "mailto".equalsIgnoreCase(scheme) || "tel".equalsIgnoreCase(scheme)) {
                    try {
                        Intent intent = new Intent(Intent.ACTION_VIEW, uri);
                        startActivity(intent);
                    } catch (Exception ignored) {}
                }
                return true;
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return handleUrl(request.getUrl());
            }

            @SuppressWarnings("deprecation")
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, String url) {
                return handleUrl(url != null ? Uri.parse(url) : null);
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && request.isForMainFrame()) {
                    showOfflineScreen();
                }
            }

            @SuppressWarnings("deprecation")
            @Override
            public void onReceivedError(WebView view, int errorCode, String description, String failingUrl) {
                if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) {
                    showOfflineScreen();
                }
            }
        });

        // Modern OnBackPressed handling
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                if (mWebView.canGoBack()) {
                    mWebView.goBack();
                } else {
                    finish();
                }
            }
        });

        // Always load TARGET_URL so the PWA Service Worker can serve cached offline assets.
        // onReceivedError handles falling back to showOfflineScreen() if neither network nor SW cache has it.
        mWebView.loadUrl(resolveDeepLinkUrl(getIntent()));
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        if (mWebView != null) {
            mWebView.getSettings().setCacheMode(
                    isNetworkAvailable() ? WebSettings.LOAD_DEFAULT : WebSettings.LOAD_CACHE_ELSE_NETWORK
            );
            mOfflineLayout.setVisibility(View.GONE);
            mWebView.setVisibility(View.VISIBLE);
            mWebView.loadUrl(resolveDeepLinkUrl(intent));
        }
    }

    private String resolveDeepLinkUrl(Intent intent) {
        if (intent == null || !Intent.ACTION_VIEW.equals(intent.getAction()) || intent.getData() == null) {
            return TARGET_URL;
        }
        Uri data = intent.getData();
        String scheme = data.getScheme();
        String host = data.getHost();
        if ("https".equalsIgnoreCase(scheme) && (isAllowedHost(host)
                || ("smalltalkapps.art".equalsIgnoreCase(host) && data.getPath() != null && data.getPath().startsWith("/apps/chatbotjames")))) {
            String path = data.getEncodedPath();
            String query = data.getEncodedQuery();
            if (isAllowedHost(host)) {
                return data.toString();
            }
            String subPath = path.substring("/apps/chatbotjames".length());
            StringBuilder url = new StringBuilder(TARGET_URL);
            if (!subPath.isEmpty() && !"/".equals(subPath)) {
                url.append(subPath.startsWith("/") ? subPath : "/" + subPath);
            }
            if (query != null && !query.isEmpty()) {
                url.append("?").append(query);
            }
            return url.toString();
        }
        if ("chatbotjames".equalsIgnoreCase(scheme) || ("smalltalk".equalsIgnoreCase(scheme) && "chatbotjames".equalsIgnoreCase(host))) {
            String path = data.getEncodedPath();
            String query = data.getEncodedQuery();
            StringBuilder url = new StringBuilder(TARGET_URL);
            if (path != null && !path.isEmpty() && !"/".equals(path)) {
                url.append(path.startsWith("/") ? path : "/" + path);
            }
            if (query != null && !query.isEmpty()) {
                url.append("?").append(query);
            }
            return url.toString();
        }
        return TARGET_URL;
    }

    private boolean isNetworkAvailable() {
        ConnectivityManager cm = (ConnectivityManager) getSystemService(CONNECTIVITY_SERVICE);
        if (cm != null) {
            NetworkInfo activeNetwork = cm.getActiveNetworkInfo();
            return activeNetwork != null && activeNetwork.isConnected();
        }
        return false;
    }

    private void showOfflineScreen() {
        mWebView.setVisibility(View.GONE);
        mOfflineLayout.setVisibility(View.VISIBLE);
    }

    @Override
    protected void onPause() {
        if (mWebView != null) mWebView.onPause();
        super.onPause();
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (mWebView != null) mWebView.onResume();
    }

    @Override
    protected void onDestroy() {
        if (mFilePathCallback != null) {
            mFilePathCallback.onReceiveValue(null);
            mFilePathCallback = null;
        }
        if (mWebView != null) {
            mWebView.removeJavascriptInterface("AndroidBridge");
            mWebView.destroy();
            mWebView = null;
        }
        super.onDestroy();
    }

    /**
     * Native bridge for ChatBot James Web to fire native Android notifications for timers, alerts and AI events.
     */
    public static class AndroidBridge {
        private final Context context;
        private static final String CHANNEL_ID = "james_notifications";

        public AndroidBridge(Context context) {
            this.context = context;
            createNotificationChannel();
        }

        private void createNotificationChannel() {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                NotificationChannel channel = new NotificationChannel(
                    CHANNEL_ID,
                    "JAMES AI Notifications",
                    NotificationManager.IMPORTANCE_HIGH
                );
                channel.setDescription("Notifications from JAMES AI tools and timers");
                NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
                if (nm != null) nm.createNotificationChannel(channel);
            }
        }

        private long lastNotificationAtMs = 0L;

        private String sanitizeNotificationField(String raw, String fallback, int maxLen) {
            if (raw == null) return fallback;
            String cleaned = raw.replaceAll("[\\p{Cntrl}&&[^\n\t]]", "").trim();
            if (cleaned.isEmpty()) return fallback;
            return cleaned.length() > maxLen ? cleaned.substring(0, maxLen) : cleaned;
        }

        @JavascriptInterface
        public void postNotification(String title, String body) {
            if (context == null) return;
            long now = System.currentTimeMillis();
            synchronized (this) {
                if (now - lastNotificationAtMs < 500L) return;
                lastNotificationAtMs = now;
            }
            try {
                String safeTitle = sanitizeNotificationField(title, "JAMES AI", 100);
                String safeBody = sanitizeNotificationField(body, "", 300);
                Intent intent = new Intent(context, MainActivity.class);
                intent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
                PendingIntent pendingIntent = PendingIntent.getActivity(
                    context, 0, intent,
                    PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M ? PendingIntent.FLAG_IMMUTABLE : 0)
                );

                NotificationCompat.Builder builder = new NotificationCompat.Builder(context, CHANNEL_ID)
                    .setSmallIcon(R.mipmap.ic_launcher)
                    .setContentTitle(safeTitle)
                    .setContentText(safeBody)
                    .setPriority(NotificationCompat.PRIORITY_HIGH)
                    .setAutoCancel(true)
                    .setContentIntent(pendingIntent);

                NotificationManagerCompat nmc = NotificationManagerCompat.from(context);
                if (ActivityCompat.checkSelfPermission(context, android.Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED || Build.VERSION.SDK_INT < 33) {
                    nmc.notify((int) System.currentTimeMillis(), builder.build());
                }
            } catch (Exception e) {
                android.util.Log.e("AndroidBridge", "Error posting notification: " + e.getMessage());
            }
        }

        @JavascriptInterface
        public void hideKeyboard() {
            if (!(context instanceof Activity)) return;
            Activity activity = (Activity) context;
            activity.runOnUiThread(() -> {
                try {
                    View focused = activity.getCurrentFocus();
                    if (focused == null && activity.getWindow() != null) {
                        focused = activity.getWindow().getDecorView();
                    }
                    if (focused != null) {
                        android.view.inputmethod.InputMethodManager imm =
                            (android.view.inputmethod.InputMethodManager) activity.getSystemService(Context.INPUT_METHOD_SERVICE);
                        if (imm != null) {
                            imm.hideSoftInputFromWindow(focused.getWindowToken(), 0);
                        }
                    }
                } catch (Exception e) {
                    android.util.Log.e("AndroidBridge", "Error hiding keyboard: " + e.getMessage());
                }
            });
        }

        private static final String USER_BOOK_FILE = "users_book.json";
        private static final int USER_BOOK_MAX_BYTES = 262144; // 256 KB safety cap

        @JavascriptInterface
        public synchronized boolean saveUserBook(String json) {
            if (context == null || json == null) return false;
            byte[] data = json.getBytes(java.nio.charset.StandardCharsets.UTF_8);
            if (data.length > USER_BOOK_MAX_BYTES) return false;
            try {
                java.io.File out = new java.io.File(context.getFilesDir(), USER_BOOK_FILE);
                try (java.io.FileOutputStream fos = new java.io.FileOutputStream(out, false)) {
                    fos.write(data);
                    fos.flush();
                }
                return true;
            } catch (Exception e) {
                android.util.Log.e("AndroidBridge", "Error saving User's Book: " + e.getMessage());
                return false;
            }
        }

        @JavascriptInterface
        public synchronized String loadUserBook() {
            if (context == null) return "";
            java.io.File in = new java.io.File(context.getFilesDir(), USER_BOOK_FILE);
            if (!in.exists() || !in.isFile() || in.length() > USER_BOOK_MAX_BYTES) return "";
            try (java.io.FileInputStream fis = new java.io.FileInputStream(in)) {
                java.io.ByteArrayOutputStream bos = new java.io.ByteArrayOutputStream();
                byte[] buf = new byte[4096];
                int n;
                while ((n = fis.read(buf)) != -1) {
                    bos.write(buf, 0, n);
                }
                return bos.toString(java.nio.charset.StandardCharsets.UTF_8.name());
            } catch (Exception e) {
                android.util.Log.e("AndroidBridge", "Error loading User's Book: " + e.getMessage());
                return "";
            }
        }

        @JavascriptInterface
        public boolean shareUserBook(String text) {
            if (context == null || text == null || text.trim().isEmpty()) return false;
            try {
                String safeText = text.length() > USER_BOOK_MAX_BYTES ? text.substring(0, USER_BOOK_MAX_BYTES) : text;
                Intent sendIntent = new Intent(Intent.ACTION_SEND);
                sendIntent.setType("text/plain");
                sendIntent.putExtra(Intent.EXTRA_SUBJECT, "JAMES User's Book");
                sendIntent.putExtra(Intent.EXTRA_TEXT, safeText);
                Intent chooser = Intent.createChooser(sendIntent, "Export User's Book");
                if (!(context instanceof Activity)) {
                    chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                }
                context.startActivity(chooser);
                return true;
            } catch (Exception e) {
                android.util.Log.e("AndroidBridge", "Error sharing User's Book: " + e.getMessage());
                return false;
            }
        }
    }
}
