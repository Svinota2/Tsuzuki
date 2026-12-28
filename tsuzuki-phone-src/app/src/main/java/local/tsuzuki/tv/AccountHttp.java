package local.tsuzuki.tv;

import android.webkit.WebView;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.concurrent.*;
import javax.net.ssl.*;
import org.json.JSONObject;

final class AccountHttp {
    private static final ExecutorService pool = Executors.newFixedThreadPool(3);
    static void install(WebView web) {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) return;
        WebViewCompat.addWebMessageListener(web, "TsuzukiAccount",
            Collections.singleton("https://" + MainActivity.HOST),
            (view, message, origin, main, reply) -> {
                if (!main) return;
                String raw = message.getData();
                if (raw == null || raw.length() > 32768) return;
                pool.execute(() -> {
                    try {
                        JSONObject req = new JSONObject(raw);
                        JSONObject out = new JSONObject().put("id", req.getInt("id"));
                        try { send(req, out); }
                        catch (UnknownHostException e) { out.put("error","dns"); }
                        catch (SSLException e) { out.put("error","tls"); }
                        catch (SocketTimeoutException e) { out.put("error","timeout"); }
                        catch (Exception e) { out.put("error","network"); }
                        view.post(() -> {
                            try { reply.postMessage(out.toString()); }
                            catch (RuntimeException ignored) { }
                        });
                    } catch (Exception ignored) { }
                });
            });
    }

    private static void send(JSONObject req, JSONObject out) throws Exception {
        String path = req.getString("path");
        boolean login = path.equals("/auth/v1/token?grant_type=password");
        boolean refresh = path.equals("/auth/v1/token?grant_type=refresh_token");
        if (!login && !refresh && !path.equals("/auth/v1/user") &&
            !path.startsWith("/rest/v1/tsuzuki_library?select=")) throw new IOException();
        HttpsURLConnection c = (HttpsURLConnection) new URL(
            "https://a1d419e3378260b83edd455d10ceee2d.supa.tatnet.cloud" + path).openConnection();
        try {
            c.setInstanceFollowRedirects(false);
            c.setUseCaches(false);
            c.setConnectTimeout(8000);
            c.setReadTimeout(12000);
            c.setRequestProperty("apikey", req.getString("key"));
            c.setRequestProperty("Accept", "application/json");
            if (login || refresh) {
                c.setRequestMethod("POST");
                c.setRequestProperty("Content-Type","application/json");
                c.setDoOutput(true);
                JSONObject body = req.getJSONObject("body");
                if (refresh) body = new JSONObject().put("refresh_token",body.getString("refresh_token"));
                byte[] data = body.toString().getBytes(StandardCharsets.UTF_8);
                c.setFixedLengthStreamingMode(data.length);
                try (OutputStream stream=c.getOutputStream()) { stream.write(data); }
            } else c.setRequestProperty("Authorization","Bearer " + req.getString("token"));
            int status = c.getResponseCode();
            InputStream in = status >= 400 ? c.getErrorStream() : c.getInputStream();
            ByteArrayOutputStream buf = new ByteArrayOutputStream();
            if (in != null) try (InputStream input=in) {
                byte[] block = new byte[8192];
                int n;
                while ((n=input.read(block))!=-1) {
                    if (buf.size()+n>4194304) throw new IOException();
                    buf.write(block,0,n);
                }
            }
            out.put("status", status).put("text",buf.toString("UTF-8"));
        } finally { c.disconnect(); }
    }
}
