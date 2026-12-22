package local.tsuzuki.tv;

// ============================================================
//  ПРЯМОЙ ПЛЕЕР: MP4/HLS (1.7.0, переработан в 1.8.6).
//  Свой оверлей управления вместо стандартного: кнопки ±10 секунд,
//  «Пропустить опенинг», скорость, качество, полоса перемотки.
//  Оверлей сам скрывается во время просмотра; тап по экрану — показать.
// ============================================================

import android.app.Activity;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.MotionEvent;
import android.view.View;
import android.view.WindowManager;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.SeekBar;
import android.widget.TextView;
import android.widget.Toast;

import androidx.media3.common.MediaItem;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.Player;
import androidx.media3.common.VideoSize;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.ui.AspectRatioFrameLayout;
import androidx.media3.ui.PlayerView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import android.media.MediaScannerConnection;
import android.os.Environment;

public class DirectVideoActivity extends Activity {

    private static final long HIDE_DELAY_MS = 3200;

    private ExoPlayer player;
    private PlayerView playerView;

    private FrameLayout overlay;
    private LinearLayout bottomPanel;
    private TextView topTitle;
    private TextView playButton;
    private TextView skipOpening;
    private TextView speedButton;
    private TextView qualityButton;
    private TextView windowButton;
    private boolean enteringWindow;
    private boolean stopped;
    private TextView downloadButton;
    private TextView timeLabel;
    private SeekBar seekBar;

    private final List<String> qualityLabels = new ArrayList<>();
    private final List<String> qualityUrls = new ArrayList<>();
    private int qualityIndex = 0;

    private long openingStart = 0;
    private long openingStop = 0;
    private String title = "";
    private boolean dragging = false;
    private boolean playbackError;
    private final Runnable singleTap = this::toggleOverlay;

    private final Handler handler = new Handler(Looper.getMainLooper());
    private final Runnable ticker = new Runnable() {
        @Override
        public void run() {
            if (!windowUiHidden()) updateProgress();
            handler.postDelayed(this, 500);
        }
    };
    private final Runnable hideOverlayTask = () -> {
        if (player != null && player.isPlaying()) setOverlayVisible(false);
    };

    // Only the video surface receives gestures. SeekBar and overlay buttons
    // remain independent siblings and dispatch their own taps.
    private void bindGestures() {
        final android.view.ViewConfiguration config = android.view.ViewConfiguration.get(this);
        final int delay = android.view.ViewConfiguration.getDoubleTapTimeout();
        playerView.setOnTouchListener(new View.OnTouchListener() {
            float x, y, lastX, lastY;
            long lastUp = -1;
            boolean valid;
            @Override public boolean onTouch(View view, MotionEvent e) {
                int action = e.getActionMasked();
                if (action == MotionEvent.ACTION_DOWN) {
                    handler.removeCallbacks(singleTap);
                    x = e.getX(); y = e.getY(); valid = true;
                    return true;
                }
                if (action == MotionEvent.ACTION_CANCEL || e.getPointerCount() != 1 ||
                        Math.hypot(e.getX()-x, e.getY()-y) > config.getScaledTouchSlop() ||
                        e.getEventTime()-e.getDownTime() > delay) {
                    // Отменённый жест не оставляет lastUp/таймер одиночного тапа:
                    // следующий тап не должен сложиться с ним в двойной ±10 с.
                    valid = false;
                    lastUp = -1;
                    handler.removeCallbacks(singleTap);
                    return true;
                }
                if (action != MotionEvent.ACTION_UP || !valid) return true;
                long now = e.getEventTime();
                if (lastUp >= 0 && now-lastUp <= delay &&
                        Math.hypot(x-lastX, y-lastY) <= config.getScaledDoubleTapSlop() &&
                        zone(x) == zone(lastX)) {
                    handler.removeCallbacks(singleTap);
                    lastUp = -1;
                    handleDoubleTap(x);
                } else {
                    lastUp = now; lastX = x; lastY = y;
                    handler.postDelayed(singleTap, delay);
                }
                return true;
            }
            private int zone(float x) {
                return x < playerView.getWidth()*.35f ? -1 : x > playerView.getWidth()*.65f ? 1 : 0;
            }
        });
    }

    private void handleDoubleTap(float x) {
        int width = playerView != null ? playerView.getWidth() : 0;
        if (width <= 0) return;
        if (x < width * 0.35f) seekBy(-10_000);
        else if (x > width * 0.65f) seekBy(10_000);
        else if (player != null) {
            if (player.isPlaying()) player.pause();
            else player.play();
        }
        showOverlayTemporarily();
    }

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        PlaybackOrientation.restore(this, state);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        hideSystemBars();

        String url = getIntent().getStringExtra("url");
        if (url == null || !"https".equalsIgnoreCase(Uri.parse(url).getScheme())) {
            finish();
            return;
        }
        title = getIntent().getStringExtra("title");
        openingStart = getIntent().getIntExtra("openingStart", 0);
        openingStop = getIntent().getIntExtra("openingStop", 0);
        readQualities(getIntent().getStringExtra("qualities"));
        if (qualityUrls.isEmpty()) {
            qualityUrls.add(url);
            qualityLabels.add("HD");
        }
        if (state != null) qualityIndex = Math.max(0, Math.min(qualityUrls.size()-1, state.getInt("quality",0)));
        int startIndex = qualityIndex;
        player = new ExoPlayer.Builder(this).build();

        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(0xFF000000);
        setContentView(root);

        // Видео без стандартных элементов управления — оверлей свой.
        playerView = new PlayerView(this);
        playerView.setUseController(false);
        playerView.setFocusable(false);
        playerView.setResizeMode(AspectRatioFrameLayout.RESIZE_MODE_FIT);
        root.addView(playerView, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));

        buildOverlay(root);
        bindGestures();
        playerView.setPlayer(player);
        player.setMediaItem(MediaItem.fromUri(qualityUrls.get(startIndex)));
        long resume = state != null ? state.getLong("position", 0) : getIntent().getLongExtra("position", 0);
        if (resume > 0) player.seekTo(resume);
        player.addListener(new Player.Listener() {
            @Override
            public void onPlaybackStateChanged(int playbackState) {
                updatePlayButton();
                updateWindowButton();
                if (playbackState == Player.STATE_READY) updateProgress();
            }

            @Override
            public void onIsPlayingChanged(boolean isPlaying) {
                updatePlayButton();
                if (isPlaying) scheduleHide();
                else {
                    handler.removeCallbacks(hideOverlayTask);
                    setOverlayVisible(true);
                }
            }

            @Override
            public void onVideoSizeChanged(VideoSize size) {
                updateWindowButton();
            }

            @Override
            public void onPlayerError(PlaybackException error) {
                playbackError = true;
                Toast.makeText(DirectVideoActivity.this, "Не удалось воспроизвести: " + error.getMessage(), Toast.LENGTH_LONG).show();
            }
        });
        player.prepare();
        if (state == null || state.getBoolean("playing",true)) player.play();
        showOverlayTemporarily();
    }

    // ---------- Оверлей ----------
    private void buildOverlay(FrameLayout root) {
        overlay = new FrameLayout(this);
        root.addView(overlay, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));

        // Верхняя строка: заголовок и закрыть
        LinearLayout top = new LinearLayout(this);
        top.setOrientation(LinearLayout.HORIZONTAL);
        top.setGravity(Gravity.CENTER_VERTICAL);
        top.setPadding(dp(14), dp(10), dp(14), dp(10));
        top.setBackgroundColor(0x99000000);
        topTitle = new TextView(this);
        topTitle.setText(title == null ? "" : title);
        topTitle.setTextColor(0xFFFFFFFF);
        topTitle.setTextSize(15);
        topTitle.setMaxLines(1);
        topTitle.setEllipsize(android.text.TextUtils.TruncateAt.END);
        LinearLayout.LayoutParams titleParams = new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f);
        top.addView(topTitle, titleParams);
        windowButton = makeButton("В окне", -1, v -> openVideoWindow());
        windowButton.setMinHeight(dp(48));
        windowButton.setMinWidth(dp(48));
        windowButton.setContentDescription("Смотреть в окне поверх других приложений");
        top.addView(windowButton);
        updateWindowButton();
        TextView rotate = makeButton("↻", dp(48), v -> PlaybackOrientation.choose(this));
        rotate.setContentDescription("Ориентация экрана");
        rotate.setMinHeight(dp(48));
        top.addView(rotate);
        top.addView(makeButton("✕", dp(42), v -> finish()));
        FrameLayout.LayoutParams topParams = new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.WRAP_CONTENT);
        topParams.gravity = Gravity.TOP;
        overlay.addView(top, topParams);

        // Центральная кнопка play/pause
        playButton = makeButton("⏸", dp(66), v -> togglePlay());
        playButton.setTextSize(26);
        FrameLayout.LayoutParams playParams = new FrameLayout.LayoutParams(dp(72), dp(72));
        playParams.gravity = Gravity.CENTER;
        overlay.addView(playButton, playParams);

        // Нижняя панель: перемотка, тайминги, кнопки
        bottomPanel = new LinearLayout(this);
        bottomPanel.setOrientation(LinearLayout.VERTICAL);
        bottomPanel.setPadding(dp(14), dp(10), dp(14), dp(14));
        bottomPanel.setBackgroundColor(0x99000000);

        LinearLayout labels = new LinearLayout(this);
        labels.setOrientation(LinearLayout.HORIZONTAL);
        timeLabel = new TextView(this);
        timeLabel.setTextColor(0xFFE9ECF2);
        timeLabel.setTextSize(13);
        labels.addView(timeLabel);
        bottomPanel.addView(labels);

        seekBar = new SeekBar(this);
        seekBar.setMax(1000);
        seekBar.setOnSeekBarChangeListener(new SeekBar.OnSeekBarChangeListener() {
            @Override
            public void onProgressChanged(SeekBar bar, int progress, boolean fromUser) {
                if (fromUser && player != null) {
                    long duration = player.getDuration();
                    if (duration > 0) player.seekTo(duration * progress / 1000);
                }
            }

            @Override
            public void onStartTrackingTouch(SeekBar bar) {
                dragging = true;
                handler.removeCallbacks(hideOverlayTask);
            }

            @Override
            public void onStopTrackingTouch(SeekBar bar) {
                dragging = false;
                scheduleHide();
            }
        });
        bottomPanel.addView(seekBar);

        LinearLayout controls = new LinearLayout(this);
        controls.setOrientation(LinearLayout.HORIZONTAL);
        controls.setGravity(Gravity.CENTER_VERTICAL);

        controls.addView(makeButton("⏪ 10", -1, v -> seekBy(-10_000)));
        controls.addView(makeButton("10 ⏩", -1, v -> seekBy(10_000)));
        skipOpening = makeButton("Опенинг", -1, v -> skipOpening());
        skipOpening.setVisibility(View.GONE);
        controls.addView(skipOpening);
        speedButton = makeButton("1×", -1, v -> cycleSpeed());
        controls.addView(speedButton);
        qualityButton = makeButton(qualityLabels.get(qualityIndex), -1, v -> cycleQuality());
        qualityButton.setVisibility(qualityUrls.size() > 1 ? View.VISIBLE : View.GONE);
        controls.addView(qualityButton);
        // ДОБАВЛЕНО В 1.9.0: скачивание текущей серии в MPEG-TS
        downloadButton = makeButton("⤓", -1, v -> downloadCurrent());
        downloadButton.setContentDescription("Скачать серию");
        controls.addView(downloadButton);
        android.widget.HorizontalScrollView actions = new android.widget.HorizontalScrollView(this);
        actions.setHorizontalScrollBarEnabled(false);
        actions.addView(controls);
        bottomPanel.addView(actions);

        FrameLayout.LayoutParams bottomParams = new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.WRAP_CONTENT);
        bottomParams.gravity = Gravity.BOTTOM;
        overlay.addView(bottomPanel, bottomParams);
        playButton.requestFocus();
        playButton.setOnKeyListener((v, code, event) -> {
            if (code != KeyEvent.KEYCODE_DPAD_LEFT && code != KeyEvent.KEYCODE_DPAD_RIGHT) return false;
            if (!canSeekVod()) return false;
            if (event.getAction() == KeyEvent.ACTION_DOWN && event.getRepeatCount() == 0) seekBy(code == KeyEvent.KEYCODE_DPAD_LEFT ? -10000L : 10000L);
            return true;
        });
    }

    private boolean windowUiHidden() {
        return enteringWindow || PhoneVideoWindow.active(this);
    }

    private boolean hasWindowVideo() {
        if (player == null) return false;
        int state = player.getPlaybackState();
        VideoSize size = player.getVideoSize();
        return (state == Player.STATE_READY || state == Player.STATE_BUFFERING)
                && size.width > 0 && size.height > 0;
    }

    private void updateWindowButton() {
        if (windowButton == null) return;
        boolean available = PhoneVideoWindow.available(this);
        windowButton.setVisibility(available ? View.VISIBLE : View.GONE);
        boolean ready = available && hasWindowVideo();
        windowButton.setEnabled(ready);
        windowButton.setAlpha(ready ? 1f : .45f);
    }

    private void openVideoWindow() {
        if (stopped || windowUiHidden() || !hasWindowVideo()) return;
        VideoSize size = player.getVideoSize();
        enteringWindow = true;
        handler.removeCallbacks(singleTap);
        handler.removeCallbacks(hideOverlayTask);
        setOverlayVisible(false);
        rememberPlaybackResult();
        if (!PhoneVideoWindow.enter(this, playerView.getVideoSurfaceView(),
                size.width, size.height, size.pixelWidthHeightRatio)) {
            enteringWindow = false;
            updateWindowButton();
            showOverlayTemporarily();
            Toast.makeText(this, "Не удалось открыть окно. Проверьте разрешение «Картинка в картинке».",
                    Toast.LENGTH_SHORT).show();
        }
    }

    @Override
    public void onPictureInPictureModeChanged(boolean inWindow, android.content.res.Configuration config) {
        super.onPictureInPictureModeChanged(inWindow, config);
        enteringWindow = false;
        if (overlay == null) return;
        if (inWindow) {
            handler.removeCallbacks(singleTap);
            handler.removeCallbacks(hideOverlayTask);
            setOverlayVisible(false);
        } else if (!stopped && !isFinishing()) {
            showOverlayTemporarily();
        }
        // Never start playback, rebuild the media item, seek, or change orientation here.
    }

    private void toggleOverlay() {
        if (overlay.getVisibility() == View.VISIBLE) setOverlayVisible(false);
        else {
            setOverlayVisible(true);
            scheduleHide();
        }
    }

    private void showOverlayTemporarily() {
        setOverlayVisible(true);
        scheduleHide();
    }

    private void setOverlayVisible(boolean visible) {
        overlay.animate().cancel();
        if (windowUiHidden()) {
            overlay.setAlpha(0f);
            overlay.setVisibility(View.GONE);
            return;
        }
        if (visible) {
            overlay.setVisibility(View.VISIBLE);
            overlay.animate().alpha(1f).setDuration(150).start();
        } else {
            overlay.animate().alpha(0f).setDuration(200).withEndAction(() -> {
                if (overlay.getAlpha() == 0f) overlay.setVisibility(View.GONE);
            }).start();
        }
    }

    private void scheduleHide() {
        handler.removeCallbacks(hideOverlayTask);
        if (!windowUiHidden() && player != null && player.isPlaying()) handler.postDelayed(hideOverlayTask, HIDE_DELAY_MS);
    }

    private void updatePlayButton() {
        boolean playing = player != null && player.isPlaying();
        playButton.setText(playing ? "⏸" : "▶");
        playButton.setContentDescription(playing ? "Пауза" : "Воспроизвести");
    }

    private void updateProgress() {
        if (player == null) return;
        long position = Math.max(0, player.getCurrentPosition());
        long duration = player.getDuration();
        if (duration > 0 && !dragging) {
            seekBar.setProgress((int) Math.min(1000, position * 1000 / duration));
        }
        timeLabel.setText(format(position / 1000) + "  ·  " + (duration > 0 ? format(duration / 1000) : "--:--"));
        updateSkipButton(position / 1000, duration / 1000);
    }

    private String format(long totalSeconds) {
        long minutes = totalSeconds / 60;
        long seconds = totalSeconds % 60;
        String hours = minutes >= 60 ? String.valueOf(minutes / 60) + ":" : "";
        long restMinutes = minutes >= 60 ? minutes % 60 : minutes;
        return hours + String.format(Locale.ROOT, "%02d:%02d", restMinutes, seconds);
    }

    private void updateSkipButton(long positionSeconds, long durationSeconds) {
        if (skipOpening == null) return;
        boolean intervalValid = canSeekVod() && durationSeconds > 0 && openingStart >= 0 && openingStop > openingStart
                && openingStop <= durationSeconds;
        boolean inOpening = intervalValid && positionSeconds >= openingStart
                && positionSeconds < openingStop;
        skipOpening.setVisibility(inOpening ? View.VISIBLE : View.GONE);
    }

    // ---------- Скачивание (1.9.0) ----------
    private void downloadCurrent() {
        if (player == null || downloadButton == null) return;
        final String url = qualityUrls.get(Math.max(0, Math.min(qualityIndex, qualityUrls.size() - 1)));
        final String label = (title == null || title.isEmpty() ? "Серия" : title) + (qualityLabels.size() > qualityIndex && qualityLabels.get(qualityIndex) != null ? " (" + qualityLabels.get(qualityIndex) + ")" : "");
        downloadButton.setText("…");
        Toast.makeText(this, "Скачивание началось", Toast.LENGTH_SHORT).show();
        new Thread(() -> {
            try {
                String playlist = httpGetText(url);
                java.util.List<String> segments = new java.util.ArrayList<>();
                String base = url.substring(0, url.lastIndexOf('/') + 1);
                for (String line : playlist.split("\r?\n")) {
                    String value = line.trim();
                    if (value.isEmpty() || value.startsWith("#")) continue;
                    segments.add(resolveUrl(base, value));
                }
                if (segments.isEmpty()) throw new Exception("в плейлисте нет сегментов");
                File dir = new File(getExternalFilesDir(Environment.DIRECTORY_MOVIES), "Tsuzuki");
                if (!dir.exists()) dir.mkdirs();
                File out = new File(dir, safeName(label) + ".ts");
                long bytes = 0;
                try (FileOutputStream fos = new FileOutputStream(out)) {
                    for (int i = 0; i < segments.size(); i++) {
                        byte[] chunk = httpGetBytes(segments.get(i));
                        fos.write(chunk);
                        bytes += chunk.length;
                        final int percent = (int) Math.round((i + 1) * 100.0 / segments.size());
                        if (i % 5 == 0 || i + 1 == segments.size()) {
                            runOnUiThread(() -> downloadButton.setText(percent + "%"));
                        }
                    }
                }
                final long totalBytes = bytes;
                MediaScannerConnection.scanFile(this, new String[]{out.getAbsolutePath()}, new String[]{"video/mp2t"}, null);
                runOnUiThread(() -> {
                    downloadButton.setText("⤓");
                    Toast.makeText(this, "Скачано: " + out.getAbsolutePath() + " (" + Math.round(totalBytes / 1048576) + " МБ)", Toast.LENGTH_LONG).show();
                });
            } catch (Exception error) {
                runOnUiThread(() -> {
                    downloadButton.setText("⤓");
                    Toast.makeText(this, "Не удалось скачать: " + error.getMessage(), Toast.LENGTH_LONG).show();
                });
            }
        }).start();
    }

    private String httpGetText(String url) throws Exception {
        HttpURLConnection connection = (HttpURLConnection) new URL(url).openConnection();
        try {
            connection.setConnectTimeout(15000);
            connection.setReadTimeout(30000);
            connection.setRequestProperty("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36");
            connection.setRequestProperty("Referer", "https://kodikplayer.com/");
            if (connection.getResponseCode() >= 400) throw new Exception("HTTP " + connection.getResponseCode());
            InputStream in = connection.getInputStream();
            ByteArrayOutputStream buffer = new ByteArrayOutputStream();
            byte[] chunk = new byte[16384];
            int read;
            while ((read = in.read(chunk)) > 0) buffer.write(chunk, 0, read);
            return new String(buffer.toByteArray(), StandardCharsets.UTF_8);
        } finally {
            connection.disconnect();
        }
    }

    private byte[] httpGetBytes(String url) throws Exception {
        HttpURLConnection connection = (HttpURLConnection) new URL(url).openConnection();
        try {
            connection.setConnectTimeout(15000);
            connection.setReadTimeout(60000);
            connection.setRequestProperty("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36");
            connection.setRequestProperty("Referer", "https://kodikplayer.com/");
            if (connection.getResponseCode() >= 400) throw new Exception("HTTP " + connection.getResponseCode());
            InputStream in = connection.getInputStream();
            ByteArrayOutputStream buffer = new ByteArrayOutputStream();
            byte[] chunk = new byte[16384];
            int read;
            while ((read = in.read(chunk)) > 0) buffer.write(chunk, 0, read);
            return buffer.toByteArray();
        } finally {
            connection.disconnect();
        }
    }

    private String resolveUrl(String base, String value) {
        try {
            return new URL(new URL(base), value).toString();
        } catch (Exception error) {
            return value;
        }
    }

    private String safeName(String value) {
        return value.replaceAll("[\\/:*?\"<>|]+", " ").replaceAll("\\s+", " ").trim();
    }

    // ---------- Управление ----------
    private void togglePlay() {
        if (player == null) return;
        if (player.isPlaying()) {
            player.pause();
            handler.removeCallbacks(hideOverlayTask);
            setOverlayVisible(true);
        } else {
            player.play();
            scheduleHide();
        }
        updatePlayButton();
    }

    private boolean canSeekVod() {
        return player != null && player.isCurrentMediaItemSeekable() && !player.isCurrentMediaItemLive() && player.getDuration() > 0;
    }

    private void seekBy(long deltaMs) {
        if (!canSeekVod()) return;
        long target = Math.max(0, player.getCurrentPosition() + deltaMs);
        long duration = player.getDuration();
        player.seekTo(duration > 0 ? Math.min(duration, target) : target);
        showOverlayTemporarily();
    }

    private void skipOpening() {
        if (!canSeekVod() || openingStart < 0 || openingStop <= openingStart) return;
        long durationMs = player.getDuration();
        long positionMs = player.getCurrentPosition();
        if (durationMs <= 0 || openingStop * 1000L > durationMs ||
                positionMs < openingStart * 1000L || positionMs >= openingStop * 1000L) return;
        player.seekTo(Math.min(durationMs, openingStop * 1000L));
        showOverlayTemporarily();
    }

    private void cycleSpeed() {
        if (player == null) return;
        float speed = player.getPlaybackParameters().speed;
        float next;
        if (speed < 0.9f) next = 1f;
        else if (speed < 1.1f) next = 1.25f;
        else if (speed < 1.3f) next = 1.5f;
        else if (speed < 1.6f) next = 2f;
        else next = 0.75f;
        player.setPlaybackSpeed(next);
        speedButton.setText(next == Math.round(next) ? ((int) next) + "×" : next + "×");
        showOverlayTemporarily();
    }

    private void cycleQuality() {
        if (player == null || qualityUrls.size() < 2) return;
        long position = player.getCurrentPosition();
        boolean playing = player.getPlayWhenReady();
        playbackError = false;
        qualityIndex = (qualityIndex + 1) % qualityUrls.size();
        qualityButton.setText(qualityLabels.get(qualityIndex));
        player.setMediaItem(MediaItem.fromUri(qualityUrls.get(qualityIndex)));
        player.prepare();
        player.seekTo(position);
        if (playing) player.play();
        Toast.makeText(this, "Качество: " + qualityLabels.get(qualityIndex), Toast.LENGTH_SHORT).show();
        showOverlayTemporarily();
    }

    private void readQualities(String json) {
        if (json == null || json.trim().isEmpty()) return;
        try {
            JSONArray rows = new JSONArray(json);
            for (int i = 0; i < rows.length(); i++) {
                JSONObject row = rows.getJSONObject(i);
                String label = row.optString("label", "HD");
                String link = row.optString("url", "");
                if (!link.isEmpty()) {
                    qualityLabels.add(label);
                    qualityUrls.add(link);
                }
            }
        } catch (Exception ignored) { }
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }

    private TextView makeButton(String text, int widthPx, View.OnClickListener action) {
        TextView view = new TextView(this);
        view.setText(text);
        view.setMinHeight(dp(46));
        view.setMinWidth(dp(46));
        view.setSingleLine(true);
        view.setFocusable(true);
        view.setOnFocusChangeListener((v, focused) -> {
            if (focused) {
                view.setBackgroundColor(0xFF74E3CA);
                view.setTextColor(0xFF091515);
                scheduleHide();
            } else {
                view.setBackgroundResource(R.drawable.direct_control_bg);
                view.setTextColor(0xFFFFFFFF);
            }
        });
        view.setTextColor(0xFFFFFFFF);
        view.setTextSize(14);
        view.setGravity(Gravity.CENTER);
        view.setPadding(dp(14), dp(10), dp(14), dp(10));
        view.setBackgroundResource(R.drawable.direct_control_bg);
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(
                widthPx > 0 ? widthPx : LinearLayout.LayoutParams.WRAP_CONTENT,
                LinearLayout.LayoutParams.WRAP_CONTENT);
        params.setMargins(dp(4), 0, dp(4), 0);
        view.setLayoutParams(params);
        view.setOnClickListener(v -> {
            action.onClick(v);
            showOverlayTemporarily();
        });
        return view;
    }

    private void hideSystemBars() {
        getWindow().getDecorView().setSystemUiVisibility(
                View.SYSTEM_UI_FLAG_FULLSCREEN
                        | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                        | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                        | View.SYSTEM_UI_FLAG_LAYOUT_STABLE);
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus && !windowUiHidden()) hideSystemBars();
    }

    @Override
    public boolean onKeyDown(int keyCode, KeyEvent event) {
        if (keyCode == KeyEvent.KEYCODE_BACK) {
            finish();
            return true;
        }
        if (keyCode == KeyEvent.KEYCODE_DPAD_UP || keyCode == KeyEvent.KEYCODE_DPAD_DOWN) {
            showOverlayTemporarily();
            if (keyCode == KeyEvent.KEYCODE_DPAD_DOWN) speedButton.requestFocus();
            else playButton.requestFocus();
            return true;
        }
        if (keyCode == KeyEvent.KEYCODE_DPAD_CENTER || keyCode == KeyEvent.KEYCODE_ENTER) {
            togglePlay();
            return true;
        }
        if (keyCode == KeyEvent.KEYCODE_DPAD_LEFT || keyCode == KeyEvent.KEYCODE_DPAD_RIGHT) {
            if (!canSeekVod()) return super.onKeyDown(keyCode,event);
            View focus = getCurrentFocus();
            // With a visible menu, buttons and the scrubber keep their own D-pad input.
            if (overlay.getVisibility() == View.VISIBLE && focus != null && focus != playButton && focus != playerView) return super.onKeyDown(keyCode,event);
            if (event.getRepeatCount() == 0) seekBy(keyCode == KeyEvent.KEYCODE_DPAD_LEFT ? -10_000 : 10_000);
            return true;
        }
        if (keyCode == KeyEvent.KEYCODE_MENU) {
            toggleOverlay();
            return true;
        }
        return super.onKeyDown(keyCode, event);
    }

    private void rememberPlaybackResult() {
        if (player != null) {
            setResult(RESULT_OK, new android.content.Intent()
                    .putExtra("position", player.getCurrentPosition())
                    .putExtra("duration", player.getDuration())
                    .putExtra("error", playbackError));
        }
    }

    @Override
    public void finish() {
        rememberPlaybackResult();
        super.finish();
    }

    @Override
    protected void onSaveInstanceState(Bundle state) {
        if (player != null) {
            state.putLong("position", player.getCurrentPosition());
            state.putInt("quality",qualityIndex);
            state.putBoolean("playing", !windowUiHidden() && !stopped && player.getPlayWhenReady());
        }
        PlaybackOrientation.save(this, state);
        super.onSaveInstanceState(state);
    }

    @Override
    protected void onStart() {
        super.onStart();
        if (player != null) handler.post(ticker);
    }

    @Override
    protected void onResume() {
        super.onResume();
        stopped = false;
        updateWindowButton(); // Respect changes in Android settings when returning to the player.
    }

    @Override
    protected void onStop() {
        stopped = true;
        handler.removeCallbacks(ticker);
        handler.removeCallbacks(singleTap);
        handler.removeCallbacks(hideOverlayTask);
        enteringWindow = false;
        rememberPlaybackResult();
        super.onStop();
        if (player != null) player.pause();
    }

    @Override
    protected void onDestroy() {
        handler.removeCallbacksAndMessages(null);
        if (player != null) player.release();
        super.onDestroy();
    }
}
