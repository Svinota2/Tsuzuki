package local.tsuzuki.tv;

import android.net.Uri;
import android.os.Build;
import android.webkit.WebView;
import androidx.webkit.JavaScriptReplyProxy;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;

import java.util.Collections;
import org.json.JSONObject;

/** PiP for the locally owned watch-page player only. Never starts another Activity
 * or accepts a provider iframe as a media authority. All calls run on the UI thread. */
final class InlinePictureInPicture {
    private final MainActivity host;
    private final WebView web;
    private final PhoneVideoWindow.Controls controls;
    private JavaScriptReplyProxy page;
    private String route = "";
    private int width, height;
    private boolean ready, playing, started, external;
    private boolean installed;

    InlinePictureInPicture(MainActivity host, WebView web) {
        this.host = host;
        this.web = web;
        controls = new PhoneVideoWindow.Controls(host, play -> {
            if (started && ready && current() && PhoneVideoWindow.active(host)) send(play ? "play" : "pause", false);
        });
        if (!PhoneVideoWindow.supported(host) ||
                !WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) return;
        WebViewCompat.addWebMessageListener(web, "TsuzukiInlinePip",
                Collections.singleton("https://" + MainActivity.HOST),
                (view, message, origin, main, reply) -> {
                    if (view != web || !main || !localOrigin(origin) || !localDocument()) return;
                    String raw = message.getData();
                    if (raw == null || raw.length() > 1024) return;
                    try {
                        JSONObject req = new JSONObject(raw);
                        page = reply;
                        String type = req.optString("type");
                        if ("clear".equals(type)) { disable(); return; }
                        if (!"state".equals(type) || !started || external) return;
                        String requestedRoute = req.optString("route");
                        int w = req.optInt("w"), h = req.optInt("h");
                        if (!requestedRoute.equals(fragment()) || !requestedRoute.startsWith("#/watch/") ||
                                w <= 0 || h <= 0 || w > 16384 || h > 16384) { disable(); return; }
                        ready = true; route = requestedRoute;
                        playing = req.optBoolean("playing");
                        width = w; height = h;
                        update();
                    } catch (Exception malformed) { disable(); }
                });
        installed = true;
    }

    private static boolean localOrigin(Uri uri) {
        return uri != null && "https".equals(uri.getScheme()) && MainActivity.HOST.equals(uri.getHost()) &&
                uri.getUserInfo() == null && (uri.getPort() == -1 || uri.getPort() == 443);
    }

    private boolean localDocument() {
        String url = web.getUrl();
        if (url == null) return false;
        Uri uri = Uri.parse(url);
        return localOrigin(uri) && "/assets/www/index.html".equals(uri.getPath()) && uri.getQuery() == null;
    }

    private String fragment() {
        if (!localDocument()) return "";
        String fragment = Uri.parse(web.getUrl()).getEncodedFragment();
        return fragment == null ? "" : "#" + fragment;
    }

    private boolean current() {
        return installed && ready && !external && route.startsWith("#/watch/") && route.equals(fragment());
    }

    private void update() {
        boolean valid = started && current() && PhoneVideoWindow.available(host);
        controls.update(null, width, height, 1f, valid && playing && !PhoneVideoWindow.active(host), valid, valid && playing);
    }

    void disable() {
        ready = playing = false;
        route = "";
        update();
    }

    void beforeExternalPlayer() { external = true; disable(); }

    void navigationChanged() { if (ready && !current()) disable(); }

    void onStart() { started = true; }
    void onResume() {
        started = true; external = false;
        // Re-evaluate the real player after the user expands PiP or returns Home.
        disable();
        send("foreground", false);
    }

    void onUserLeaveHint() {
        if (Build.VERSION.SDK_INT >= 26 && Build.VERSION.SDK_INT < 31 &&
                started && current() && playing && PhoneVideoWindow.available(host)) {
            controls.enter(null, width, height, 1f, true, true);
        }
    }

    void onPipChanged(boolean inPip) {
        send("mode", inPip);
        update();
    }

    void onStop() {
        started = false;
        disable();
        // OnStop occurs once the Activity is no longer visible (including PiP dismissal).
        // Pause even if the last state was cleared by an asynchronous navigation.
        send("stop", false);
        if (localDocument()) {
            web.evaluateJavascript("(()=>{const v=document.querySelector('.watch-page[data-playback=inline] .online-player video');if(v)v.pause();})()", null);
        }
    }

    void onDestroy() {
        disable();
        controls.release();
        page = null;
    }

    private void send(String type, boolean state) {
        if (page == null || !localDocument()) return;
        try {
            page.postMessage(new JSONObject().put("type", type).put("active", state).toString());
        } catch (Exception ignored) { /* Page was unloaded. */ }
    }
}
