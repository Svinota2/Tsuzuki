package local.tsuzuki.tv;

// ============================================================
//  Главный экран: полноэкранный WebView, в котором работает тот же
//  интерфейс, что и на ПК (папка assets/www).
//  Файлы отдаются по адресу https://appassets.androidplatform.net/assets/www/,
//  чтобы работали ES-модули (с file:// Android их не пускает).
// ============================================================

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Message;
import android.view.KeyEvent;
import android.view.View;
import android.view.inputmethod.InputMethodManager;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.webkit.WebViewAssetLoader;

import java.io.File;
import java.io.FileInputStream;

public class MainActivity extends Activity {

    static final String HOST = "appassets.androidplatform.net";
    static final String START_URL = "https://" + HOST + "/assets/www/index.html";
    // ДОБАВЛЕНО В 1.5: id тайтла, который открыть (клик по уведомлению о новой серии)
    static final String EXTRA_OPEN_ANIME = "openAnime";

    private WebView web;
    private View theatreView;
    private WebChromeClient.CustomViewCallback theatreCallback;
    private void leaveTheatre() {
        View custom = theatreView;
        if (custom == null) return;
        theatreView = null;
        if (custom.getParent() instanceof android.view.ViewGroup) ((android.view.ViewGroup) custom.getParent()).removeView(custom);
        web.setVisibility(View.VISIBLE);
        WebChromeClient.CustomViewCallback callback=theatreCallback;
        theatreCallback=null;
        if(callback!=null) callback.onCustomViewHidden();
        PhoneSystemUi.reveal(this, false);
        web.requestFocus();
    }
    private NativeBridge bridge;
    private InlinePictureInPicture inlinePip;
    private View surface;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        web = new WebView(this);
        web.setBackgroundColor(0xFF0F1115);
        android.widget.FrameLayout surface = new android.widget.FrameLayout(this);
        this.surface = surface;
        surface.setBackgroundColor(0xFF000000);
        surface.addView(web, new android.widget.FrameLayout.LayoutParams(-1, -1));
        setContentView(surface);
        PhoneSystemUi.attach(this, surface, false);
        // Default priority lets the IME consume Back before the activity.
        if (Build.VERSION.SDK_INT >= 33) {
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                    android.window.OnBackInvokedDispatcher.PRIORITY_DEFAULT, this::handleBack);
        }

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        // Страница верстается под ширину 1280 (см. <meta viewport> в index.html)
        // и масштабируется под экран ТВ
        s.setUseWideViewPort(true);
        s.setLoadWithOverviewMode(true);
        s.setSupportZoom(false);
        s.setAllowFileAccess(false);
        // ИЗМЕНЕНО В 1.6.5: встроенный плеер Kodik должен видеть обычный браузер.
        // UA десктопный (без «wv»), разрешены сторонние cookie и смешанный контент —
        // иначе Kodik показывает «Сервер с видео не отвечает».
        s.setUserAgentString("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36");
        if (Build.VERSION.SDK_INT >= 21) s.setMixedContentMode(WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE);
        android.webkit.CookieManager cookieManager = android.webkit.CookieManager.getInstance();
        cookieManager.setAcceptCookie(true);
        if (Build.VERSION.SDK_INT >= 21) cookieManager.setAcceptThirdPartyCookies(web, true);
        // ДОБАВЛЕНО В 1.8.3: всплывающие окна с рекламой не открываем, плюс режем
        // рекламные/трекерные хосты в том числе внутри iframe плеера.
        s.setSupportMultipleWindows(false);
        s.setJavaScriptCanOpenWindowsAutomatically(false);
        AdBlocker.load(this);

        final WebViewAssetLoader loader = new WebViewAssetLoader.Builder()
                .setDomain(HOST)
                .addPathHandler("/assets/", new WebViewAssetLoader.AssetsPathHandler(this))
                // ДОБАВЛЕНО В 1.8.2: страницы манги из кэша приложения
                .addPathHandler("/manga/", new WebViewAssetLoader.PathHandler() {
                    @Override
                    public WebResourceResponse handle(String path) {
                        try {
                            File dir = new File(getCacheDir(), "manga");
                            File file = new File(dir, String.valueOf(path).replaceAll("[^A-Za-z0-9._-]", "_"));
                            if (!file.getCanonicalPath().startsWith(dir.getCanonicalPath() + File.separator)) return null;
                            if (!file.isFile()) return null;
                            String mime = file.getName().toLowerCase().endsWith(".png") ? "image/png" : "image/jpeg";
                            return new WebResourceResponse(mime, null, new FileInputStream(file));
                        } catch (Exception e) {
                            return null;
                        }
                    }
                })
                .build();

        web.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                // ДОБАВЛЕНО В 1.8.3: блокируем рекламу/трекеры (включая запросы из iframe плеера)
                if (AdBlocker.isBlocked(request.getUrl().toString())) {
                    return new WebResourceResponse("text/plain", "utf-8",
                            new java.io.ByteArrayInputStream(new byte[0]));
                }
                return loader.shouldInterceptRequest(request.getUrl());
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri url = request.getUrl();
                if (HOST.equals(url.getHost())) return false; // свои страницы
                bridge.openExternal(url.toString());           // чужие — в браузер/приложение
                return true;
            }

            @Override
            public void doUpdateVisitedHistory(WebView view, String url, boolean reload) {
                super.doUpdateVisitedHistory(view, url, reload);
                if (inlinePip != null) inlinePip.navigationChanged();
            }

            // ДОБАВЛЕНО В 1.8.10: после загрузки страницы снимаем фокус,
            // чтобы Android не открывал клавиатуру сам.
            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                PictureChoiceSync.returnToWeb(MainActivity.this,view,START_URL);
                view.clearFocus();
                view.postDelayed(new Runnable() {
                    @Override
                    public void run() {
                        view.clearFocus();
                    }
                }, 350);
            }
        });
        // Нужен, чтобы работали confirm()/alert() (например, «Убрать тайтл из списка?»)
        web.setWebChromeClient(new WebChromeClient() {
            @Override public void onShowCustomView(View view, CustomViewCallback callback) {
                if (theatreView != null || view == null || isFinishing()) { callback.onCustomViewHidden(); return; }
                theatreView=view; theatreCallback=callback;
                android.view.ViewGroup decor=(android.view.ViewGroup) getWindow().getDecorView();
                decor.addView(view,new android.view.ViewGroup.LayoutParams(-1,-1));
                web.setVisibility(View.INVISIBLE);
                view.setBackgroundColor(android.graphics.Color.BLACK);
                view.requestFocus();
                PhoneSystemUi.reveal(MainActivity.this,true);
            }
            @Override public void onHideCustomView() { leaveTheatre(); }
            // ДОБАВЛЕНО В 1.8.3: popunder-реклама не должна открывать новые окна
            @Override
            public boolean onCreateWindow(WebView view, boolean isDialog, boolean isUserGesture, Message resultMsg) {
                return false;
            }
        });

        bridge = new NativeBridge(this, web);
        web.addJavascriptInterface(bridge, "AndroidBridge");
        AccountHttp.install(web);
        inlinePip = new InlinePictureInPicture(this, web);

        // An update can invalidate WebView's saved navigation. Never leave the reopened window blank.
        if (savedInstanceState == null || web.restoreState(savedInstanceState) == null) {
            web.loadUrl(openAnimeUrl(getIntent()));
        }
    }

    // ДОБАВЛЕНО В 1.5: открыть страницу тайтла из уведомления
    private String openAnimeUrl(Intent intent) {
        int id = intent != null ? intent.getIntExtra(EXTRA_OPEN_ANIME, 0) : 0;
        return id > 0 ? START_URL + "#/anime/" + id : START_URL;
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        int id = intent.getIntExtra(EXTRA_OPEN_ANIME, 0);
        if (id > 0 && inlinePip != null) inlinePip.disable();
        if (id > 0) web.evaluateJavascript("location.hash = '#/anime/" + id + "'", null);
    }

    // Кнопка «Назад» до Android 13. Activity учитывает отпускание и отмену нажатия.
    @SuppressWarnings("deprecation")
    @Override
    public void onBackPressed() {
        handleBack();
    }

    private void handleBack() {
        if(theatreView != null){leaveTheatre();return;}
        if (isFinishing() || isDestroyed()) return;
        // WebView can keep a text connection after the keyboard has disappeared.
        WindowInsetsCompat insets = ViewCompat.getRootWindowInsets(web);
        if (insets != null && insets.isVisible(WindowInsetsCompat.Type.ime())) {
            InputMethodManager imm = (InputMethodManager) getSystemService(INPUT_METHOD_SERVICE);
            if (imm != null && imm.hideSoftInputFromWindow(web.getWindowToken(), 0)) return;
        }
        web.evaluateJavascript("Boolean((window.closeTsStudio && window.closeTsStudio()) || (window.closeTsPlayerStage && window.closeTsPlayerStage()))", closed -> {
            if ("true".equals(closed) || isFinishing() || isDestroyed()) return;
            if (web.canGoBack()) web.goBack();
            else finish();
        });
    }

    @Override
    public boolean onKeyDown(int keyCode, KeyEvent event) {
        // Кнопка «Меню» на пульте = правый клик (например, «отметить все серии до этой»)
        if (keyCode == KeyEvent.KEYCODE_MENU) {
            web.evaluateJavascript("window.__tvMenu && window.__tvMenu()", null);
            return true;
        }
        return super.onKeyDown(keyCode, event);
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        bridge.onActivityResult(requestCode, resultCode, data);
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        web.saveState(outState);
    }

    void beforeExternalPlayer() { if (inlinePip != null) inlinePip.beforeExternalPlayer(); }

    @Override
    protected void onStart() {
        super.onStart();
        if (inlinePip != null) inlinePip.onStart();
    }

    @Override
    protected void onResume() {
        super.onResume();
        PictureChoiceSync.returnToWeb(this,web,START_URL);
        UpdateReturnReceiver.onOpened(this);
        if (inlinePip != null) inlinePip.onResume();
    }

    @Override
    protected void onUserLeaveHint() {
        super.onUserLeaveHint();
        if (inlinePip != null) inlinePip.onUserLeaveHint();
    }

    @Override
    public void onPictureInPictureModeChanged(boolean inPip, android.content.res.Configuration config) {
        super.onPictureInPictureModeChanged(inPip, config);
        if (inlinePip != null) inlinePip.onPipChanged(inPip);
        if (surface != null) ViewCompat.requestApplyInsets(surface);
        if (!inPip) PhoneSystemUi.reveal(this, theatreView != null);
    }

    @Override
    protected void onStop() {
        if (inlinePip != null) inlinePip.onStop();
        super.onStop();
    }

    @Override
    protected void onDestroy() {
        leaveTheatre();
        if (inlinePip != null) inlinePip.onDestroy();
        super.onDestroy();
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) PhoneSystemUi.reveal(this, theatreView != null);
    }

}
