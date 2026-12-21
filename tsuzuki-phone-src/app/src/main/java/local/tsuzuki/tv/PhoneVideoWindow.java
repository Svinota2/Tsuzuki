package local.tsuzuki.tv;

import android.app.Activity;
import android.app.AppOpsManager;
import android.app.PictureInPictureParams;
import android.content.Context;
import android.content.pm.PackageManager;
import android.graphics.Rect;
import android.os.Build;
import android.os.Process;
import android.util.Rational;
import android.view.View;

/** Manual, system-managed picture-in-picture; never requests an overlay or alters playback. */
final class PhoneVideoWindow {
    private PhoneVideoWindow() {}

    static boolean available(Activity activity) {
        if (Build.VERSION.SDK_INT < 26 || !activity.getPackageManager()
                .hasSystemFeature(PackageManager.FEATURE_PICTURE_IN_PICTURE)) return false;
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

    static boolean enter(Activity activity, View surface, int width, int height, float pixelRatio) {
        if (!available(activity) || activity.isFinishing() || activity.isDestroyed() || active(activity))
            return false;
        try {
            PictureInPictureParams.Builder params = new PictureInPictureParams.Builder()
                    .setAspectRatio(new Rational(aspectMilli(width, height, pixelRatio), 1000));
            Rect bounds = new Rect();
            if (surface != null && surface.getGlobalVisibleRect(bounds) && !bounds.isEmpty())
                params.setSourceRectHint(bounds);
            // Do not set autoEnterEnabled: Home/Back must retain their normal behaviour.
            return activity.enterPictureInPictureMode(params.build());
        } catch (RuntimeException unavailable) {
            // OEM multi-window state or a policy change between the tap and the request.
            return false;
        }
    }
}
