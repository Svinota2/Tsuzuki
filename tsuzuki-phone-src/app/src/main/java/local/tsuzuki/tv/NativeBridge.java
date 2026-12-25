package local.tsuzuki.tv;

// ============================================================
//  Мост между интерфейсом и Android — замена Electron-части с ПК.
//  В JavaScript доступен как window.AndroidBridge; обёртка
//  assets/www/android-api.js превращает его в привычный window.api.
//
//  Асинхронные методы получают id запроса и отвечают вызовом
//  window.__nativeResolve(id, успех, результат).
// ============================================================

import android.app.Activity;
import android.app.UiModeManager;
import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.content.res.Configuration;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.provider.OpenableColumns;
import android.database.Cursor;
import android.util.Base64;
import android.view.View;
import android.view.inputmethod.InputMethodManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import android.widget.Toast;

import androidx.documentfile.provider.DocumentFile;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URI;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.text.Collator;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashMap;
import java.util.Iterator;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.zip.GZIPInputStream;

public class NativeBridge {

    // Shikimori просит указывать название приложения в User-Agent
    // ИЗМЕНЕНО В 1.3: версия в User-Agent, перенос старого файла данных AniDesk
    static final String USER_AGENT = "Tsuzuki/1.9.1 (anime tracker)"; // ИЗМЕНЕНО В 1.9.1
    static final String DATA_FILE = "tsuzuki-data.json";
    static final String OLD_DATA_FILE = "anidesk-data.json"; // файл старого названия (переносим один раз)
    static final List<String> VIDEO_EXT = Arrays.asList(".mp4", ".mkv", ".webm", ".m4v", ".mov", ".avi", ".ts");

    private static final int REQ_FOLDER = 101, REQ_OPEN_TEXT = 102, REQ_EXPORT = 103, REQ_IMPORT = 104;
    private static final int REQ_SAVE_IMAGE = 105; // ДОБАВЛЕНО В 1.5: картинка «Итогов года»

    private final Activity activity;
    private final WebView web;
    private final ExecutorService pool = Executors.newFixedThreadPool(4);
    private final Handler main = new Handler(Looper.getMainLooper());

    // запросы, ждущие ответа от системного окна выбора файла
    private final Map<Integer, String> pendingId = new HashMap<>();
    private String pendingExport = null;
    private byte[] pendingImage = null; // ДОБАВЛЕНО В 1.5

    NativeBridge(Activity activity, WebView web) {
        this.activity = activity;
        this.web = web;
    }

    // ---------- Ответ в JavaScript ----------
    private void resolve(String id, boolean ok, String jsValue) {
        final String js = "window.__nativeResolve(" + JSONObject.quote(id) + "," + ok + "," + jsValue + ")";
        main.post(() -> web.evaluateJavascript(js, null));
    }
    private void ok(String id, String jsValue) { resolve(id, true, jsValue); }
    private void fail(String id, String message) { resolve(id, false, JSONObject.quote(String.valueOf(message))); }

    // ---------- Данные (твой список) ----------
    // ПЕРЕНОС ДАННЫХ (1.3): при первом запуске после переименования AniDesk → Tsuzuki
    // копируем старый файл данных в новый, чтобы список не потерялся.
    // Старый файл не удаляем — он остаётся как запасная копия.
    private File dataFile() {
        File f = new File(activity.getFilesDir(), DATA_FILE);
        if (!f.exists()) {
            File old = new File(activity.getFilesDir(), OLD_DATA_FILE);
            if (old.exists()) {
                try (InputStream in = new FileInputStream(old);
                     OutputStream out = new FileOutputStream(f)) {
                    byte[] chunk = new byte[16384];
                    int n;
                    while ((n = in.read(chunk)) > 0) out.write(chunk, 0, n);
                } catch (Exception ignored) { }
            }
        }
        return f;
    }

    @JavascriptInterface
    public String loadData() {
        try {
            File f = dataFile();
            if (!f.exists()) return "null";
            try (InputStream in = new FileInputStream(f)) {
                return new String(readAll(in), StandardCharsets.UTF_8);
            }
        } catch (Exception e) {
            return "null";
        }
    }

    @JavascriptInterface
    public void saveData(String json) {
        pool.execute(() -> {
            try {
                File f = dataFile();
                File tmp = new File(f.getPath() + ".tmp");
                try (OutputStream out = new FileOutputStream(tmp)) {
                    out.write(json.getBytes(StandardCharsets.UTF_8));
                }
                if (!tmp.renameTo(f)) {
                    f.delete();
                    tmp.renameTo(f);
                }
            } catch (Exception ignored) { }
        });
    }

    @JavascriptInterface
    public String dataPath() { return dataFile().getAbsolutePath(); }

    // ---------- Версия приложения и тип устройства (ИЗМЕНЕНО В 1.3) ----------
    @JavascriptInterface
    public String getVersionName() {
        try {
            return activity.getPackageManager().getPackageInfo(activity.getPackageName(), 0).versionName;
        } catch (Exception e) {
            return "1.3.0";
        }
    }

    @JavascriptInterface
    public int getVersionCode() {
        try {
            PackageInfo pi = activity.getPackageManager().getPackageInfo(activity.getPackageName(), 0);
            return (int) (Build.VERSION.SDK_INT >= 28 ? pi.getLongVersionCode() : pi.versionCode);
        } catch (Exception e) {
            return 0;
        }
    }

    @JavascriptInterface
    public String getDeviceType() {
        try {
            UiModeManager um = (UiModeManager) activity.getSystemService(Context.UI_MODE_SERVICE);
            return (um != null && um.getCurrentModeType() == Configuration.UI_MODE_TYPE_TELEVISION) ? "tv" : "phone";
        } catch (Exception e) {
            return "tv";
        }
    }

    // ---------- Токены аккаунта Shikimori (ИЗМЕНЕНО В 1.3) ----------
    // Хранятся в SharedPreferences приложения, отдельно от файла списка.
    // В общую резервную копию не попадают.
    private SharedPreferences authPrefs() {
        return activity.getSharedPreferences("tsuzuki-auth", Context.MODE_PRIVATE);
    }

    @JavascriptInterface
    public void saveAuth(String json) {
        authPrefs().edit().putString("auth", json).apply();
    }

    @JavascriptInterface
    public String loadAuth() {
        return authPrefs().getString("auth", "");
    }

    @JavascriptInterface
    public void clearAuth() {
        authPrefs().edit().remove("auth").apply();
    }

    // ---------- HTTP (Shikimori, AniList) ----------
    // Запросы идут отсюда, а не из страницы: так нет проблем с CORS
    // и можно поставить свой User-Agent.
    @JavascriptInterface
    public void request(String id, String method, String url, String headersJson, String body) {
        pool.execute(() -> {
            HttpURLConnection c = null;
            try {
                if (!url.startsWith("https://")) throw new IllegalArgumentException("Разрешены только https-запросы");
                c = (HttpURLConnection) new URL(url).openConnection();
                c.setRequestMethod(method);
                // Public metadata must not occupy the Android bridge while video and
                // local navigation remain usable. Other providers/auth stay unchanged.
                URL target = c.getURL();
                String path = target.getPath();
                boolean shikiRead = "shikimori.io".equalsIgnoreCase(target.getHost()) &&
                        (("POST".equals(method) && "/api/graphql".equals(path)) ||
                         ("GET".equals(method) && ("/api/calendar".equals(path) || "/api/genres".equals(path) ||
                          "/api/animes".equals(path) || path.matches("/api/animes/[0-9]{1,12}"))));
                c.setConnectTimeout(shikiRead ? 4000 : 15000);
                c.setReadTimeout(shikiRead ? 5000 : 30000);
                c.setRequestProperty("User-Agent", USER_AGENT);
                c.setRequestProperty("Accept", "application/json");
                JSONObject h = new JSONObject(headersJson == null || headersJson.isEmpty() ? "{}" : headersJson);
                for (Iterator<String> it = h.keys(); it.hasNext(); ) {
                    String k = it.next();
                    c.setRequestProperty(k, h.getString(k));
                }
                if (body != null && !body.isEmpty()) {
                    c.setDoOutput(true);
                    try (OutputStream out = c.getOutputStream()) {
                        out.write(body.getBytes(StandardCharsets.UTF_8));
                    }
                }
                int status = c.getResponseCode();
                InputStream in = status >= 400 ? c.getErrorStream() : c.getInputStream();
                String text = in == null ? "" : new String(readAll(in), StandardCharsets.UTF_8);
                JSONObject res = new JSONObject();
                res.put("status", status);
                res.put("text", text);
                ok(id, res.toString());
            } catch (Exception e) {
                fail(id, "Нет соединения: " + e.getMessage());
            } finally {
                if (c != null) c.disconnect();
            }
        });
    }

    // ---------- Папка с сериями ----------
    @JavascriptInterface
    public void pickFolder(String id) {
        main.post(() -> {
            try {
                Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
                pendingId.put(REQ_FOLDER, id);
                activity.startActivityForResult(i, REQ_FOLDER);
            } catch (ActivityNotFoundException e) {
                pendingId.remove(REQ_FOLDER);
                fail(id, "На этом устройстве нет системного окна выбора папки. Поставь файловый менеджер (например, X-plore) и попробуй снова.");
            }
        });
    }

    @JavascriptInterface
    public void listVideos(String id, String treeUri) {
        pool.execute(() -> {
            try {
                DocumentFile root = DocumentFile.fromTreeUri(activity, Uri.parse(treeUri));
                List<DocumentFile> found = new ArrayList<>();
                walk(root, 0, found);
                final Collator col = Collator.getInstance(new Locale("ru"));
                Collections.sort(found, (a, b) -> naturalCompare(col, a.getName(), b.getName()));
                JSONArray arr = new JSONArray();
                for (DocumentFile f : found) {
                    JSONObject o = new JSONObject();
                    o.put("name", f.getName());
                    o.put("path", f.getUri().toString());
                    o.put("url", f.getUri().toString());
                    arr.put(o);
                }
                ok(id, arr.toString());
            } catch (Exception e) {
                fail(id, "Не удалось прочитать папку: " + e.getMessage());
            }
        });
    }

    private void walk(DocumentFile dir, int depth, List<DocumentFile> out) {
        if (dir == null) return;
        for (DocumentFile f : dir.listFiles()) {
            if (f.isDirectory() && depth < 2) walk(f, depth + 1, out);
            else if (f.isFile() && f.getName() != null) {
                String n = f.getName().toLowerCase(Locale.ROOT);
                int dot = n.lastIndexOf('.');
                if (dot >= 0 && VIDEO_EXT.contains(n.substring(dot))) out.add(f);
            }
        }
    }

    // «2.mkv» раньше «10.mkv»
    private static int naturalCompare(Collator col, String a, String b) {
        String[] pa = String.valueOf(a).split("(?<=\\D)(?=\\d)|(?<=\\d)(?=\\D)");
        String[] pb = String.valueOf(b).split("(?<=\\D)(?=\\d)|(?<=\\d)(?=\\D)");
        for (int i = 0; i < Math.min(pa.length, pb.length); i++) {
            int r;
            if (pa[i].matches("\\d+") && pb[i].matches("\\d+")) {
                r = Long.compare(Long.parseLong(pa[i].length() > 18 ? pa[i].substring(0, 18) : pa[i]),
                        Long.parseLong(pb[i].length() > 18 ? pb[i].substring(0, 18) : pb[i]));
            } else r = col.compare(pa[i], pb[i]);
            if (r != 0) return r;
        }
        return Integer.compare(pa.length, pb.length);
    }

    // ---------- Открыть файл / ссылку другим приложением ----------
    @JavascriptInterface
    public void openPath(String uri) {
        main.post(() -> {
            try {
                Intent i = new Intent(Intent.ACTION_VIEW);
                i.setDataAndType(Uri.parse(uri), "video/*");
                i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                activity.startActivity(i);
            } catch (ActivityNotFoundException e) {
                toast("Нет видеоплеера. Установи VLC или MX Player из Google Play.");
            }
        });
    }

    @JavascriptInterface
    public void openDirectVideo(String url) {
        if (url == null || !url.startsWith("https://")) return;
        main.post(() -> {
            Intent intent = new Intent(activity, DirectVideoActivity.class);
            intent.putExtra("url", url);
            activity.startActivity(intent);
        });
    }

    // ДОБАВЛЕНО В 1.8.3: прямой плеер с таймингами опенинга и качествами AniLibria
    @JavascriptInterface
    public void openDirectVideoEx(String url, String title, int openingStart, int openingStop, String qualitiesJson) {
        if (url == null || !url.startsWith("https://")) return;
        main.post(() -> {
            Intent intent = new Intent(activity, DirectVideoActivity.class);
            intent.putExtra("url", url);
            intent.putExtra("title", title == null ? "" : title);
            intent.putExtra("openingStart", openingStart);
            intent.putExtra("openingStop", openingStop);
            intent.putExtra("qualities", qualitiesJson == null ? "" : qualitiesJson);
            activity.startActivity(intent);
        });
    }

    // ДОБАВЛЕНО В 1.8.3: закрыть полноэкранный плеер (кнопка «✕» в обёртке)
    @JavascriptInterface
    public void closePlayer() {
        main.post(() -> {
            if (activity instanceof PlayerActivity) activity.finish();
        });
    }

    @JavascriptInterface
    public void openMangaLib() {
        main.post(() -> activity.startActivity(new Intent(activity, MangaLibActivity.class)));
    }

    @JavascriptInterface
    public void openExternal(String url) {
        main.post(() -> {
            try {
                if (!url.startsWith("https://") && !url.startsWith("http://")) return;
                activity.startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)));
            } catch (ActivityNotFoundException e) {
                toast("Нечем открыть ссылку: на телевизоре нет браузера или приложения сервиса.");
            }
        });
    }

    // ---------- Файлы: импорт и резервные копии ----------
    @JavascriptInterface
    public void openTextFile(String id) {
        startPicker(REQ_OPEN_TEXT, id, openDocIntent());
    }

    @JavascriptInterface
    public void importData(String id) {
        startPicker(REQ_IMPORT, id, openDocIntent());
    }

    @JavascriptInterface
    public void exportData(String id, String json, String fileName) {
        pendingExport = json;
        Intent i = new Intent(Intent.ACTION_CREATE_DOCUMENT);
        i.addCategory(Intent.CATEGORY_OPENABLE);
        i.setType("application/json");
        i.putExtra(Intent.EXTRA_TITLE, fileName);
        startPicker(REQ_EXPORT, id, i);
    }

    private Intent openDocIntent() {
        Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        i.addCategory(Intent.CATEGORY_OPENABLE);
        i.setType("*/*");
        return i;
    }

    private void startPicker(int code, String id, Intent intent) {
        main.post(() -> {
            try {
                pendingId.put(code, id);
                activity.startActivityForResult(intent, code);
            } catch (ActivityNotFoundException e) {
                pendingId.remove(code);
                fail(id, "На этом устройстве нет системного окна выбора файлов.");
            }
        });
    }

    private static final int REQ_TRACKED_VIDEO = 106;

    @JavascriptInterface
    public void openTrackedVideo(String id, String url, String title, String qualities, long positionMs) {
        openTrackedEpisode(id, url, title, qualities, positionMs, false, "[]");
    }

    @JavascriptInterface
    public void openTrackedEpisode(String id, String url, String title, String qualities, long positionMs, boolean canNext, String cues) {
        if (url == null || !url.startsWith("https://")) { fail(id, "Неверный адрес видео"); return; }
        main.post(() -> {
            if (pendingId.containsKey(REQ_TRACKED_VIDEO)) { fail(id, "Плеер уже открыт"); return; }
            pendingId.put(REQ_TRACKED_VIDEO, id);
            try {
                Intent intent = new Intent(activity, DirectVideoActivity.class);
                intent.putExtra("url", url).putExtra("title", title).putExtra("qualities", qualities)
                      .putExtra("position", Math.max(0L, positionMs)).putExtra("canNext", canNext)
                      .putExtra("cues", cues != null && cues.length() <= 8192 ? cues : "[]");
                if (activity instanceof MainActivity) ((MainActivity) activity).beforeExternalPlayer();
                activity.startActivityForResult(intent, REQ_TRACKED_VIDEO);
            } catch (RuntimeException error) {
                pendingId.remove(REQ_TRACKED_VIDEO);
                fail(id, "Не удалось открыть плеер");
            }
        });
    }

    void onActivityResult(int code, int result, Intent data) {
        String id = pendingId.remove(code);
        if (id == null) return;
        if (code == REQ_TRACKED_VIDEO) {
            if (data == null || result != Activity.RESULT_OK) { ok(id, "null"); return; }
            long position = data.getLongExtra("position", 0);
            long duration = data.getLongExtra("duration", 0);
            ok(id, "{\"positionMs\":" + position + ",\"durationMs\":" + duration +
                    ",\"nextEpisode\":" + data.getBooleanExtra("nextEpisode", false) + ",\"error\":" + data.getBooleanExtra("error", false) + "}");
            return;
        }
        Uri uri = (result == Activity.RESULT_OK && data != null) ? data.getData() : null;
        if (uri == null) { ok(id, "null"); return; } // пользователь отменил

        pool.execute(() -> {
            try {
                switch (code) {
                    case REQ_FOLDER: {
                        // запоминаем доступ к папке навсегда
                        activity.getContentResolver().takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION);
                        ok(id, JSONObject.quote(uri.toString()));
                        break;
                    }
                    case REQ_OPEN_TEXT: {
                        JSONObject o = new JSONObject();
                        o.put("name", displayName(uri));
                        o.put("text", readText(uri));
                        ok(id, o.toString());
                        break;
                    }
                    case REQ_IMPORT: {
                        ok(id, JSONObject.quote(readText(uri)));
                        break;
                    }
                    case REQ_SAVE_IMAGE: { // ДОБАВЛЕНО В 1.5
                        try (OutputStream out = activity.getContentResolver().openOutputStream(uri)) {
                            out.write(pendingImage);
                        }
                        pendingImage = null;
                        ok(id, JSONObject.quote(displayName(uri)));
                        break;
                    }
                    case REQ_EXPORT: {
                        try (OutputStream out = activity.getContentResolver().openOutputStream(uri)) {
                            out.write(pendingExport.getBytes(StandardCharsets.UTF_8));
                        }
                        pendingExport = null;
                        ok(id, "true");
                        break;
                    }
                }
            } catch (Exception e) {
                fail(id, e.getMessage());
            }
        });
    }

    // Читает файл как текст; .gz (экспорт MyAnimeList) распаковывает сам
    private String readText(Uri uri) throws Exception {
        try (InputStream raw = new BufferedInputStream(activity.getContentResolver().openInputStream(uri))) {
            raw.mark(2);
            int b1 = raw.read(), b2 = raw.read();
            raw.reset();
            InputStream in = (b1 == 0x1f && b2 == 0x8b) ? new GZIPInputStream(raw) : raw;
            return new String(readAll(in), StandardCharsets.UTF_8);
        }
    }

    private String displayName(Uri uri) {
        try (Cursor c = activity.getContentResolver().query(uri, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null)) {
            if (c != null && c.moveToFirst()) return c.getString(0);
        } catch (Exception ignored) { }
        return "файл";
    }

    private static byte[] readAll(InputStream in) throws Exception {
        ByteArrayOutputStream buf = new ByteArrayOutputStream();
        byte[] chunk = new byte[16384];
        int n;
        while ((n = in.read(chunk)) > 0) buf.write(chunk, 0, n);
        return buf.toByteArray();
    }

    // ============================================================
    //  ДОБАВЛЕНО В 1.5
    // ============================================================

    // ---------- Картинки постеров для «Итогов года» (data-URL) ----------
    @JavascriptInterface
    public void fetchImage(String id, String url) {
        pool.execute(() -> {
            HttpURLConnection c = null;
            try {
                URL u = new URL(url);
                String host = u.getHost();
                boolean allowed = "https".equals(u.getProtocol()) && (host.endsWith("shikimori.io") || host.endsWith("shikimori.one") || host.endsWith("shikimori.me"));
                if (!allowed) throw new IllegalArgumentException("Картинки загружаются только с Shikimori");
                c = (HttpURLConnection) u.openConnection();
                c.setConnectTimeout(15000);
                c.setReadTimeout(30000);
                c.setRequestProperty("User-Agent", USER_AGENT);
                if (c.getResponseCode() >= 400) throw new Exception("Картинка не загрузилась (" + c.getResponseCode() + ")");
                byte[] bytes = readAll(c.getInputStream());
                if (bytes.length > 6 * 1024 * 1024) throw new Exception("Слишком большая картинка");
                String type = c.getContentType() != null ? c.getContentType() : "image/jpeg";
                String b64 = android.util.Base64.encodeToString(bytes, android.util.Base64.NO_WRAP);
                ok(id, JSONObject.quote("data:" + type + ";base64," + b64));
            } catch (Exception e) {
                fail(id, e.getMessage());
            } finally {
                if (c != null) c.disconnect();
            }
        });
    }

    // ---------- Сохранить PNG через системное окно ----------
    @JavascriptInterface
    public void saveImage(String id, String base64, String fileName) {
        try {
            pendingImage = android.util.Base64.decode(base64, android.util.Base64.DEFAULT);
        } catch (Exception e) {
            fail(id, "Нет картинки для сохранения");
            return;
        }
        Intent i = new Intent(Intent.ACTION_CREATE_DOCUMENT);
        i.addCategory(Intent.CATEGORY_OPENABLE);
        i.setType("image/png");
        i.putExtra(Intent.EXTRA_TITLE, fileName);
        startPicker(REQ_SAVE_IMAGE, id, i);
    }

    // ---------- Папка со всем аниме: подпапки с видео ----------
    @JavascriptInterface
    public void listSubfolders(String id, String treeUri) {
        pool.execute(() -> {
            try {
                DocumentFile root = DocumentFile.fromTreeUri(activity, Uri.parse(treeUri));
                JSONArray arr = new JSONArray();
                if (root != null) {
                    for (DocumentFile d : root.listFiles()) {
                        if (!d.isDirectory() || d.getName() == null || d.getName().startsWith(".")) continue;
                        List<DocumentFile> videos = new ArrayList<>();
                        walk(d, 0, videos);
                        if (videos.isEmpty()) continue;
                        JSONObject o = new JSONObject();
                        o.put("name", d.getName());
                        o.put("path", d.getUri().toString());
                        o.put("videos", videos.size());
                        arr.put(o);
                    }
                }
                ok(id, arr.toString());
            } catch (Exception e) {
                fail(id, "Не удалось прочитать папку: " + e.getMessage());
            }
        });
    }

    // ---------- Фоновые уведомления о новых сериях ----------
    @JavascriptInterface
    public void setBackgroundNotify(boolean enabled) {
        main.post(() -> {
            // Android 13+: без разрешения уведомления не показываются — спросим один раз
            SharedPreferences sp = activity.getSharedPreferences("tsuzuki", Context.MODE_PRIVATE);
            if (enabled && Build.VERSION.SDK_INT >= 33 && !sp.getBoolean("askedNotify", false)
                    && activity.checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) != android.content.pm.PackageManager.PERMISSION_GRANTED) {
                sp.edit().putBoolean("askedNotify", true).apply(); // спрашиваем только один раз
                activity.requestPermissions(new String[]{android.Manifest.permission.POST_NOTIFICATIONS}, 201);
            }
            EpisodesWorker.schedule(activity.getApplicationContext(), enabled);
        });
    }

    @JavascriptInterface
    public void checkEpisodesNow(String id) {
        pool.execute(() -> {
            try {
                List<EpisodesChecker.News> news = EpisodesChecker.check(activity.getApplicationContext(), true);
                JSONArray arr = new JSONArray();
                for (EpisodesChecker.News n : news) {
                    arr.put(new JSONObject().put("id", n.id).put("title", n.title).put("episode", n.episode));
                }
                ok(id, arr.toString());
            } catch (Exception e) {
                fail(id, "Не удалось проверить: " + e.getMessage());
            }
        });
    }

    // ---------- ДОБАВЛЕНО В 1.6.5: полноэкранный плеер Kodik ----------
    // Открывает embed-ссылку Kodik в отдельной Activity: там свой origin,
    // свои cookie и десктопный User-Agent — видео запускается как в браузере,
    // даже если iframe внутри приложения не смог.
    @JavascriptInterface
    public void openPlayer(String id, String url, String title) {
        try {
            String link = String.valueOf(url == null ? "" : url).trim();
            URI uri = URI.create(link);
            String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase();
            String host = uri.getHost() == null ? "" : uri.getHost().toLowerCase();
            // Only provider-issued HTTPS embeds already permitted by the player CSP.
            boolean allowed = host.equals("kodikplayer.com") || host.endsWith(".kodikplayer.com")
                    || host.equals("kodik.info") || host.endsWith(".kodik.info")
                    || host.equals("kodik.biz") || host.endsWith(".kodik.biz");
            if (!"https".equals(scheme) || uri.getRawUserInfo() != null
                    || (uri.getPort() != -1 && uri.getPort() != 443) || !allowed) {
                throw new IllegalArgumentException("Недопустимый адрес плеера Kodik");
            }
            Intent i = new Intent(activity, PlayerActivity.class);
            i.putExtra(PlayerActivity.EXTRA_URL, link);
            i.putExtra(PlayerActivity.EXTRA_TITLE, title == null ? "" : title);
            activity.startActivity(i);
            ok(id, "true");
        } catch (Exception e) {
            fail(id, "Не удалось открыть плеер: " + e.getMessage());
        }
    }

    // ---------- ДОБАВЛЕНО В 1.8.0: картинки манги (обложки и страницы) ----------
    // MangaDex-CDN отдаёт 404 при прямой загрузке картинки из WebView,
    // поэтому качаем здесь (Java, https, свой UA) и отдаём как data-URL.
    @JavascriptInterface
    public void imageDataUrl(String id, String url) {
        new Thread(() -> {
            HttpURLConnection c = null;
            try {
                String link = String.valueOf(url == null ? "" : url).trim();
                URI uri = URI.create(link);
                if (!"https".equalsIgnoreCase(uri.getScheme())) throw new IllegalArgumentException("только https");
                c = (HttpURLConnection) new URL(link).openConnection();
                c.setRequestProperty("User-Agent", USER_AGENT);
                c.setConnectTimeout(15000);
                c.setReadTimeout(25000);
                int code = c.getResponseCode();
                if (code != 200) throw new java.io.IOException("HTTP " + code);
                ByteArrayOutputStream out = new ByteArrayOutputStream();
                try (InputStream in = c.getInputStream()) {
                    byte[] chunk = new byte[16384];
                    int n;
                    int total = 0;
                    while ((n = in.read(chunk)) > 0) {
                        out.write(chunk, 0, n);
                        total += n;
                        if (total > 8 * 1024 * 1024) throw new java.io.IOException("картинка слишком большая");
                    }
                }
                String type = c.getContentType();
                if (type == null || !type.startsWith("image/")) type = "image/jpeg";
                String dataUrl = "data:" + type + ";base64,"
                        + Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP);
                ok(id, "{\"data\":" + JSONObject.quote(dataUrl) + "}");
            } catch (Exception e) {
                fail(id, "Не удалось загрузить картинку: " + e.getMessage());
            } finally {
                if (c != null) c.disconnect();
            }
        }).start();
    }

    // ---------- ДОБАВЛЕНО В 1.8.2: безопасный отступ сверху ----------
    // На телефоне интерфейс не должен залезать под фронтальную камеру/статус-бар.
    // Возвращает высоту выреза (или статус-бара) в dp.
    @JavascriptInterface
    public void hideKeyboard() {
        activity.runOnUiThread(() -> {
            try {
                View focus = activity.getCurrentFocus();
                if (focus != null) focus.clearFocus();
                web.clearFocus();
                if (focus == null) focus = new View(activity);
                InputMethodManager imm = (InputMethodManager) activity.getSystemService(Context.INPUT_METHOD_SERVICE);
                if (imm != null) imm.hideSoftInputFromWindow(focus.getWindowToken(), 0);
            } catch (Exception ignored) {
                // клавиатура могла быть уже закрыта
            }
        });
    }

    @JavascriptInterface
    public boolean nativeInsetsManaged() { return true; }

    @JavascriptInterface
    public int safeTopDp() {
        try {
            float density = activity.getResources().getDisplayMetrics().density;
            int top = 0;
            android.view.WindowInsets insets = web.getRootWindowInsets();
            if (insets != null) {
                if (Build.VERSION.SDK_INT >= 28 && insets.getDisplayCutout() != null) {
                    top = insets.getDisplayCutout().getSafeInsetTop();
                }
                if (top <= 0 && Build.VERSION.SDK_INT >= 30) {
                    top = insets.getInsets(android.view.WindowInsets.Type.statusBars()).top;
                }
                if (top <= 0 && Build.VERSION.SDK_INT >= 23) {
                    top = insets.getSystemWindowInsetTop();
                }
            }
            if (top <= 0) top = Math.round(24 * density);
            return Math.max(12, Math.round(top / density));
        } catch (Exception e) {
            return 24;
        }
    }

    // ---------- ДОБАВЛЕНО В 1.8.2: кэш картинок манги ----------
    // Android-WebView не даёт надёжно грузить страницы MangaDex напрямую
    // (hotlink/404), а data-URL получаются слишком большими. Поэтому качаем
    // страницу в кэш приложения и отдаём её через WebViewAssetLoader
    // по своему origin: /manga/<sha256>.jpg (см. MainActivity).
    @JavascriptInterface
    public void cacheImage(String id, String url) {
        new Thread(() -> {
            HttpURLConnection c = null;
            try {
                String link = String.valueOf(url == null ? "" : url).trim();
                URI uri = URI.create(link);
                if (!"https".equalsIgnoreCase(uri.getScheme())) throw new IllegalArgumentException("только https");
                String ext = link.toLowerCase(Locale.ROOT).contains(".png") ? ".png" : ".jpg";
                String name = sha256Hex(link) + ext;
                File dir = new File(activity.getCacheDir(), "manga");
                if (!dir.exists() && !dir.mkdirs()) throw new java.io.IOException("не удалось создать кэш");
                File target = new File(dir, name);
                if (!target.exists() || target.length() == 0) {
                    c = (HttpURLConnection) new URL(link).openConnection();
                    c.setRequestProperty("User-Agent", USER_AGENT);
                    c.setConnectTimeout(15000);
                    c.setReadTimeout(30000);
                    int code = c.getResponseCode();
                    if (code != 200) throw new java.io.IOException("HTTP " + code);
                    File part = new File(dir, name + ".part");
                    try (InputStream in = c.getInputStream();
                         OutputStream out = new FileOutputStream(part)) {
                        byte[] chunk = new byte[32768];
                        int n;
                        int total = 0;
                        while ((n = in.read(chunk)) > 0) {
                            out.write(chunk, 0, n);
                            total += n;
                            if (total > 12 * 1024 * 1024) throw new java.io.IOException("картинка слишком большая");
                        }
                    }
                    if (part.length() == 0) throw new java.io.IOException("пустой файл");
                    if (target.exists()) target.delete();
                    if (!part.renameTo(target)) throw new java.io.IOException("не удалось сохранить");
                    pruneMangaCache(dir);
                }
                ok(id, "{\"path\":" + JSONObject.quote("/manga/" + name) + "}");
            } catch (Exception e) {
                fail(id, "Не удалось загрузить страницу: " + e.getMessage());
            } finally {
                if (c != null) c.disconnect();
            }
        }).start();
    }

    // Держим в кэше не больше ~900 картинок: старые удаляем пачкой до 600.
    private void pruneMangaCache(File dir) {
        try {
            File[] files = dir.listFiles();
            if (files == null || files.length <= 900) return;
            Arrays.sort(files, (a, b) -> Long.compare(a.lastModified(), b.lastModified()));
            for (int i = 0; i < files.length - 600; i++) files[i].delete();
        } catch (Exception ignored) { }
    }

    private String sha256Hex(String text) throws Exception {
        MessageDigest md = MessageDigest.getInstance("SHA-256");
        byte[] digest = md.digest(text.getBytes(StandardCharsets.UTF_8));
        StringBuilder sb = new StringBuilder();
        for (byte b : digest) sb.append(String.format("%02x", b));
        return sb.toString();
    }

    // ---------- Обновление приложения: скачать APK и открыть установку ----------
    // ИЗМЕНЕНО В 1.6: принимаем sha256 из version.json и сверяем его с
    // контрольной суммой скачанного файла. Не совпало — файл удаляем,
    // установку не открываем (защита от подмены APK на сервере/в сети).
    @JavascriptInterface
    public void downloadAndInstall(String id, String url, String sha256) {
        pool.execute(() -> {
            HttpURLConnection c = null;
            try {
                if (!url.startsWith("https://")) throw new IllegalArgumentException("Обновления скачиваются только по https");
                // Android 8+: нужно разрешение «Установка неизвестных приложений» для Tsuzuki
                if (Build.VERSION.SDK_INT >= 26 && !activity.getPackageManager().canRequestPackageInstalls()) {
                    main.post(() -> {
                        try {
                            activity.startActivity(new Intent(android.provider.Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                                    Uri.parse("package:" + activity.getPackageName())));
                        } catch (Exception ignored) { }
                    });
                    throw new Exception("Разреши Tsuzuki устанавливать приложения и нажми «Обновить» ещё раз");
                }
                File dir = new File(activity.getCacheDir(), "updates");
                dir.mkdirs();
                File apk = new File(dir, "tsuzuki-update.apk");
                c = (HttpURLConnection) new URL(url).openConnection();
                c.setInstanceFollowRedirects(true);
                c.setConnectTimeout(20000);
                c.setReadTimeout(60000);
                c.setRequestProperty("User-Agent", USER_AGENT);
                if (c.getResponseCode() >= 400) throw new Exception("Сервер ответил " + c.getResponseCode());
                try (InputStream in = c.getInputStream(); OutputStream out = new FileOutputStream(apk)) {
                    byte[] chunk = new byte[65536];
                    int n;
                    while ((n = in.read(chunk)) > 0) out.write(chunk, 0, n);
                }
                // ИЗМЕНЕНО В 1.6: проверка SHA-256 до открытия установщика
                String expected = sha256 == null ? "" : sha256.trim().toLowerCase();
                if (!expected.isEmpty()) {
                    String actual = sha256Of(apk);
                    if (!expected.equals(actual)) {
                        //noinspection ResultOfMethodCallIgnored
                        apk.delete();
                        fail(id, "Скачанный файл не прошёл проверку SHA-256 — установка отменена");
                        return;
                    }
                }
                Uri uri = androidx.core.content.FileProvider.getUriForFile(activity, activity.getPackageName() + ".files", apk);
                main.post(() -> {
                    try {
                        Intent i = new Intent(Intent.ACTION_VIEW);
                        i.setDataAndType(uri, "application/vnd.android.package-archive");
                        i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                        activity.startActivity(i);
                        ok(id, "true");
                    } catch (Exception e) {
                        fail(id, "Не удалось открыть установку: " + e.getMessage());
                    }
                });
            } catch (Exception e) {
                fail(id, e.getMessage());
            } finally {
                if (c != null) c.disconnect();
            }
        });
    }

    // ИЗМЕНЕНО В 1.6: SHA-256 файла в hex (для проверки скачанного APK)
    private String sha256Of(File file) throws Exception {
        MessageDigest md = MessageDigest.getInstance("SHA-256");
        try (InputStream in = new BufferedInputStream(new FileInputStream(file))) {
            byte[] buf = new byte[65536];
            int n;
            while ((n = in.read(buf)) > 0) md.update(buf, 0, n);
        }
        StringBuilder sb = new StringBuilder();
        for (byte b : md.digest()) sb.append(String.format("%02x", b));
        return sb.toString();
    }

    // ============================================================
    //  ДОБАВЛЕНО В 1.9.0: Kodik без рекламы и скачивание серий
    // ============================================================
    @JavascriptInterface
    public void kodikVideo(String id, String link) {
        pool.execute(() -> {
            try {
                String pageUrl = normalizeKodikLink(link);
                String html = httpGetWithHeaders(pageUrl, "https://kodik.info/");
                java.util.regex.Matcher matcher = java.util.regex.Pattern
                        .compile("var\\s+([A-Za-z_$][\\w$]*)\\s*=\\s*\"([^\"]*)\"").matcher(html);
                JSONObject vars = new JSONObject();
                while (matcher.find()) vars.put(matcher.group(1), matcher.group(2));
                java.net.URI uri = new java.net.URI(pageUrl);
                java.util.List<String> parts = new ArrayList<>();
                for (String part : uri.getPath().split("/")) if (!part.isEmpty()) parts.add(part);
                String type = vars.optString("type", "seria");
                String videoId = vars.optString("videoId", parts.size() > 1 ? parts.get(1) : "");
                String hash = parts.size() > 2 ? parts.get(2) : "";
                if (videoId.isEmpty() || hash.isEmpty()) throw new Exception("нет параметров серии");
                StringBuilder form = new StringBuilder();
                appendForm(form, "d", vars.optString("domain", "kodik.info"));
                appendForm(form, "d_sign", vars.optString("d_sign", ""));
                appendForm(form, "pd", vars.optString("pd", "kodikplayer.com"));
                appendForm(form, "pd_sign", vars.optString("pd_sign", ""));
                appendForm(form, "ref", vars.optString("ref", "https://kodik.info/"));
                appendForm(form, "ref_sign", vars.optString("ref_sign", ""));
                appendForm(form, "bad_user", "false");
                appendForm(form, "cdn_is_working", "true");
                appendForm(form, "type", type);
                appendForm(form, "id", videoId);
                appendForm(form, "hash", hash);
                String json = httpPostForm("https://kodikplayer.com/ftor", pageUrl, form.toString());
                JSONObject data = new JSONObject(json);
                JSONObject links = data.optJSONObject("links");
                if (links == null) throw new Exception("нет ссылок на видео");
                JSONArray qualities = new JSONArray();
                for (Iterator<String> it = links.keys(); it.hasNext(); ) {
                    String label = it.next();
                    JSONArray rows = links.optJSONArray(label);
                    if (rows == null || rows.length() == 0) continue;
                    String src = rows.getJSONObject(0).optString("src", "");
                    if (src.isEmpty()) continue;
                    String decoded = kodikDecode(src).trim();
                    // Kodik отдаёт protocol-relative ссылки //cloud....mp4:hls:manifest.m3u8
                    if (decoded.startsWith("//")) decoded = "https:" + decoded;
                    if (decoded.startsWith("http://")) decoded = "https://" + decoded.substring(7);
                    if (!decoded.startsWith("https://")) continue;
                    JSONObject quality = new JSONObject();
                    quality.put("label", label + "p");
                    quality.put("url", decoded);
                    qualities.put(quality);
                }
                if (qualities.length() == 0) throw new Exception("не удалось расшифровать ссылки");
                JSONObject result = new JSONObject();
                result.put("qualities", qualities);
                result.put("title", vars.optString("translationTitle", ""));
                ok(id, result.toString());
            } catch (Exception e) {
                fail(id, "Kodik: " + e.getMessage());
            }
        });
    }

    @JavascriptInterface
    public void downloadHls(String id, String url, String name) {
        pool.execute(() -> {
            try {
                if (!url.startsWith("https://")) throw new Exception("Разрешены только https-ссылки");
                String playlist = httpGetWithHeaders(url, "https://kodikplayer.com/");
                java.util.List<String> segments = new ArrayList<>();
                String base = url.substring(0, url.lastIndexOf('/') + 1);
                for (String line : playlist.split("\\r?\\n")) {
                    String value = line.trim();
                    if (value.isEmpty() || value.startsWith("#")) continue;
                    segments.add(resolveUrl(base, value));
                }
                if (segments.isEmpty()) throw new Exception("в плейлисте нет сегментов");
                File dir = new File(activity.getExternalFilesDir(android.os.Environment.DIRECTORY_MOVIES), "Tsuzuki");
                if (!dir.exists() && !dir.mkdirs()) throw new Exception("не удалось создать папку");
                String safe = safeFileName(name == null || name.isEmpty() ? "Серия" : name);
                File out = new File(dir, safe + ".ts");
                long bytes = 0;
                try (FileOutputStream fos = new FileOutputStream(out)) {
                    for (int i = 0; i < segments.size(); i++) {
                        byte[] chunk = httpGetBytes(segments.get(i), "https://kodikplayer.com/");
                        fos.write(chunk);
                        bytes += chunk.length;
                        if (i % 5 == 0 || i + 1 == segments.size()) {
                            final int done = i + 1;
                            final int total = segments.size();
                            main.post(() -> {
                                try {
                                    web.evaluateJavascript("window.__tsuzukiDownloadProgress&&window.__tsuzukiDownloadProgress(" + done + "," + total + ")", null);
                                } catch (Exception ignored) { }
                            });
                        }
                    }
                }
                android.media.MediaScannerConnection.scanFile(activity, new String[]{out.getAbsolutePath()}, new String[]{"video/mp2t"}, null);
                JSONObject result = new JSONObject();
                result.put("path", out.getAbsolutePath());
                result.put("bytes", bytes);
                result.put("segments", segments.size());
                ok(id, result.toString());
            } catch (Exception e) {
                fail(id, "Скачивание: " + e.getMessage());
            }
        });
    }

    private String normalizeKodikLink(String link) throws Exception {
        String value = String.valueOf(link == null ? "" : link).trim();
        if (value.startsWith("//")) value = "https:" + value;
        value = value.replaceFirst("^http:", "https:");
        java.net.URI uri = new java.net.URI(value);
        String host = uri.getHost();
        if (host == null || !(host.endsWith("kodikplayer.com") || host.endsWith("kodik.info") || host.endsWith("kodik.biz"))) {
            throw new Exception("недопустимая ссылка");
        }
        return value;
    }

    private String httpGetWithHeaders(String url, String referer) throws Exception {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        try {
            c.setConnectTimeout(15000);
            c.setReadTimeout(30000);
            c.setRequestProperty("User-Agent", USER_AGENT);
            c.setRequestProperty("Accept", "text/html,application/json,application/xhtml+xml,*/*;q=0.8");
            c.setRequestProperty("Referer", referer);
            int status = c.getResponseCode();
            InputStream in = status >= 400 ? c.getErrorStream() : c.getInputStream();
            String text = in == null ? "" : new String(readAll(in), StandardCharsets.UTF_8);
            if (status >= 400) throw new Exception("HTTP " + status);
            return text;
        } finally {
            c.disconnect();
        }
    }

    private String httpPostForm(String url, String referer, String body) throws Exception {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        try {
            c.setRequestMethod("POST");
            c.setConnectTimeout(15000);
            c.setReadTimeout(30000);
            c.setRequestProperty("User-Agent", USER_AGENT);
            c.setRequestProperty("Content-Type", "application/x-www-form-urlencoded; charset=UTF-8");
            c.setRequestProperty("X-Requested-With", "XMLHttpRequest");
            c.setRequestProperty("Accept", "application/json, text/javascript, */*; q=0.01");
            c.setRequestProperty("Referer", referer);
            c.setRequestProperty("Origin", "https://kodikplayer.com");
            c.setDoOutput(true);
            try (OutputStream out = c.getOutputStream()) {
                out.write(body.getBytes(StandardCharsets.UTF_8));
            }
            int status = c.getResponseCode();
            InputStream in = status >= 400 ? c.getErrorStream() : c.getInputStream();
            String text = in == null ? "" : new String(readAll(in), StandardCharsets.UTF_8);
            if (status >= 400) throw new Exception("HTTP " + status);
            return text;
        } finally {
            c.disconnect();
        }
    }

    private byte[] httpGetBytes(String url, String referer) throws Exception {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        try {
            c.setConnectTimeout(15000);
            c.setReadTimeout(60000);
            c.setRequestProperty("User-Agent", USER_AGENT);
            c.setRequestProperty("Referer", referer);
            if (c.getResponseCode() >= 400) throw new Exception("HTTP " + c.getResponseCode());
            return readAll(c.getInputStream());
        } finally {
            c.disconnect();
        }
    }

    private String resolveUrl(String base, String value) {
        try {
            return new URL(new URL(base), value).toString();
        } catch (Exception e) {
            return value;
        }
    }

    private String kodikDecode(String value) throws Exception {
        StringBuilder rotated = new StringBuilder();
        for (char ch : value.toCharArray()) {
            if ((ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z')) {
                int code = ch + 18;
                int limit = ch <= 'Z' ? 90 : 122;
                if (code > limit) code -= 26;
                rotated.append((char) code);
            } else {
                rotated.append(ch);
            }
        }
        return new String(Base64.decode(rotated.toString(), Base64.DEFAULT), StandardCharsets.UTF_8);
    }

    private void appendForm(StringBuilder builder, String key, String value) {
        if (builder.length() > 0) builder.append('&');
        builder.append(key).append('=').append(value == null ? "" : value);
    }

    private String safeFileName(String value) {
        return value.replaceAll("[\\\\/:*?\"<>|]+", " ").replaceAll("\\s+", " ").trim();
    }
    private void toast(String text) {
        main.post(() -> Toast.makeText(activity, text, Toast.LENGTH_LONG).show());
    }
}
