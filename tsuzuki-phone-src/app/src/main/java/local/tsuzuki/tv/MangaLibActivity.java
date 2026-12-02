package local.tsuzuki.tv;

import android.app.Activity;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.LinearLayout;

public class MangaLibActivity extends Activity {
    private static final String CATALOG = "https://mangalib.me/ru/manga/list";
    private WebView reader;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        LinearLayout layout = new LinearLayout(this);
        layout.setOrientation(LinearLayout.VERTICAL);
        layout.setBackgroundColor(Color.BLACK);

        Button back = new Button(this);
        back.setText("Назад");
        back.setOnClickListener(view -> onBackPressed());
        layout.addView(back);

        reader = new WebView(this);
        WebSettings settings = reader.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        reader.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return request.isForMainFrame() && !isMangaLib(request.getUrl());
            }
        });
        layout.addView(reader, new LinearLayout.LayoutParams(-1, 0, 1));
        setContentView(layout);
        if (state == null || reader.restoreState(state) == null) reader.loadUrl(CATALOG);
    }

    private static boolean isMangaLib(Uri uri) {
        String host = uri.getHost();
        return "https".equals(uri.getScheme())
                && ("mangalib.me".equalsIgnoreCase(host) || "www.mangalib.me".equalsIgnoreCase(host));
    }

    @Override
    public void onBackPressed() {
        if (reader.canGoBack()) reader.goBack();
        else super.onBackPressed();
    }

    @Override
    protected void onSaveInstanceState(Bundle state) {
        super.onSaveInstanceState(state);
        reader.saveState(state);
    }

    @Override
    protected void onDestroy() {
        ((LinearLayout) reader.getParent()).removeView(reader);
        reader.destroy();
        super.onDestroy();
    }
}
