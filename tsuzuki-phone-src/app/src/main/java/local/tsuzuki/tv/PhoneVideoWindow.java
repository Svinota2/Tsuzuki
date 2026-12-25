package local.tsuzuki.tv;

import android.app.Activity;
import android.app.AppOpsManager;
import android.app.PictureInPictureParams;
import android.app.PendingIntent;
import android.app.RemoteAction;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageManager;
import android.graphics.Rect;
import android.graphics.drawable.Icon;
import android.os.Build;
import android.os.Process;
import android.util.Rational;
import android.view.View;
import androidx.core.content.ContextCompat;
import java.util.Collections;
import java.util.UUID;

/** System-managed picture-in-picture; no overlay permissions and no background service. */
final class PhoneVideoWindow {
    private PhoneVideoWindow() {}

    static boolean supported(Activity activity) {
        return Build.VERSION.SDK_INT >= 26 && activity.getPackageManager()
                .hasSystemFeature(PackageManager.FEATURE_PICTURE_IN_PICTURE);
    }

    static boolean available(Activity activity) {
        if (!supported(activity)) return false;
        try {
            AppOpsManager ops = (AppOpsManager) activity.getSystemService(Context.APP_OPS_SERVICE);
            if (ops == null) return false;
            int mode = ops.checkOpNoThrow(AppOpsManager.OPSTR_PICTURE_IN_PICTURE,
                    Process.myUid(), activity.getPackageName());
            return mode == AppOpsManager.MODE_ALLOWED || mode == AppOpsManager.MODE_DEFAULT;
        } catch (RuntimeException denied) {
            return false;
        }
    }

    static boolean active(Activity activity) {
        return Build.VERSION.SDK_INT >= 26 && activity.isInPictureInPictureMode();
    }

    /** Use display pixels for anamorphic sources. Clamp extreme formats to a valid system box;
     *  PlayerView stays in FIT mode, so letterboxing is preferable to cropping the image. */
    static int aspectMilli(int width, int height, float pixelRatio) {
        if (width <= 0 || height <= 0 || !(pixelRatio > 0) || Float.isInfinite(pixelRatio))
            return 1778;
        double ratio = width * (double) pixelRatio / height;
        return (int) Math.round(1000 * Math.max(.42, Math.min(2.38, ratio)));
    }

    /** One receiver and two non-mutable, package-scoped pending intents per player instance.
     *  They cannot reopen a closed player or toggle the wrong episode. */
    static final class Controls {
        interface Callback { void setPlaying(boolean playing); }
        private final Activity host;
        private final String playAction, pauseAction;
        private PendingIntent play, pause;
        private boolean registered;
        private boolean controlsAllowed;
        private final BroadcastReceiver receiver;

        Controls(Activity host, Callback callback) {
            this.host = host;
            String tag = host.getPackageName() + ".pip." + UUID.randomUUID();
            playAction = tag + ".PLAY";
            pauseAction = tag + ".PAUSE";
            receiver = new BroadcastReceiver() {
                @Override public void onReceive(Context context, Intent intent) {
                    if (!registered || !controlsAllowed || !active(host) || host.isFinishing()
                            || host.isDestroyed() || !available(host)) return;
                    if (playAction.equals(intent.getAction())) callback.setPlaying(true);
                    else if (pauseAction.equals(intent.getAction())) callback.setPlaying(false);
                }
            };
            if (!supported(host)) return;
            try {
                IntentFilter filter = new IntentFilter(playAction);
                filter.addAction(pauseAction);
                ContextCompat.registerReceiver(host, receiver, filter, ContextCompat.RECEIVER_NOT_EXPORTED);
                registered = true;
                play = pending(playAction);
                pause = pending(pauseAction);
            } catch (RuntimeException unavailable) {
                release();
            }
        }

        private PendingIntent pending(String action) {
            Intent intent = new Intent(action).setPackage(host.getPackageName());
            return PendingIntent.getBroadcast(host, 0, intent,
                    PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_CANCEL_CURRENT);
        }

        private PictureInPictureParams params(View surface, int width, int height, float pixelRatio,
                boolean auto, boolean canControl, boolean playRequested) {
            PictureInPictureParams.Builder builder = new PictureInPictureParams.Builder()
                    .setAspectRatio(new Rational(aspectMilli(width, height, pixelRatio), 1000));
            Rect bounds = new Rect();
            if (surface != null && surface.getGlobalVisibleRect(bounds) && !bounds.isEmpty())
                builder.setSourceRectHint(bounds);
            controlsAllowed = registered && canControl && available(host);
            if (controlsAllowed) {
                String label = playRequested ? "Пауза" : "Воспроизвести";
                Icon icon = Icon.createWithResource(host, playRequested
                        ? android.R.drawable.ic_media_pause : android.R.drawable.ic_media_play);
                builder.setActions(Collections.singletonList(new RemoteAction(
                        icon, label, label, playRequested ? pause : play)));
            } else {
                builder.setActions(Collections.emptyList());
            }
            if (Build.VERSION.SDK_INT >= 31)
                builder.setAutoEnterEnabled(controlsAllowed && auto);
            return builder.build();
        }

        /** Update prior to Home gesture on Android 12+ and when play/pause changes in PiP. */
        void update(View surface, int width, int height, float pixelRatio,
                boolean auto, boolean canControl, boolean playRequested) {
            if (!supported(host) || host.isDestroyed()) return;
            try {
                host.setPictureInPictureParams(params(surface, width, height, pixelRatio,
                        auto, canControl, playRequested));
            } catch (RuntimeException unavailable) {
                // System policy or OEM multi-window restrictions. Playback is unchanged.
            }
        }

        boolean enter(View surface, int width, int height, float pixelRatio,
                boolean canControl, boolean playRequested) {
            if (!canControl || !available(host) || host.isFinishing() || host.isDestroyed() || active(host))
                return false;
            try {
                return host.enterPictureInPictureMode(params(surface, width, height, pixelRatio,
                        false, canControl, playRequested));
            } catch (RuntimeException unavailable) {
                return false;
            }
        }

        void release() {
            controlsAllowed = false;
            if (play != null) play.cancel();
            if (pause != null) pause.cancel();
            if (registered) {
                registered = false;
                try { host.unregisterReceiver(receiver); } catch (RuntimeException ignored) {}
            }
        }
    }
}
