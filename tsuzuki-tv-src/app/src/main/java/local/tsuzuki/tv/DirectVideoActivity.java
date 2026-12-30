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
    private TextView downloadButton;
    private TextView timeLabel;
    private SeekBar seekBar;

    private final List<String> qualityLabels = new ArrayList<>();
    private final List<String> qualityUrls = new ArrayList<>();
    private int qualityIndex = 0;

    private JSONArray cueRows;
    private NativeOpeningAssist runtimeIntro;
    private long introUndo=-1,introUndoUntil;
    private long observedDuration=-1, opA=-1, opB=-1;
    private String title = "";
    private boolean dragging = false;
    private boolean playbackError;
    private final Runnable singleTap = this::toggleOverlay;

    private final Handler handler = new Handler(Looper.getMainLooper());
    private final Runnable ticker = new Runnable() {
        @Override
        public void run() {
            updateProgress();
            refreshUpscale();
            handler.postDelayed(this, 500);
        }
    };
    private final Runnable hideOverlayTask = () -> {
        if (player != null && player.isPlaying() && !this.compareEnabled) setOverlayVisible(false);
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
        else if(player!=null)togglePlay();
        showOverlayTemporarily();
    }

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        hideSystemBars();

        String url = getIntent().getStringExtra("url");
        if (!PlayerSourceChoice.isHttps(url)) {
            finish();
            return;
        }
        title = getIntent().getStringExtra("title");
        try{cueRows=new JSONArray(getIntent().getStringExtra("cues"));}catch(Exception ignored){cueRows=null;}
        readQualities(getIntent().getStringExtra("qualities"));
        qualityIndex=PlayerSourceChoice.initial(url,qualityUrls,qualityLabels,state==null?-1:state.getInt("quality",-1));
        int startIndex = qualityIndex;
        android.app.ActivityManager am = (android.app.ActivityManager)getSystemService(ACTIVITY_SERVICE);
        upscaleCapable = android.os.Build.VERSION.SDK_INT >= 26 && am != null
                && !am.isLowRamDevice() && am.getDeviceConfigurationInfo() != null
                && am.getDeviceConfigurationInfo().reqGlEsVersion >= 0x30000;
        upscaleMode = UpscaleBudget.sanitize(state!=null && state.containsKey("pictureMode") ? state.getInt("pictureMode") :
                launchPicture>=0 ? launchPicture : getSharedPreferences("video-display", MODE_PRIVATE).getInt("upscale-mode",0));
        player = createVideoPlayer();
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

        runtimeIntro=new NativeOpeningAssist(cueRows);
        buildOverlay(root);
        bindGestures();
        playerView.setPlayer(player);
        player.setMediaItem(MediaItem.fromUri(qualityUrls.get(startIndex)));
        long resume = state != null ? state.getLong("position", 0) : getIntent().getLongExtra("position", 0);
        if (resume > 0) player.seekTo(resume);
        playbackListener = new Player.Listener() {
            @Override
            public void onPlaybackStateChanged(int playbackState) {
                updatePlayButton();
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
            public void onRenderedFirstFrame() {
                upscaleFrameShown = upscaleWidth > 0; updateUpscaleLabel();
            }

            @Override
            public void onPlayerError(PlaybackException error) {
                if (recoverUpscaleError(error)) return;
                playbackError = true;
                Toast.makeText(DirectVideoActivity.this, "Не удалось воспроизвести: " + error.getMessage(), Toast.LENGTH_LONG).show();
            }
        };
        player.addListener(playbackListener);
        player.prepare();
        if(state!=null){
            float speed=state.getFloat("speed",1f);
            if(speed>=.5f&&speed<=2f){player.setPlaybackSpeed(speed);speedButton.setText(speed==1f?"1×":String.valueOf(speed)+"×");}
        }
        if (state == null || state.getBoolean("playing",true)) player.play();
        showOverlayTemporarily();
        handler.post(ticker);
    }

    // The feature never changes stream quality, asks for another source, or samples an iframe.
    // The initial player always uses the stock decoder. Only clear SDR VOD with observed
    // input dimensions and an actual larger viewport is promoted to the effect pipeline.
    private int upscaleMode, appliedMode, upscaleTier, appliedTier, upscaleWidth, upscaleHeight, renderSample = -1, dropSample;
    private AnimeReconstructionEffect.Controls compareState = new AnimeReconstructionEffect.Controls();
    private boolean compareEnabled;
    private TextView compareButton;
    private LinearLayout compareRow;
    private SeekBar compareSeek;
    private TextView compareTitle;
    private long nextBudgetCheck;
    private boolean upscaleBlocked, upscaleCapable, upscaleFrameShown;
    private long coolUntil;
    private TextView upscaleButton;
    private Player.Listener playbackListener;

    private void updateUpscaleLabel() {
        if (upscaleButton == null) return;
        String suffix = UpscaleBudget.label(upscaleMode);
        boolean active = upscaleFrameShown && upscaleWidth > 0 && compareState.rendered && !compareState.bypass && upscaleMode == appliedMode && upscaleMode != 0;
        if (upscaleMode != 0) suffix += active && (!compareEnabled || compareState.split<100)
                ? (player!=null && player.getVideoFormat()!=null && upscaleHeight<=player.getVideoFormat().height
                    ? " · улучшение без увеличения" : " · до " + upscaleHeight + "p") : " · оригинал";
        if (!("Апскейл · " + suffix).contentEquals(upscaleButton.getText()))
            upscaleButton.setText("Апскейл · " + suffix);
        upscaleButton.setContentDescription("Апскейл: " + suffix + (upscaleWidth > 0
                && active ? ", обработка до " + upscaleWidth + " на " + upscaleHeight : ", исходное видео"));
        if (compareButton != null) {
            compareButton.setVisibility(active ? View.VISIBLE : View.GONE);
            String toggleText=compareEnabled ? "A/B ✓" : "A/B";
            if (!toggleText.contentEquals(compareButton.getText())) compareButton.setText(toggleText);
            compareButton.setContentDescription(compareEnabled ? "Выключить сравнение" : "Сравнить оригинал и обработку");
            compareRow.setVisibility(active && compareEnabled ? View.VISIBLE : View.GONE);
            if (compareEnabled) {
                String comparisonLabel = player != null && !player.isPlaying()
                    ? "Оригинал ↔ Обработка · со следующего кадра"
                    : "Оригинал " + compareState.split + "% ↔ Обработка";
                if (!comparisonLabel.contentEquals(compareTitle.getText())) compareTitle.setText(comparisonLabel);
            }
        }
    }

    private void resetComparison(boolean bypass) {
        compareEnabled=false;
        compareState.split=0;
        compareState.bypass=bypass;
        if (compareSeek != null) compareSeek.setProgress(50);
        updateUpscaleLabel();
    }

    private void toggleComparison() {
        if (upscaleWidth<=0 || !compareState.rendered || compareState.bypass) return;
        compareEnabled=!compareEnabled;
        compareState.split=compareEnabled?50:0;
        if (compareSeek != null) compareSeek.setProgress(50);
        updateUpscaleLabel();
        showOverlayTemporarily();
    }

    private void buildCompareControls(LinearLayout controls,LinearLayout bottomPanel) {
        compareButton=makeButton("A/B",-1,v -> toggleComparison());
        compareButton.setVisibility(View.GONE);
        controls.addView(compareButton);
        compareRow=new LinearLayout(this);
        compareRow.setOrientation(LinearLayout.VERTICAL);
        compareRow.setVisibility(View.GONE);
        compareTitle=new TextView(this);
        compareTitle.setTextColor(0xFFE9ECF2);
        compareTitle.setTextSize(12);
        compareRow.addView(compareTitle);
        compareSeek=new SeekBar(this);
        compareSeek.setMax(100);
        compareSeek.setKeyProgressIncrement(5);
        compareSeek.setFocusable(true);
        compareSeek.setProgress(50);
        compareSeek.setContentDescription("Доля исходного изображения слева");
        compareSeek.setProgressTintList(android.content.res.ColorStateList.valueOf(0xFFBFA6FF));
        compareSeek.setThumbTintList(android.content.res.ColorStateList.valueOf(0xFFBFA6FF));
        compareSeek.setOnSeekBarChangeListener(new SeekBar.OnSeekBarChangeListener() {
            @Override public void onProgressChanged(SeekBar bar,int progress,boolean user) {
                if (user && compareEnabled) {
                    compareState.split=progress;
                    updateUpscaleLabel(); scheduleHide();
                }
            }
            @Override public void onStartTrackingTouch(SeekBar bar) { handler.removeCallbacks(hideOverlayTask); }
            @Override public void onStopTrackingTouch(SeekBar bar) { scheduleHide(); }
        });
        compareRow.addView(compareSeek,new LinearLayout.LayoutParams(-1,dp(36)));
        bottomPanel.addView(compareRow);
    }

    private void setUpscaleMode(int chosen) {
        upscaleMode = UpscaleBudget.sanitize(chosen);
        upscaleBlocked = false;
        upscaleTier=0;
        renderSample=-1;
        resetComparison(upscaleMode==0);
        PictureChoiceSync.changed(this,upscaleMode);
        nextBudgetCheck = 0;
        refreshUpscale();
        updateUpscaleLabel();
    }

    private void refreshUpscale() {
        if (player == null || playerView == null || isFinishing() || isDestroyed() || !playerView.isShown()) return;
        updateUpscaleLabel();
        long now = android.os.SystemClock.elapsedRealtime();
        if (now < nextBudgetCheck || (upscaleMode == 0 && upscaleWidth == 0)) return;
        nextBudgetCheck = now + 1250;
        if (player.getPlaybackState() != Player.STATE_READY || player.getCurrentMediaItem() == null) return;
        androidx.media3.common.Format f = player.getVideoFormat();
        if (f == null) return;
        boolean pip = android.os.Build.VERSION.SDK_INT >= 24 && isInPictureInPictureMode();
        if (pip) { resetComparison(true); return; }
        if (!hasWindowFocus()) return;
        compareState.bypass=false;
        android.os.PowerManager pm = (android.os.PowerManager)getSystemService(POWER_SERVICE);
        boolean conserve = pm != null && (pm.isPowerSaveMode() || (android.os.Build.VERSION.SDK_INT >= 29
                && pm.getCurrentThermalStatus() >= android.os.PowerManager.THERMAL_STATUS_MODERATE));
        if (conserve) coolUntil=now+30000;
        boolean safe = upscaleCapable && now >= coolUntil && !conserve && !upscaleBlocked && f.drmInitData == null
                && f.cryptoType == androidx.media3.common.C.CRYPTO_TYPE_NONE && f.rotationDegrees == 0
                && Math.abs(f.pixelWidthHeightRatio-1.0f) < .001f
                && !androidx.media3.common.ColorInfo.isTransferHdr(f.colorInfo)
                && !player.isCurrentMediaItemLive() && player.isCurrentMediaItemSeekable();
        if (safe && upscaleWidth > 0) {
            androidx.media3.exoplayer.DecoderCounters c = player.getVideoDecoderCounters();
            if (c != null) {
                c.ensureUpdated();
                int rendered = c.renderedOutputBufferCount, dropped = c.droppedBufferCount;
                if (renderSample < 0 || rendered < renderSample || dropped < dropSample) {
                    renderSample = rendered; dropSample = dropped;
                } else if (rendered-renderSample + dropped-dropSample >= 60) {
                    if (UpscaleBudget.overloaded(rendered-renderSample,dropped-dropSample)) {
                        if (upscaleTier<2) upscaleTier++;
                        else { safe=false; upscaleBlocked=true; }
                        renderSample=-1;
                        resetComparison(false);
                        Toast.makeText(this,safe ? "Апскейл: снижаем нагрузку" : "Апскейл отключён, чтобы сохранить плавность",Toast.LENGTH_SHORT).show();
                    }
                    renderSample = rendered; dropSample = dropped;
                }
            }
        }
        int width = UpscaleBudget.target(upscaleMode,f.width,f.height,playerView.getWidth(),playerView.getHeight(),safe,upscaleTier);
        // High frame rates get a lower budget before a dropped-frame window is observed.
        if (safe && upscaleTier == 0 && f.frameRate > 40f) {
            upscaleTier=1;
            width=UpscaleBudget.target(upscaleMode,f.width,f.height,playerView.getWidth(),playerView.getHeight(),true,upscaleTier);
        }
        if (width==0 && upscaleWidth>0) {
            resetComparison(true);
        }
        int height = width == 0 ? 0 : Math.max(1,(int)Math.round((double)width*f.height/f.width));
        if (width == upscaleWidth && height == upscaleHeight
                && (width==0 || (appliedMode==upscaleMode && appliedTier==upscaleTier))) return;
        if (width > 0 && upscaleWidth > 0) {
            try {
                player.setVideoEffects(java.util.Collections.singletonList(newReconstructionEffect(width,height)));
                upscaleWidth=width; upscaleHeight=height; updateUpscaleLabel(); return;
            } catch (RuntimeException unavailable) { upscaleBlocked=true; width=height=0; }
        }
        switchVideoPipeline(width,height);
    }

    // Media3 1.5 requires setVideoEffects BEFORE prepare. Rebuild only when switching
    // between its GL graph and normal output. Off never allocates a processing graph.
    private AnimeReconstructionEffect newReconstructionEffect(int width,int height) {
        AnimeReconstructionEffect.Controls nextState=new AnimeReconstructionEffect.Controls();
        nextState.split=compareEnabled?compareState.split:0;
        compareState=nextState;
        appliedMode=upscaleMode; appliedTier=upscaleTier;
        renderSample=-1;
        return new AnimeReconstructionEffect(width,height,appliedMode,appliedTier,nextState);
    }

    private void switchVideoPipeline(int width, int height) {
        switchVideoPipeline(width,height,null);
    }

    private void switchVideoPipeline(int width, int height, MediaItem replacement) {
        ExoPlayer old = player;
        if (old == null || old.getCurrentMediaItem() == null) return;
        MediaItem item = replacement != null ? replacement : old.getCurrentMediaItem();
        long position = Math.max(0,old.getCurrentPosition());
        boolean play = old.getPlayWhenReady() && old.getPlaybackState() != Player.STATE_ENDED;
        androidx.media3.common.PlaybackParameters speed = old.getPlaybackParameters();
        androidx.media3.common.TrackSelectionParameters tracks = old.getTrackSelectionParameters();
        float volume = old.getVolume();
        old.removeListener(playbackListener);
        playerView.setPlayer(null);
        old.release();
        upscaleWidth=width; upscaleHeight=height; renderSample=-1; upscaleFrameShown=false;
        resetComparison(width==0);
        ExoPlayer next = createVideoPlayer();
        if (width > 0) {
            try {
                next.setVideoEffects(java.util.Collections.singletonList(newReconstructionEffect(width,height)));
            } catch (RuntimeException unavailable) {
                next.release();
                next = createVideoPlayer();
                upscaleBlocked=true; upscaleWidth=upscaleHeight=0; resetComparison(true);
            }
        }
        player=next;
        playerView.setPlayer(next);
        next.addListener(playbackListener);
        next.setTrackSelectionParameters(tracks);
        next.setVolume(volume);
        next.setPlaybackParameters(speed);
        next.setMediaItem(item,position);
        next.setPlayWhenReady(play);
        next.prepare();
        updateUpscaleLabel();
    }

    private boolean recoverUpscaleError(PlaybackException error) {
        // Decoder/GL errors only: don't mask provider, authentication, or network errors.
        boolean gpuError = error.errorCode == PlaybackException.ERROR_CODE_VIDEO_FRAME_PROCESSOR_INIT_FAILED
                || error.errorCode == PlaybackException.ERROR_CODE_VIDEO_FRAME_PROCESSING_FAILED;
        if (upscaleWidth == 0 || (!gpuError && (error.errorCode < 4000 || error.errorCode >= 5000))) return false;
        final ExoPlayer failed = player;
        upscaleBlocked = true;
        resetComparison(true);
        handler.post(() -> {
            if (player != failed || isFinishing() || isDestroyed()) return;
            switchVideoPipeline(0,0);
            Toast.makeText(this,"Апскейл недоступен. Включено исходное видео.",Toast.LENGTH_SHORT).show();
        });
        return true;
    }

    private ExoPlayer createVideoPlayer() {
        ExoPlayer created = new ExoPlayer.Builder(this).build();

        return created;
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
        upscaleButton = makeButton("Апскейл",-1,v -> setUpscaleMode((upscaleMode+1)%4));
        if (upscaleCapable) { controls.addView(upscaleButton); buildCompareControls(controls,bottomPanel); updateUpscaleLabel(); }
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
        if (player != null && player.isPlaying()) handler.postDelayed(hideOverlayTask, HIDE_DELAY_MS);
    }

    private void updatePlayButton() {
        boolean playing = player != null && player.getPlayWhenReady() && player.getPlaybackState()!=Player.STATE_ENDED;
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

    private static long cueValue(JSONObject row,String key){
        Object o=row.opt(key);if(!(o instanceof Number))return -1;
        double n=((Number)o).doubleValue();return n>=0 && n<=86400000 && n==Math.floor(n)?(long)n:-1;
    }
    private long openingTarget(){
        if(!canSeekVod())return -1;
        long d=player.getDuration(),time=player.getCurrentPosition();
        if(d<=0)return -1;
        if(observedDuration!=d){
            observedDuration=d;opA=opB=-1;boolean conflict=false;
            if(cueRows!=null)for(int i=0;i<Math.min(65,cueRows.length());i++){
                JSONObject row=cueRows.optJSONObject(i);if(row==null)continue;
                long runtime=cueValue(row,"durationMs"), a=cueValue(row,"openStartMs"), b=cueValue(row,"openEndMs");
                if(runtime<=0 || Math.abs(d-runtime)>1000)continue;
                conflict|=row.optBoolean("ambiguousOpen");
                if(a<0 || b<=a || b>d)continue;
                if(opA>=0 && (opA!=a||opB!=b))conflict=true;
                opA=a;opB=b;
            }
            if(conflict)opA=opB=-1;
        }
        return opA>=0 && time>=opA && time<opB?opB:-1;
    }
    private long sourceIntro(long p,long d) {
        // This interval came with this very AniLiberty episode, not another dub.
        long a=getIntent().getIntExtra("openingStart",0)*1000L,b=getIntent().getIntExtra("openingStop",0)*1000L;
        return canSeekVod() && a>=0 && b>a && b<=d && p>=a && p<b ? b : -1;
    }
    private long exactIntro(long p,long d) {
        long trusted=sourceIntro(p,d);return trusted>=0?trusted:openingTarget();
    }
    private void updateSkipButton(long positionSeconds,long durationSeconds) {
        if(skipOpening==null||player==null)return;
        boolean usable=canSeekVod();long p=player.getCurrentPosition(),d=player.getDuration();
        if(usable && runtimeIntro!=null)runtimeIntro.request(d,rows->{if(isFinishing()||isDestroyed()||player==null||Math.abs(player.getDuration()-d)>1000)return;cueRows=rows;observedDuration=-1;updateProgress();});
        long exact=usable?exactIntro(p,d):-1, near=usable?NativeOpeningAssist.near(cueRows,d,p):-1;
        boolean undo=introUndo>=0 && android.os.SystemClock.elapsedRealtime()<introUndoUntil;
        String text=undo?"↶ Вернуться":exact>=0?"Пропустить опенинг":near>=0?"До ≈ "+format(near/1000):"Опенинг…";
        if(!text.contentEquals(skipOpening.getText()))skipOpening.setText(text);
        skipOpening.setVisibility(usable && (exact>=0 || overlay.getVisibility()==View.VISIBLE) ? View.VISIBLE : View.GONE);
    }

    // ---------- Скачивание (1.9.0) ----------
    private void downloadCurrent() {
        if(player==null||downloadButton==null||!downloadButton.isEnabled()||qualityUrls.isEmpty())return;
        final int index=Math.max(0,Math.min(qualityIndex,qualityUrls.size()-1));
        final String link=qualityUrls.get(index), quality=index<qualityLabels.size()?qualityLabels.get(index):"";
        String number=quality==null?"":quality.replaceAll("[^0-9]","");
        final int height=number.matches("[0-9]{1,4}")?Integer.parseInt(number):720;
        final String label=(title==null||title.isEmpty()?"Серия":title)+(quality==null||quality.isEmpty()?"":" ("+quality+")");
        downloadButton.setEnabled(false);downloadButton.setText("…");
        Toast.makeText(this,"Скачивание началось",Toast.LENGTH_SHORT).show();
        new Thread(()->{
            String message;
            try{
                SaveEpisode.Result out=SaveEpisode.toDownloads(getApplicationContext(),link,label,height,(done,total)->{
                    if(done%5==0||done==total)runOnUiThread(()->{if(!isDestroyed())downloadButton.setText((done*100/total)+"%");});
                });
                message="Серия сохранена: "+out.path;
            }catch(Exception e){message="Не удалось скачать: "+e.getMessage();}
            final String result=message;
            runOnUiThread(()->{if(isDestroyed())return;downloadButton.setEnabled(true);downloadButton.setText("Скачать");Toast.makeText(this,result,Toast.LENGTH_LONG).show();});
        },"tsuzuki-save-episode").start();
    }

    // ---------- Управление ----------
    private void togglePlay() {
        if (player == null) return;
        if(player.getPlaybackState()==Player.STATE_ENDED){player.seekTo(0);player.play();showOverlayTemporarily();updatePlayButton();return;}
        if (player.getPlayWhenReady()) {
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

    private void introSeek(long target) {
        if(!canSeekVod() || target<=player.getCurrentPosition() || target>player.getDuration())return;
        introUndo=player.getCurrentPosition();introUndoUntil=android.os.SystemClock.elapsedRealtime()+10000;
        player.seekTo(target);showOverlayTemporarily();updateProgress();
    }
    private void skipOpening() {
        if(!canSeekVod())return;
        long d=player.getDuration(),p=player.getCurrentPosition();
        if(introUndo>=0 && android.os.SystemClock.elapsedRealtime()<introUndoUntil){player.seekTo(Math.min(d,introUndo));introUndo=-1;updateProgress();return;}
        long exact=exactIntro(p,d);
        if(exact>=0){introSeek(exact);return;}
        final long near=NativeOpeningAssist.near(cueRows,d,p);
        String[] names=near>=0 ? new String[]{"До ≈ "+format(near/1000),"+30 с","+60 с","+90 с"} : new String[]{"+30 с","+60 с","+90 с"};
        String title=near>=0 ? "Опенинг · близкая версия" : "Нет метки · перемотать вперёд";
        new android.app.AlertDialog.Builder(this,android.R.style.Theme_Material_Dialog_Alert).setTitle(title).setNegativeButton("Закрыть",null).setItems(names,(dialog,i)->{
            if(!canSeekVod() || player.getDuration()!=d)return;
            if(near>=0 && i==0){if(NativeOpeningAssist.near(cueRows,d,player.getCurrentPosition())==near)introSeek(near);return;}
            int n=i-(near>=0?1:0);if(n>=0 && n<3)introSeek(Math.min(d,player.getCurrentPosition()+30000L*(n+1)));
        }).show();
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
        MediaItem item = MediaItem.fromUri(qualityUrls.get(qualityIndex));
        if (upscaleWidth > 0) switchVideoPipeline(0,0,item);
        else {
            player.setMediaItem(item,position);
            player.prepare();
            player.setPlayWhenReady(playing);
        }
        Toast.makeText(this, "Качество: " + qualityLabels.get(qualityIndex), Toast.LENGTH_SHORT).show();
        showOverlayTemporarily();
    }

    private int launchPicture = -1;
    private void readQualities(String json) {
        if (json == null || json.trim().isEmpty()) return;
        try {
            JSONArray rows;
            if(json.trim().startsWith("{")) {
                JSONObject sourceOptions=new JSONObject(json);
                int choice=sourceOptions.optInt("pictureMode",-1);
                if(choice>=0 && choice<=3)launchPicture=choice;
                rows=sourceOptions.optJSONArray("qualities");if(rows==null)return;
            }else rows=new JSONArray(json);
            for (int i = 0; i < Math.min(rows.length(),32); i++) {
                JSONObject row = rows.optJSONObject(i);if(row==null)continue;
                String label = row.optString("label", "HD");
                String link = row.optString("url", "");
                if (PlayerSourceChoice.isHttps(link)&&!qualityUrls.contains(link)) {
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
        if (hasFocus) hideSystemBars();
    }

    @Override
    public boolean onKeyDown(int keyCode, KeyEvent event) {
        if (keyCode == KeyEvent.KEYCODE_BACK) {
            finish();
            return true;
        }
        if (keyCode == KeyEvent.KEYCODE_DPAD_UP || keyCode == KeyEvent.KEYCODE_DPAD_DOWN) {
            showOverlayTemporarily();
            if (compareEnabled && compareSeek!=null && getCurrentFocus()!=compareSeek
                    && keyCode==KeyEvent.KEYCODE_DPAD_UP) {
                compareSeek.requestFocus();
                return true;
            }
            if (keyCode == KeyEvent.KEYCODE_DPAD_DOWN) speedButton.requestFocus();
            else playButton.requestFocus();
            return true;
        }
        if (keyCode == KeyEvent.KEYCODE_DPAD_CENTER || keyCode == KeyEvent.KEYCODE_ENTER) {
            // Focusable comparison controls usually consume this first; keep fallback
            // dispatch out of the media playback toggle.
            if (overlay.getVisibility()==View.VISIBLE && getCurrentFocus()==compareButton) {
                if (event.getRepeatCount()==0) compareButton.performClick();
                return true;
            }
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

    @Override
    public void finish() {
        if (player != null) {
            setResult(RESULT_OK, new android.content.Intent()
                    .putExtra("position", player.getCurrentPosition())
                    .putExtra("duration", player.getDuration())
                    .putExtra("qualityLabel",qualityIndex>=0&&qualityIndex<qualityLabels.size()?qualityLabels.get(qualityIndex):"")
                    .putExtra("error", playbackError));
        }
        super.finish();
    }

    @Override
    protected void onSaveInstanceState(Bundle state) {
        state.putInt("pictureMode",upscaleMode);
        if (player != null) {
            state.putLong("position", player.getCurrentPosition());
            state.putInt("quality",qualityIndex);
            state.putFloat("speed",player.getPlaybackParameters().speed);
            state.putBoolean("playing",player.getPlayWhenReady());
        }
        super.onSaveInstanceState(state);
    }

    @Override
    protected void onStop() {
        super.onStop();
        resetComparison(true);
        if (player != null) player.pause();
    }

    @Override
    protected void onDestroy() {
        handler.removeCallbacksAndMessages(null);
        if (player != null) player.release();
        if(runtimeIntro!=null)runtimeIntro.stop();
        super.onDestroy();
    }
}
