package local.tsuzuki.tv;

import android.app.Activity;
import android.graphics.Color;
import android.os.Build;
import android.view.View;
import android.view.Window;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;

/** The Android system owns rotation and its suggestion button. */
final class PhoneSystemUi {
    static void attach(Activity activity, View content, boolean theatre) {
        Window window = activity.getWindow();
        WindowCompat.setDecorFitsSystemWindows(window, false);
        window.setStatusBarColor(Color.BLACK);
        window.setNavigationBarColor(Color.BLACK);
        ViewCompat.setOnApplyWindowInsetsListener(content, (view, insets) -> {
            boolean mini = Build.VERSION.SDK_INT >= 26 && activity.isInPictureInPictureMode();
            Insets bars = mini ? Insets.NONE : insets.getInsets(WindowInsetsCompat.Type.systemBars()
                    | WindowInsetsCompat.Type.displayCutout() | WindowInsetsCompat.Type.ime());
            view.setPadding(bars.left, bars.top, bars.right, bars.bottom);
            return WindowInsetsCompat.CONSUMED;
        });
        reveal(activity, theatre);
        ViewCompat.requestApplyInsets(content);
    }

    static void reveal(Activity activity, boolean theatre) {
        if (Build.VERSION.SDK_INT >= 26 && activity.isInPictureInPictureMode()) return;
        Window window = activity.getWindow();
        WindowInsetsControllerCompat controller = WindowCompat.getInsetsController(window, window.getDecorView());
        controller.setAppearanceLightStatusBars(false);
        controller.setAppearanceLightNavigationBars(false);
        controller.show(WindowInsetsCompat.Type.navigationBars());
        if (theatre) controller.hide(WindowInsetsCompat.Type.statusBars());
        else controller.show(WindowInsetsCompat.Type.statusBars());
    }
    private PhoneSystemUi() {}
}
