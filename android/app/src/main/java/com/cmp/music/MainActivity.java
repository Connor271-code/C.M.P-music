package com.cmp.music;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.ClipData;
import android.content.ComponentName;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;

import androidx.core.content.ContextCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import androidx.media3.common.C;
import androidx.media3.common.MediaItem;
import androidx.media3.common.MediaMetadata;
import androidx.media3.common.MimeTypes;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.Player;
import androidx.media3.session.MediaController;
import androidx.media3.session.SessionToken;

import com.google.common.util.concurrent.ListenableFuture;

import org.json.JSONObject;

import java.util.ArrayDeque;

/**
 * Оболочка приложения: WebView с сайтом C.M.P Music + нативный плеер Media3.
 * Страница сама определяет window.CMPNative и управляет воспроизведением через него,
 * поэтому звук не прерывается в фоне и доступен с экрана блокировки.
 */
public class MainActivity extends Activity {
    private static final String TAG = "CMPMusic";
    private static final int FILE_CHOOSER_REQUEST = 1001;
    private static final int NOTIFICATION_REQUEST = 1002;
    private static final String ALLOWED_HOST = "cmp-music.vercel.app";

    private WebView webView;
    private MediaController controller;
    private ListenableFuture<MediaController> controllerFuture;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());

    private final ArrayDeque<String> pendingJs = new ArrayDeque<>();
    private boolean pageLoaded = false;
    private Runnable pendingLoad = null;

    private volatile long positionMs = 0;
    private volatile long durationMs = 0;
    private volatile boolean playing = false;
    private volatile int playbackState = Player.STATE_IDLE;
    private volatile String lastError = "";

    private ValueCallback<Uri[]> filePathCallback;

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
        getWindow().setStatusBarColor(Color.TRANSPARENT);
        getWindow().setNavigationBarColor(Color.TRANSPARENT);

        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.parseColor("#060605"));
        root.setLayoutParams(new ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        webView = new WebView(this);
        webView.setBackgroundColor(Color.parseColor("#060605"));
        root.addView(webView, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        setContentView(root);

        WindowInsetsControllerCompat insetsController =
                new WindowInsetsControllerCompat(getWindow(), root);
        insetsController.setAppearanceLightStatusBars(false);
        insetsController.setAppearanceLightNavigationBars(false);

        root.setOnApplyWindowInsetsListener((v, insets) -> {
            int left;
            int top;
            int right;
            int bottom;
            if (Build.VERSION.SDK_INT >= 30) {
                Insets bars = insets.getInsets(
                        WindowInsets.Type.systemBars()
                                | WindowInsets.Type.displayCutout()
                                | WindowInsets.Type.ime());
                left = bars.left;
                top = bars.top;
                right = bars.right;
                bottom = bars.bottom;
            } else {
                left = insets.getSystemWindowInsetLeft();
                top = insets.getSystemWindowInsetTop();
                right = insets.getSystemWindowInsetRight();
                bottom = insets.getSystemWindowInsetBottom();
            }
            v.setPadding(left, top, right, bottom);
            if (Build.VERSION.SDK_INT >= 30) {
                return WindowInsets.CONSUMED;
            }
            return insets.consumeSystemWindowInsets();
        });

        if (Build.VERSION.SDK_INT >= 33) {
            if (ContextCompat.checkSelfPermission(this, "android.permission.POST_NOTIFICATIONS")
                    != PackageManager.PERMISSION_GRANTED) {
                requestPermissions(new String[]{"android.permission.POST_NOTIFICATIONS"}, NOTIFICATION_REQUEST);
            }
        }

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setLoadWithOverviewMode(true);
        settings.setUseWideViewPort(true);
        settings.setCacheMode(WebSettings.LOAD_DEFAULT);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setUserAgentString(settings.getUserAgentString() + " CMPMusicApp/2.0");

        webView.addJavascriptInterface(new NativeBridge(), "CMPNative");

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return handleExternalUrl(request.getUrl());
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                pageLoaded = true;
                flushPendingJs();
            }
        });

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback,
                                             FileChooserParams params) {
                if (filePathCallback != null) {
                    filePathCallback.onReceiveValue(null);
                }
                filePathCallback = callback;
                try {
                    Intent intent = new Intent(Intent.ACTION_GET_CONTENT);
                    intent.addCategory(Intent.CATEGORY_OPENABLE);
                    intent.setType("*/*");
                    if (params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE) {
                        intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                    }
                    startActivityForResult(Intent.createChooser(intent, "Выберите файл"), FILE_CHOOSER_REQUEST);
                    return true;
                } catch (Exception e) {
                    filePathCallback = null;
                    return false;
                }
            }
        });

        webView.setDownloadListener((url, userAgent, contentDisposition, mimetype, contentLength) -> {
            try {
                Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                startActivity(intent);
            } catch (Exception ignored) {
                // нечего открыть — пропускаем
            }
        });

        webView.loadUrl(BuildConfig.APP_URL);

        SessionToken token = new SessionToken(this, new ComponentName(this, PlaybackService.class));
        controllerFuture = new MediaController.Builder(this, token).buildAsync();
        controllerFuture.addListener(() -> {
            try {
                controller = controllerFuture.get();
                controller.addListener(new Player.Listener() {
                    @Override
                    public void onPlaybackStateChanged(int state) {
                        playbackState = state;
                        refreshPosition();
                        if (state == Player.STATE_READY) {
                            sendEvent("ready", durationMs, null);
                        } else if (state == Player.STATE_ENDED) {
                            playing = false;
                            sendEvent("ended", positionMs, null);
                        }
                    }

                    @Override
                    public void onIsPlayingChanged(boolean isPlaying) {
                        playing = isPlaying;
                        refreshPosition();
                        sendEvent(isPlaying ? "playing" : "paused", positionMs, null);
                    }

                    @Override
                    public void onPlayerError(PlaybackException error) {
                        playing = false;
                        lastError = error.getErrorCodeName();
                        Log.w(TAG, "playback error: " + lastError, error);
                        sendEvent("error", positionMs, lastError);
                    }
                });
                mainHandler.post(pollPosition);
                if (pendingLoad != null) {
                    Runnable action = pendingLoad;
                    pendingLoad = null;
                    action.run();
                }
            } catch (Exception e) {
                Log.e(TAG, "MediaController connection failed", e);
            }
        }, ContextCompat.getMainExecutor(this));
    }

    private final Runnable pollPosition = new Runnable() {
        @Override
        public void run() {
            refreshPosition();
            mainHandler.postDelayed(this, 250);
        }
    };

    private void refreshPosition() {
        if (controller == null) return;
        long pos = controller.getCurrentPosition();
        if (pos >= 0) positionMs = pos;
        long dur = controller.getDuration();
        if (dur != C.TIME_UNSET && dur > 0) durationMs = dur;
    }

    private void sendEvent(String type, long value, String message) {
        try {
            JSONObject obj = new JSONObject();
            obj.put("type", type);
            obj.put("positionMs", positionMs);
            obj.put("durationMs", durationMs);
            if (message != null) obj.put("message", message);
            runJs("window.__CMP_NATIVE_EVENT__&&window.__CMP_NATIVE_EVENT__(" + obj + ");");
        } catch (Exception ignored) {
            // ignore
        }
    }

    private void runJs(String js) {
        mainHandler.post(() -> {
            if (webView == null) return;
            if (pageLoaded) {
                webView.evaluateJavascript(js, null);
            } else {
                if (pendingJs.size() > 40) pendingJs.removeFirst();
                pendingJs.addLast(js);
            }
        });
    }

    private void flushPendingJs() {
        mainHandler.post(() -> {
            if (webView == null || !pageLoaded) return;
            while (!pendingJs.isEmpty()) {
                String js = pendingJs.removeFirst();
                webView.evaluateJavascript(js, null);
            }
        });
    }

    private boolean handleExternalUrl(Uri uri) {
        String host = uri.getHost();
        if (host != null && host.equalsIgnoreCase(ALLOWED_HOST)) {
            return false;
        }
        String scheme = uri.getScheme();
        if (scheme != null && (scheme.equalsIgnoreCase("http") || scheme.equalsIgnoreCase("https"))) {
            try {
                Intent intent = new Intent(Intent.ACTION_VIEW, uri);
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                startActivity(intent);
            } catch (Exception ignored) {
                // ignore
            }
        }
        return true;
    }

    /**
     * Страница отдаёт относительные ссылки вроде "/api/sc/playlist?id=...".
     * В WebView их разрешал сам браузер, а ExoPlayer требует абсолютный URL.
     */
    private String resolveMediaUrl(String rawUrl) {
        if (rawUrl == null) return "";
        String trimmed = rawUrl.trim();
        if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) return trimmed;
        Uri base = Uri.parse(BuildConfig.APP_URL);
        String origin = base.getScheme() + "://" + base.getAuthority();
        if (trimmed.startsWith("/")) return origin + trimmed;
        if (trimmed.startsWith("//")) return base.getScheme() + ":" + trimmed;
        if (trimmed.startsWith("blob:") || trimmed.startsWith("data:")) return trimmed;
        return origin + "/" + trimmed;
    }

    private void performLoad(String url, String title, String artist, String album,
                             String cover, long trackDurationMs, boolean autoPlay) {
        if (controller == null) {
            pendingLoad = () -> performLoad(url, title, artist, album, cover, trackDurationMs, autoPlay);
            return;
        }
        final String mediaUrl = resolveMediaUrl(url);
        positionMs = 0;
        durationMs = Math.max(0, trackDurationMs);
        playbackState = Player.STATE_BUFFERING;
        playing = false;
        lastError = "";
        Log.d(TAG, "load: " + mediaUrl);

        MediaMetadata.Builder metadata = new MediaMetadata.Builder()
                .setTitle(title == null ? "" : title)
                .setArtist(artist == null ? "" : artist)
                .setAlbumTitle(album == null || album.isEmpty() ? "C.M.P Music" : album);
        if (cover != null && cover.startsWith("http")) {
            metadata.setArtworkUri(Uri.parse(cover));
        }

        MediaItem.Builder item = new MediaItem.Builder()
                .setUri(mediaUrl)
                .setMediaMetadata(metadata.build());
        if (mediaUrl.contains("/api/sc/playlist") || mediaUrl.contains(".m3u8")) {
            item.setMimeType(MimeTypes.APPLICATION_M3U8);
        }

        controller.setMediaItem(item.build());
        controller.prepare();
        controller.setPlayWhenReady(autoPlay);
    }

    public class NativeBridge {
        @JavascriptInterface
        public void load(String url, String title, String artist, String album,
                         String cover, long trackDurationMs, boolean autoPlay) {
            runOnUiThread(() -> performLoad(url, title, artist, album, cover, trackDurationMs, autoPlay));
        }

        @JavascriptInterface
        public void play() {
            runOnUiThread(() -> {
                if (controller != null) controller.play();
            });
        }

        @JavascriptInterface
        public void pause() {
            runOnUiThread(() -> {
                if (controller != null) controller.pause();
            });
        }

        @JavascriptInterface
        public void seek(double ms) {
            final long target = Math.max(0, (long) ms);
            runOnUiThread(() -> {
                if (controller != null) {
                    controller.seekTo(target);
                    positionMs = target;
                }
            });
        }

        @JavascriptInterface
        public void setVolume(double volume) {
            final float v = (float) Math.max(0.0, Math.min(1.0, volume));
            runOnUiThread(() -> {
                if (controller != null) controller.setVolume(v);
            });
        }

        @JavascriptInterface
        public void stop() {
            runOnUiThread(() -> {
                if (controller != null) {
                    controller.stop();
                    controller.clearMediaItems();
                }
                positionMs = 0;
                durationMs = 0;
                playing = false;
                playbackState = Player.STATE_IDLE;
            });
        }

        @JavascriptInterface
        public String getState() {
            try {
                JSONObject obj = new JSONObject();
                obj.put("state", playbackState);
                obj.put("positionMs", positionMs);
                obj.put("durationMs", durationMs);
                obj.put("playing", playing);
                return obj.toString();
            } catch (Exception e) {
                return "{}";
            }
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == FILE_CHOOSER_REQUEST) {
            if (filePathCallback == null) {
                super.onActivityResult(requestCode, resultCode, data);
                return;
            }
            Uri[] results = null;
            if (resultCode == RESULT_OK && data != null) {
                ClipData clip = data.getClipData();
                if (clip != null) {
                    results = new Uri[clip.getItemCount()];
                    for (int i = 0; i < clip.getItemCount(); i++) {
                        results[i] = clip.getItemAt(i).getUri();
                    }
                } else if (data.getData() != null) {
                    results = new Uri[]{data.getData()};
                }
            }
            filePathCallback.onReceiveValue(results);
            filePathCallback = null;
            return;
        }
        super.onActivityResult(requestCode, resultCode, data);
    }

    @Override
    public void onBackPressed() {
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
        } else {
            moveTaskToBack(true);
        }
    }

    @Override
    protected void onDestroy() {
        mainHandler.removeCallbacksAndMessages(null);
        if (controller != null) {
            controller.release();
            controller = null;
        } else if (controllerFuture != null) {
            MediaController.releaseFuture(controllerFuture);
        }
        if (webView != null) {
            webView.removeJavascriptInterface("CMPNative");
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }
}
