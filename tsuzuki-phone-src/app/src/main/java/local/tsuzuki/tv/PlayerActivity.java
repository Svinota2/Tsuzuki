package local.tsuzuki.tv;

// ============================================================
//  ПОЛНОЭКРАННЫЙ ПЛЕЕР (ДОБАВЛЕНО В 1.6.5, ИСПРАВЛЕНО В 1.8.3).
//  Раньше сюда грузилась прямая ссылка Kodik — их плеер отдавал
//  «страницы не существует». Теперь грузим локальную обёртку
//  player-embed.html, которая вставляет iframe (как в ПК-версии).
//  Плюс блокируем рекламу/попандеры и поддерживаем кнопку «✕».
// ============================================================

import android.app.Activity;
import android.os.Build;
import android.os.Bundle;
import android.os.Message;
import android.view.KeyEvent;
import android.view.Gravity;
import android.widget.FrameLayout;
import android.widget.Button;
import android.view.View;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import androidx.webkit.WebViewAssetLoader;

import java.io.ByteArrayInputStream;

public class PlayerActivity extends Activity {

    static final String EXTRA_URL = "playerUrl";
    static final String EXTRA_TITLE = "playerTitle";
    private static final String HOST = "appassets.androidplatform.net";

    private WebView web;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);

        String url = getIntent().getStringExtra(EXTRA_URL);
        String title = getIntent().getStringExtra(EXTRA_TITLE);
        if (url == null || !url.startsWith("https://")) {
            finish();
            return;
        }

        web = new WebView(this);
        web.setBackgroundColor(0xFF000000);
        FrameLayout surface = new FrameLayout(this);
        surface.addView(web, new FrameLayout.LayoutParams(-1, -1));
        Button close = new Button(this);
        close.setText("×");
        close.setTextSize(22);
        close.setContentDescription("Закрыть плеер");
        close.setTextColor(0xFFFFFFFF);
        android.graphics.drawable.GradientDrawable pill = new android.graphics.drawable.GradientDrawable();
        pill.setColor(0xDD1B1722);
        pill.setCornerRadius(dp(24));
        close.setBackground(pill);
        close.setPadding(0, 0, 0, 0);
        FrameLayout.LayoutParams placement = new FrameLayout.LayoutParams(dp(48), dp(48), Gravity.TOP | Gravity.START);
        placement.topMargin = dp(8);
        placement.setMarginStart(dp(10));
        surface.addView(close, placement);
        close.setOnClickListener(v -> finish());
        setContentView(surface);
        PhoneSystemUi.attach(this, surface, true);

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setJavaScriptCanOpenWindowsAutomatically(false);
        s.setSupportMultipleWindows(false);
        s.setUseWideViewPort(true);
        s.setLoadWithOverviewMode(true);
        s.setSupportZoom(false);
        s.setAllowFileAccess(false);
        s.setUserAgentString("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36");
        if (Build.VERSION.SDK_INT >= 21) {
            s.setMixedContentMode(WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE);
        }
        CookieManager cm = CookieManager.getInstance();
        cm.setAcceptCookie(true);
        if (Build.VERSION.SDK_INT >= 21) cm.setAcceptThirdPartyCookies(web, true);
        AdBlocker.load(this);

        final WebViewAssetLoader loader = new WebViewAssetLoader.Builder()
                .setDomain(HOST)
                .addPathHandler("/assets/", new WebViewAssetLoader.AssetsPathHandler(this))
                .build();

        web.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                if (AdBlocker.isBlocked(request.getUrl().toString())) {
                    return new WebResourceResponse("text/plain", "utf-8", new ByteArrayInputStream(new byte[0]));
                }
                WebResourceResponse local = loader.shouldInterceptRequest(request.getUrl());
                if (local != null) return local;
                // чужие страницы внутри плеера не открываем — остаёмся в iframe
                return null;
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return !HOST.equals(request.getUrl().getHost());
            }
        });

        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onCreateWindow(WebView view, boolean isDialog, boolean isUserGesture, Message resultMsg) {
                return false;
            }
        });

        String wrapper = "https://" + HOST + "/assets/www/player-embed.html?url="
                + android.net.Uri.encode(url) + "&title=" + android.net.Uri.encode(title == null ? "" : title) + "&nativeClose=1";
        web.loadUrl(wrapper);
    }

    private int dp(int value) { return Math.round(value * getResources().getDisplayMetrics().density); }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) PhoneSystemUi.reveal(this, true);
    }

    @Override
    public boolean onKeyDown(int keyCode, KeyEvent event) {
        if (keyCode == KeyEvent.KEYCODE_BACK) {
            finish();
            return true;
        }
        return super.onKeyDown(keyCode, event);
    }

    @Override
    protected void onDestroy() {
        if (web != null) web.destroy();
        super.onDestroy();
    }
}
