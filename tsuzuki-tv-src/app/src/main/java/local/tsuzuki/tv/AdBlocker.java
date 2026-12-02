package local.tsuzuki.tv;

import android.content.Context;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.URI;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;

// ============================================================
//  ДОБАВЛЕНО В 1.8.3: блокировка рекламы и трекеров в WebView.
//  На ПК это уже делает Electron (adblock.js), на телефоне/ТВ
//  перехватываем запросы в WebViewClient и отдаём пустой ответ.
//  Список хостов лежит в assets/www/adblock-hosts.txt и собирается
//  из src/main/adblock-domains.js при синхронизации.
// ============================================================
final class AdBlocker {

    private static Set<String> hosts;
    private static boolean loaded;

    private AdBlocker() { }

    static synchronized void load(Context context) {
        if (loaded) return;
        loaded = true;
        hosts = new HashSet<>();
        try (BufferedReader reader = new BufferedReader(
                new InputStreamReader(context.getAssets().open("www/adblock-hosts.txt"), "UTF-8"))) {
            String line;
            while ((line = reader.readLine()) != null) {
                String host = line.trim().toLowerCase(Locale.ROOT);
                if (!host.isEmpty()) hosts.add(host);
            }
        } catch (Exception ignored) {
            // списка нет — просто ничего не блокируем
        }
    }

    static synchronized boolean isBlocked(String url) {
        if (hosts == null || hosts.isEmpty() || url == null) return false;
        try {
            String host = URI.create(url).getHost();
            if (host == null) return false;
            host = host.toLowerCase(Locale.ROOT);
            while (true) {
                if (hosts.contains(host)) return true;
                int dot = host.indexOf('.');
                if (dot < 0) return false;
                host = host.substring(dot + 1);
            }
        } catch (Exception e) {
            return false;
        }
    }
}
