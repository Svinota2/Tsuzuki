package local.tsuzuki.tv;

// ============================================================
//  ПРЯМОЙ ПЛЕЕР: MP4/HLS (1.7.0, переработан в 1.8.6).
//  Свой оверлей управления вместо стандартного: кнопки ±10 секунд,
//  «Пропустить опенинг», скорость, качество, полоса перемотки.
//  Оверлей сам скрывается во время просмотра; тап по экрану — показать.
// ============================================================

import android.app.Activity;
import android.net.Uri;
import android.os.Build;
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
import android.widget.ImageButton;
import android.content.res.ColorStateList;
import android.graphics.Canvas;
import android.graphics.ColorFilter;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.PixelFormat;
import android.graphics.Rect;
import android.graphics.Typeface;
import android.graphics.drawable.Drawable;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.RippleDrawable;
import android.graphics.drawable.StateListDrawable;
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
    private ImageButton playButton;
    private static final int ACCENT = 0xFFD9C4FF, INK = 0xFF211637, LIGHT = 0xFFF9F5FF;
    private TextView skipOpening, nextEpisode;
    private LinearLayout prompts;
    private boolean nextRequested;
    private JSONArray cueRows;
    private NativeOpeningAssist runtimeIntro;
    private long introUndo=-1,introUndoUntil;
    private long checkedDuration = -1, verifiedOpenA=-1, verifiedOpenB=-1, endingA=-1, endingB=-1;
    private TextView speedButton;
    private TextView qualityButton;
    private TextView windowButton;
    private boolean enteringWindow;
    private boolean stopped;
    private boolean leavingPlayer;
    private boolean openingSettings;
    private boolean pipModal;
    private PhoneVideoWindow.Controls pipControls;
    private TextView downloadButton;
    private TextView timeLabel, durationLabel;
    private SeekBar seekBar;

    private final List<String> qualityLabels = new ArrayList<>();
    private final List<String> qualityUrls = new ArrayList<>();
    private int qualityIndex = 0;

    private String title = "";
    private boolean dragging = false;
    private boolean playbackError;
    private final Runnable singleTap = this::toggleOverlay;

    private final Handler handler = new Handler(Looper.getMainLooper());
    private final Runnable ticker = new Runnable() {
        @Override
        public void run() {
            if (!windowUiHidden()) updateProgress();
            refreshUpscale();
            handler.postDelayed(this, 500);
        }
    };
    private final Runnable hideOverlayTask = () -> {
        if (player != null && player.isPlaying() && !touchExploration() && !this.compareEnabled) setOverlayVisible(false);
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

        String url = getIntent().getStringExtra("url");
        if (!PlayerSourceChoice.isHttps(url)) {
            finish();
            return;
        }
        title = getIntent().getStringExtra("title");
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
        pipControls = new PhoneVideoWindow.Controls(this, playing -> {
            if (canControlPip()) player.setPlayWhenReady(playing);
        });

        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(0xFF000000);
        setContentView(root);
        PhoneSystemUi.attach(this, root, true);

        // Видео без стандартных элементов управления — оверлей свой.
        playerView = new PlayerView(this);
        playerView.setUseController(false);
        playerView.setFocusable(false);
        playerView.setResizeMode(AspectRatioFrameLayout.RESIZE_MODE_FIT);
        root.addView(playerView, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        playerView.addOnLayoutChangeListener((v, l, t, r, b, oldL, oldT, oldR, oldB) -> syncPip());

        try { cueRows = new JSONArray(getIntent().getStringExtra("cues")); }
        catch (Exception ignored) { cueRows = new JSONArray(); }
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
            public void onRenderedFirstFrame() {
                upscaleFrameShown = upscaleWidth > 0; updateUpscaleLabel();
            }

            @Override
            public void onPlayerError(PlaybackException error) {
                if (recoverUpscaleError(error)) return;
                playbackError = true;
                Toast.makeText(DirectVideoActivity.this, "Не удалось воспроизвести: " + error.getMessage(), Toast.LENGTH_LONG).show();
            }

            @Override
            public void onEvents(Player source, Player.Events events) {
                syncPip();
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
        // In system PiP stop the comparison and bypass reconstruction in the existing
        // GPU graph; do not rebuild while the surface is being transferred.
        if (pip || enteringWindow || stopped || leavingPlayer) {
            resetComparison(true);
            return;
        }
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
        created.setAudioAttributes(new androidx.media3.common.AudioAttributes.Builder()
                .setUsage(androidx.media3.common.C.USAGE_MEDIA)
                .setContentType(androidx.media3.common.C.AUDIO_CONTENT_TYPE_MOVIE)
                .build(), true);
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
        top.setPadding(dp(12), dp(8), dp(12), dp(22));
        top.setBackground(new GradientDrawable(GradientDrawable.Orientation.TOP_BOTTOM,
                new int[]{0xE0100B17,0x90100B17,0x00100B17}));
        top.addView(iconButton(3,"Закрыть плеер",48,false,v -> finish()));
        topTitle = new TextView(this);
        topTitle.setText(title == null ? "" : title);
        topTitle.setTextColor(LIGHT);
        topTitle.setTextSize(16);
        topTitle.setTypeface(Typeface.create("sans-serif-medium",Typeface.NORMAL));
        topTitle.setPadding(dp(9),0,dp(9),0);
        topTitle.setMaxLines(1);
        topTitle.setEllipsize(android.text.TextUtils.TruncateAt.END);
        LinearLayout.LayoutParams titleParams = new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f);
        top.addView(topTitle, titleParams);
        windowButton = makeButton("В окне", -1, v -> openVideoWindow());
        windowButton.setContentDescription("Картинка в картинке");
        top.addView(windowButton);
        updateWindowButton();
        FrameLayout.LayoutParams topParams = new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.WRAP_CONTENT);
        topParams.gravity = Gravity.TOP;
        overlay.addView(top, topParams);

        // A balanced control group keeps the scrubber and video unobstructed.
        LinearLayout transport = new LinearLayout(this);
        transport.setGravity(Gravity.CENTER);
        transport.addView(iconButton(4,"Назад на 10 секунд",48,false,v -> seekBy(-10_000)));
        playButton = iconButton(1,"Пауза",68,true,v -> togglePlay());
        LinearLayout.LayoutParams middle = new LinearLayout.LayoutParams(dp(68),dp(68));
        middle.setMargins(dp(15),0,dp(15),0);
        transport.addView(playButton,middle);
        transport.addView(iconButton(5,"Вперёд на 10 секунд",48,false,v -> seekBy(10_000)));
        FrameLayout.LayoutParams transportPosition = new FrameLayout.LayoutParams(-2,-2,Gravity.CENTER);
        overlay.addView(transport,transportPosition);

        bottomPanel = new LinearLayout(this);
        bottomPanel.setOrientation(LinearLayout.VERTICAL);
        bottomPanel.setPadding(dp(16),dp(18),dp(16),dp(7));
        bottomPanel.setBackground(new GradientDrawable(GradientDrawable.Orientation.BOTTOM_TOP,
                new int[]{0xED100B17,0xA0100B17,0x00100B17}));

        LinearLayout labels = new LinearLayout(this);
        labels.setOrientation(LinearLayout.HORIZONTAL);
        timeLabel = clockLabel(LIGHT);
        durationLabel = clockLabel(0xFFD4C8E1);
        labels.addView(timeLabel,new LinearLayout.LayoutParams(0,-2,1));
        labels.addView(durationLabel,new LinearLayout.LayoutParams(-2,-2));
        bottomPanel.addView(labels);

        seekBar = new SeekBar(this);
        seekBar.setMax(1000);
        seekBar.setContentDescription("Позиция воспроизведения");
        seekBar.setProgressTintList(ColorStateList.valueOf(ACCENT));
        seekBar.setProgressBackgroundTintList(ColorStateList.valueOf(0x55FFFFFF));
        seekBar.setThumbTintList(ColorStateList.valueOf(ACCENT));
        seekBar.setPadding(dp(5),0,dp(5),0);
        seekBar.setOnSeekBarChangeListener(new SeekBar.OnSeekBarChangeListener() {
            @Override
            public void onProgressChanged(SeekBar bar, int progress, boolean fromUser) {
                if (fromUser && canSeekVod()) {
                    long target = player.getDuration() * progress / 1000;
                    if (dragging) timeLabel.setText(format(target / 1000));
                    else player.seekTo(target); // keyboard / TalkBack adjustment
                }
            }

            @Override
            public void onStartTrackingTouch(SeekBar bar) {
                dragging = true;
                handler.removeCallbacks(hideOverlayTask);
            }

            @Override
            public void onStopTrackingTouch(SeekBar bar) {
                if (dragging && canSeekVod()) player.seekTo(player.getDuration() * bar.getProgress() / 1000);
                dragging = false;
                scheduleHide();
            }
        });
        bottomPanel.addView(seekBar,new LinearLayout.LayoutParams(-1,dp(38)));

        LinearLayout controls = new LinearLayout(this);
        controls.setOrientation(LinearLayout.HORIZONTAL);
        controls.setGravity(Gravity.CENTER_VERTICAL);

        skipOpening = makeButton("Пропустить опенинг", -1, v -> skipOpening());
        skipOpening.setVisibility(View.GONE);
        prompts = new LinearLayout(this);
        prompts.setOrientation(LinearLayout.VERTICAL);
        prompts.setGravity(Gravity.END);
        FrameLayout.LayoutParams cp = new FrameLayout.LayoutParams(-2,-2,Gravity.TOP|Gravity.END);
        cp.topMargin=dp(64); cp.rightMargin=dp(12);
        root.addView(prompts, cp);
        skipOpening.setMinHeight(dp(48));
        prompts.addView(skipOpening);
        nextEpisode=makeButton("Следующая серия  ›", -1, v -> {
            if (nextRequested || !shouldNext() || windowUiHidden()) return;
            nextRequested=true;
            nextEpisode.setEnabled(false);
            finish();
        });
        nextEpisode.setMinHeight(dp(48));
        nextEpisode.setVisibility(View.GONE);
        prompts.addView(nextEpisode);
        speedButton = makeButton("1×", -1, v -> chooseSpeed());
        speedButton.setContentDescription("Скорость воспроизведения");
        controls.addView(speedButton);
        qualityButton = makeButton(qualityLabels.get(qualityIndex), -1, v -> chooseQuality());
        qualityButton.setVisibility(qualityUrls.size() > 1 ? View.VISIBLE : View.GONE);
        qualityButton.setContentDescription("Качество видео");
        controls.addView(qualityButton);
        upscaleButton = makeButton("Апскейл",-1,v -> playerChoices("Апскейл",new String[]{"Выкл.","Авто","Чётче","Anime Boost"},upscaleMode,this::setUpscaleMode));
        if (upscaleCapable) { controls.addView(upscaleButton); buildCompareControls(controls,bottomPanel); updateUpscaleLabel(); }
        // ДОБАВЛЕНО В 1.9.0: скачивание текущей серии в MPEG-TS
        downloadButton = makeButton("Скачать", -1, v -> downloadCurrent());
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

    private VideoSize windowVideoSize() {
        VideoSize size=player.getVideoSize();
        androidx.media3.common.Format format=player.getVideoFormat();
        if (upscaleWidth > 0 && (size.width <= 0 || size.height <= 0)
                && format != null && format.width > 0 && format.height > 0)
            return new VideoSize(format.width,format.height);
        return size;
    }

    private boolean hasWindowVideo() {
        if (player == null) return false;
        int state = player.getPlaybackState();
        VideoSize size = windowVideoSize();
        return (state == Player.STATE_READY || state == Player.STATE_BUFFERING)
                && size.width > 0 && size.height > 0;
    }

    private boolean canControlPip() {
        return !stopped && !leavingPlayer && !nextRequested && !playbackError
                && !isFinishing() && !isDestroyed() && hasWindowVideo();
    }

    private boolean canAutoPip() {
        return canControlPip() && !openingSettings && !pipModal && !windowUiHidden()
                && player.isPlaying() && PhoneVideoWindow.available(this);
    }

    private void syncPip() {
        if (pipControls == null || playerView == null || player == null) return;
        VideoSize size = windowVideoSize();
        pipControls.update(playerView.getVideoSurfaceView(), size.width, size.height,
                size.pixelWidthHeightRatio, canAutoPip(), canControlPip(), player.getPlayWhenReady());
    }

    private void updateWindowButton() {
        if (windowButton == null) return;
        boolean supported = PhoneVideoWindow.supported(this);
        windowButton.setVisibility(supported ? View.VISIBLE : View.GONE);
        boolean ready = supported && canControlPip();
        windowButton.setEnabled(ready);
        windowButton.setAlpha(ready ? 1f : .45f);
    }

    private void openVideoWindow() {
        if (windowUiHidden() || !canControlPip()) return;
        if (!PhoneVideoWindow.available(this)) {
            // Only a deliberate tap can open the system permission explanation.
            // Home/Recents never opens a settings dialog.
            new android.app.AlertDialog.Builder(this)
                    .setTitle("Картинка в картинке")
                    .setMessage("Разрешите режим «Картинка в картинке» для Tsuzuki в настройках Android.")
                    .setNegativeButton("Отмена", null)
                    .setPositiveButton("Настройки", (dialog, which) -> {
                        openingSettings = true;
                        syncPip();
                        try {
                            startActivity(new android.content.Intent("android.settings.PICTURE_IN_PICTURE_SETTINGS",
                                    Uri.parse("package:" + getPackageName())));
                        } catch (RuntimeException unavailable) {
                            try {
                                startActivity(new android.content.Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                                        Uri.parse("package:" + getPackageName())));
                            } catch (RuntimeException missingSettings) {
                                openingSettings = false;
                                syncPip();
                                Toast.makeText(this, "Откройте настройки приложения Tsuzuki вручную.", Toast.LENGTH_SHORT).show();
                            }
                        }
                    }).show();
            return;
        }
        enterVideoWindow(true);
    }

    private void enterVideoWindow(boolean manual) {
        if (pipControls == null || windowUiHidden() || !canControlPip()
                || !PhoneVideoWindow.available(this)) return;
        VideoSize size = windowVideoSize();
        enteringWindow = true;
        resetComparison(true);
        prompts.setVisibility(View.GONE);
        handler.removeCallbacks(singleTap);
        handler.removeCallbacks(hideOverlayTask);
        setOverlayVisible(false);
        rememberPlaybackResult();
        if (!pipControls.enter(playerView.getVideoSurfaceView(), size.width, size.height,
                size.pixelWidthHeightRatio, true, player.getPlayWhenReady())) {
            enteringWindow = false;
            compareState.bypass=false;
            syncPip();
            updateProgress();
            updateWindowButton();
            showOverlayTemporarily();
            if (manual) Toast.makeText(this, "Не удалось открыть окно. Проверьте разрешение «Картинка в картинке».",
                    Toast.LENGTH_SHORT).show();
        }
    }

    @Override
    protected void onUserLeaveHint() {
        super.onUserLeaveHint();
        // Android 12+ handles the gesture itself with setAutoEnterEnabled.
        // Older versions get a single, silent request only while video is playing.
        if (Build.VERSION.SDK_INT >= 26 && Build.VERSION.SDK_INT < 31 && canAutoPip())
            enterVideoWindow(false);
    }

    @Override
    public void onPictureInPictureModeChanged(boolean inWindow, android.content.res.Configuration config) {
        super.onPictureInPictureModeChanged(inWindow, config);
        enteringWindow = false;
        resetComparison(inWindow);
        nextBudgetCheck=0;
        syncPip();
        if (!inWindow && !isFinishing() && hasWindowFocus()) PhoneSystemUi.reveal(this, true);
        androidx.core.view.ViewCompat.requestApplyInsets(getWindow().getDecorView());
        if (overlay == null) return;
        if(prompts!=null) prompts.setVisibility(inWindow ? View.GONE : View.VISIBLE);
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

    private boolean touchExploration() {
        android.view.accessibility.AccessibilityManager service =
                (android.view.accessibility.AccessibilityManager) getSystemService(ACCESSIBILITY_SERVICE);
        return service != null && service.isTouchExplorationEnabled();
    }

    private void scheduleHide() {
        handler.removeCallbacks(hideOverlayTask);
        if (!windowUiHidden() && player != null && player.isPlaying() && !touchExploration() && !compareEnabled) handler.postDelayed(hideOverlayTask, HIDE_DELAY_MS);
    }

    private void updatePlayButton() {
        boolean playing = player != null && player.getPlayWhenReady() && player.getPlaybackState()!=Player.STATE_ENDED;
        playButton.setImageDrawable(new PlayerGlyph(playing ? 1 : 0, INK));
        playButton.setContentDescription(playing ? "Пауза" : "Воспроизвести");
    }

    private void updateProgress() {
        if (player == null) return;
        long position = Math.max(0, player.getCurrentPosition());
        long duration = player.getDuration();
        seekBar.setEnabled(canSeekVod());
        if (!dragging) {
            if (duration > 0) seekBar.setProgress((int) Math.min(1000, position * 1000 / duration));
            timeLabel.setText(format(position / 1000));
        }
        durationLabel.setText(duration > 0 ? format(duration / 1000) : "−−:−−");
        refreshCues(duration);
        updateSkipButton(position / 1000, duration / 1000);
        prompts.setVisibility(windowUiHidden() ? View.GONE : View.VISIBLE);
        nextEpisode.setVisibility(shouldNext() ? View.VISIBLE : View.GONE);
    }

    private String format(long totalSeconds) {
        long minutes = totalSeconds / 60;
        long seconds = totalSeconds % 60;
        String hours = minutes >= 60 ? String.valueOf(minutes / 60) + ":" : "";
        long restMinutes = minutes >= 60 ? minutes % 60 : minutes;
        return hours + String.format(Locale.ROOT, "%02d:%02d", restMinutes, seconds);
    }

    private static long millis(JSONObject row, String k) {
        Object v=row.opt(k);
        if (!(v instanceof Number)) return -1;
        double n=((Number)v).doubleValue();
        return n>=0 && n<=86400000 && n==Math.floor(n) ? (long)n : -1;
    }
    private void refreshCues(long duration) {
        if (duration==checkedDuration) return;
        checkedDuration=duration;
        verifiedOpenA=verifiedOpenB=endingA=endingB=-1;
        if(duration<=0 || cueRows==null) return;
        boolean ambiguousOp=false, ambiguousEd=false;
        for(int i=0;i<Math.min(65,cueRows.length());i++){
            JSONObject row=cueRows.optJSONObject(i);
            if(row==null)continue;
            long d=millis(row,"durationMs");
            if(d<=0 || Math.abs(d-duration)>1000)continue;
            ambiguousOp|=row.optBoolean("ambiguousOpen");ambiguousEd|=row.optBoolean("ambiguousEnding");
            long a=millis(row,"openStartMs"), b=millis(row,"openEndMs");
            if(a>=0 && b>a && b<=duration){
                if(verifiedOpenA>=0 && (verifiedOpenA!=a || verifiedOpenB!=b)) ambiguousOp=true;
                verifiedOpenA=a; verifiedOpenB=b;
            }
            a=millis(row,"endingStartMs"); b=millis(row,"endingEndMs");
            if(b>d+1000L) continue;
            if(b>duration && b-duration<=1000L) b=duration;
            if(a>=0 && b>a && b<=duration){
                if(endingA>=0 && (endingA!=a || endingB!=b)) ambiguousEd=true;
                endingA=a; endingB=b;
            }
        }
        if(ambiguousOp)verifiedOpenA=verifiedOpenB=-1;
        if(ambiguousEd)endingA=endingB=-1;
        if(verifiedOpenB>=0&&endingA>=0&&verifiedOpenB>endingA){verifiedOpenA=verifiedOpenB=endingA=endingB=-1;}
    }
    private boolean shouldNext() {
        if (!getIntent().getBooleanExtra("canNext", false) || !canSeekVod() || playbackError || nextRequested) return false;
        long d=player.getDuration(), p=player.getCurrentPosition();
        refreshCues(d);
        if(endingA>=0) return p>=endingA && p<=d;
        return p>=d-Math.min(90000L,d/10);
    }

    private long skipTarget(long p,long d) {
        if(!canSeekVod())return -1;
        refreshCues(d);
        long a=verifiedOpenA,b=verifiedOpenB;
        return a>=0 && p>=a && p<b && b<=d ? b : -1;
    }
    private long sourceIntro(long p,long d) {
        // This interval came with this very AniLiberty episode, not another dub.
        long a=getIntent().getIntExtra("openingStart",0)*1000L,b=getIntent().getIntExtra("openingStop",0)*1000L;
        return canSeekVod() && a>=0 && b>a && b<=d && p>=a && p<b ? b : -1;
    }
    private long exactIntro(long p,long d) {
        long trusted=sourceIntro(p,d);return trusted>=0?trusted:skipTarget(player.getCurrentPosition(),player.getDuration());
    }
    private void updateSkipButton(long positionSeconds,long durationSeconds) {
        if(skipOpening==null||player==null)return;
        boolean usable=canSeekVod();long p=player.getCurrentPosition(),d=player.getDuration();
        if(usable && runtimeIntro!=null)runtimeIntro.request(d,rows->{if(isFinishing()||isDestroyed()||player==null||Math.abs(player.getDuration()-d)>1000)return;cueRows=rows;checkedDuration=-1;updateProgress();});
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
        if(!canSeekVod() || windowUiHidden() || target<=player.getCurrentPosition() || target>player.getDuration())return;
        introUndo=player.getCurrentPosition();introUndoUntil=android.os.SystemClock.elapsedRealtime()+10000;
        player.seekTo(target);showOverlayTemporarily();updateProgress();
    }
    private void skipOpening() {
        if(!canSeekVod() || windowUiHidden())return;
        long d=player.getDuration(),p=player.getCurrentPosition();
        if(introUndo>=0 && android.os.SystemClock.elapsedRealtime()<introUndoUntil){player.seekTo(Math.min(d,introUndo));introUndo=-1;updateProgress();return;}
        long exact=exactIntro(p,d);
        if(exact>=0){introSeek(exact);return;}
        final long near=NativeOpeningAssist.near(cueRows,d,p);
        String[] names=near>=0 ? new String[]{"До ≈ "+format(near/1000),"+30 с","+60 с","+90 с"} : new String[]{"+30 с","+60 с","+90 с"};
        String title=near>=0 ? "Опенинг · близкая версия" : "Нет метки · перемотать вперёд";
        playerChoices(title,names,-1,i->{
            if(!canSeekVod() || windowUiHidden() || player.getDuration()!=d)return;
            if(near>=0 && i==0){if(NativeOpeningAssist.near(cueRows,d,player.getCurrentPosition())==near)introSeek(near);return;}
            int n=i-(near>=0?1:0);if(n>=0 && n<3)introSeek(Math.min(d,player.getCurrentPosition()+30000L*(n+1)));
        });
    }

    private void chooseSpeed() {
        if (player == null) return;
        final float[] values={0.75f,1f,1.25f,1.5f,2f};
        final String[] names={"0,75×","1×","1,25×","1,5×","2×"};
        int selected=1;
        for(int i=0;i<values.length;i++) if (values[i]==player.getPlaybackParameters().speed) selected=i;
        handler.removeCallbacks(hideOverlayTask);
        playerChoices("Скорость",names,selected,i->{
            if(player!=null){ player.setPlaybackSpeed(values[i]); speedButton.setText(names[i]); }
        });
    }

    private interface Choice { void pick(int index); }

    private void playerChoices(String title,String[] names,int selected,Choice callback) {
        android.app.Dialog dialog=new android.app.Dialog(this);
        dialog.requestWindowFeature(android.view.Window.FEATURE_NO_TITLE);
        android.widget.ScrollView scroll=new android.widget.ScrollView(this);
        scroll.setBackground(buttonShape(0xFF211B2C,0xFF524463));
        LinearLayout panel=new LinearLayout(this);
        panel.setOrientation(LinearLayout.VERTICAL);
        panel.setPadding(dp(16),dp(10),dp(16),dp(12));
        scroll.addView(panel);
        TextView heading=new TextView(this);
        heading.setText(title); heading.setTextColor(0xFFFFFFFF); heading.setTextSize(20);
        heading.setTypeface(Typeface.DEFAULT,Typeface.BOLD); heading.setGravity(Gravity.CENTER_VERTICAL);
        panel.addView(heading,-1,dp(48));
        for(int i=0;i<=names.length;i++){
            int index=i;
            boolean active=i==selected;
            String name=i==names.length?"Закрыть":names[i];
            TextView row=new TextView(this);
            row.setText(active?"✓   "+name:name);
            row.setTextSize(16); row.setTextColor(active?0xFF22182D:0xFFF2ECFA);
            row.setGravity(Gravity.CENTER_VERTICAL);row.setPadding(dp(18),0,dp(18),0);
            row.setBackground(buttonSurface(active));row.setFocusable(true);
            row.setContentDescription(active?name+", выбрано":name);
            row.setOnClickListener(v->{ if(index<names.length)callback.pick(index);dialog.dismiss(); });
            LinearLayout.LayoutParams lp=new LinearLayout.LayoutParams(-1,dp(48));
            lp.topMargin=dp(4);panel.addView(row,lp);
        }
        dialog.setContentView(scroll);
        dialog.setOnDismissListener(d->{
            pipModal=false;
            syncPip();
            showOverlayTemporarily();
        });
        pipModal=true;
        syncPip();
        dialog.show();
        android.view.Window choiceWindow=dialog.getWindow();
        if(choiceWindow!=null){
            choiceWindow.setBackgroundDrawableResource(android.R.color.transparent);
            android.view.View decor=getWindow().getDecorView();
            choiceWindow.setLayout(Math.min(dp(380),Math.max(dp(160),decor.getWidth()-dp(32))),
                    Math.min(dp(70+52*(names.length+1)),Math.max(dp(120),decor.getHeight()-dp(48))));
        }
    }

    private void chooseQuality() {
        if (player == null || qualityUrls.size() < 2) return;
        handler.removeCallbacks(hideOverlayTask);
        playerChoices("Качество видео",qualityLabels.toArray(new String[0]),qualityIndex,index->{
                    if(player!=null && index!=qualityIndex){
                        long position=player.getCurrentPosition();
                        boolean playing=player.getPlayWhenReady();
                        playbackError=false;
                        qualityIndex=index;
                        qualityButton.setText(qualityLabels.get(index));
                        MediaItem item = MediaItem.fromUri(qualityUrls.get(index));
                        if (upscaleWidth > 0) switchVideoPipeline(0,0,item);
                        else {
                            player.setMediaItem(item,position);
                            player.prepare();
                            player.setPlayWhenReady(playing);
                        }
                    }
        });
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
                String label = row.optString("label", "Источник");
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

    private TextView clockLabel(int color) {
        TextView label=new TextView(this);
        label.setTextColor(color); label.setTextSize(12);
        label.setTypeface(Typeface.MONOSPACE);
        return label;
    }

    private GradientDrawable buttonShape(int background, int border) {
        GradientDrawable shape=new GradientDrawable();
        shape.setColor(background); shape.setCornerRadius(dp(24));
        if(border!=0) shape.setStroke(dp(1),border);
        return shape;
    }

    private Drawable buttonSurface(boolean primary) {
        StateListDrawable states=new StateListDrawable();
        states.addState(new int[]{android.R.attr.state_focused},buttonShape(primary?0xFFE9DCFF:0xE034274A,LIGHT));
        states.addState(new int[]{},buttonShape(primary?ACCENT:0xD91F1929,primary?0:0x46FFFFFF));
        return new RippleDrawable(ColorStateList.valueOf(0x35FFFFFF),states,null);
    }

    private ImageButton iconButton(int glyph,String label,int width,boolean primary,View.OnClickListener action){
        ImageButton button=new ImageButton(this);
        button.setContentDescription(label);
        button.setFocusable(true);
        button.setBackground(buttonSurface(primary));
        button.setImageDrawable(new PlayerGlyph(glyph,primary?INK:LIGHT));
        button.setScaleType(android.widget.ImageView.ScaleType.CENTER_INSIDE);
        int padding=dp(width>48?18:11);
        button.setPadding(padding,padding,padding,padding);
        button.setLayoutParams(new LinearLayout.LayoutParams(dp(width),dp(width)));
        button.setOnClickListener(v->{action.onClick(v); if(!isFinishing() && !windowUiHidden()) showOverlayTemporarily();});
        return button;
    }

    private final class PlayerGlyph extends Drawable {
        private final Paint p=new Paint(Paint.ANTI_ALIAS_FLAG);
        private final int type,color;
        PlayerGlyph(int type,int color){this.type=type;this.color=color;}
        @Override public int getIntrinsicWidth(){return dp(26);}
        @Override public int getIntrinsicHeight(){return dp(26);}
        @Override public void draw(Canvas canvas){
            Rect box=getBounds();
            canvas.save();
            canvas.translate(box.left,box.top);
            canvas.scale(box.width()/24f,box.height()/24f);
            p.setColor(color); p.setStrokeWidth(1.9f); p.setStrokeCap(Paint.Cap.ROUND); p.setStrokeJoin(Paint.Join.ROUND);
            p.setStyle(Paint.Style.FILL);
            if(type==0){
                Path triangle=new Path(); triangle.moveTo(8,4);triangle.lineTo(20,12);triangle.lineTo(8,20);triangle.close();
                canvas.drawPath(triangle,p);
            } else if(type==1){
                canvas.drawRoundRect(6,5,10,19,1,1,p);canvas.drawRoundRect(14,5,18,19,1,1,p);
            } else if(type==3){
                p.setStyle(Paint.Style.STROKE);canvas.drawLine(6,6,18,18,p);canvas.drawLine(18,6,6,18,p);
            } else if(type==6){
                p.setStyle(Paint.Style.STROKE);canvas.drawRoundRect(3,5,21,19,2,2,p);
                p.setStyle(Paint.Style.FILL);canvas.drawRoundRect(12,11,19,17,1,1,p);
            } else if(type==4 || type==5){
                p.setStyle(Paint.Style.STROKE);
                if(type==4){canvas.drawArc(4,4,20,20,214,278,false,p);canvas.drawLine(5,9,5,4,p);canvas.drawLine(5,9,10,9,p);}
                else {canvas.drawArc(4,4,20,20,-132,-278,false,p);canvas.drawLine(19,9,19,4,p);canvas.drawLine(19,9,14,9,p);}
                p.setStyle(Paint.Style.FILL);p.setTextAlign(Paint.Align.CENTER);p.setTypeface(Typeface.DEFAULT_BOLD);p.setTextSize(8);
                canvas.drawText("10",12,15,p);
            }
            canvas.restore();
        }
        @Override public void setAlpha(int alpha){}
        @Override public void setColorFilter(ColorFilter filter){}
        @Override public int getOpacity(){return PixelFormat.TRANSLUCENT;}
    }

    private TextView makeButton(String text, int widthPx, View.OnClickListener action) {
        TextView view=new TextView(this);
        view.setText(text); view.setMinHeight(dp(48)); view.setMinWidth(dp(48));
        view.setSingleLine(true); view.setFocusable(true); view.setTextColor(LIGHT);
        view.setTextSize(13); view.setGravity(Gravity.CENTER); view.setPadding(dp(12),dp(7),dp(12),dp(7));
        view.setBackground(buttonSurface(false));
        LinearLayout.LayoutParams params=new LinearLayout.LayoutParams(widthPx>0?widthPx:-2,-2);
        params.setMarginEnd(dp(7));
        view.setLayoutParams(params);
        view.setOnClickListener(v->{showOverlayTemporarily();action.onClick(v);});
        return view;
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus && !windowUiHidden()) PhoneSystemUi.reveal(this, true);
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
                    .putExtra("qualityLabel",qualityIndex>=0&&qualityIndex<qualityLabels.size()?qualityLabels.get(qualityIndex):"")
                    .putExtra("nextEpisode", nextRequested)
                    .putExtra("error", playbackError));
        }
    }

    @Override
    public void finish() {
        leavingPlayer = true;
        rememberPlaybackResult();
        if (player != null) player.pause();
        syncPip();
        super.finish();
    }

    @Override
    protected void onSaveInstanceState(Bundle state) {
        state.putInt("pictureMode",upscaleMode);
        if (player != null) {
            state.putLong("position", player.getCurrentPosition());
            state.putInt("quality",qualityIndex);
            state.putFloat("speed",player.getPlaybackParameters().speed);
            state.putBoolean("playing", !windowUiHidden() && !stopped && player.getPlayWhenReady());
        }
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
        openingSettings = false;
        syncPip();
        updateWindowButton(); // Respect changes in Android settings when returning to the player.
    }

    @Override
    protected void onStop() {
        stopped = true;
        handler.removeCallbacks(ticker);
        handler.removeCallbacks(singleTap);
        handler.removeCallbacks(hideOverlayTask);
        enteringWindow = false;
        resetComparison(true);
        rememberPlaybackResult();
        if (player != null) player.pause();
        syncPip();
        super.onStop();
    }

    @Override
    protected void onDestroy() {
        handler.removeCallbacksAndMessages(null);
        if (pipControls != null) {
            pipControls.release();
            pipControls = null;
        }
        if (player != null) player.release();
        if(runtimeIntro!=null)runtimeIntro.stop();
        super.onDestroy();
    }
}
