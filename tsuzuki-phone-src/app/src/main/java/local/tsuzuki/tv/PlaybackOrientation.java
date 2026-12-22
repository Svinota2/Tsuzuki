package local.tsuzuki.tv;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.pm.ActivityInfo;
import android.os.Bundle;

final class PlaybackOrientation {
    private static final String STATE_KEY = "tsuzuki.orientation";
    private static final int[] MODES = {ActivityInfo.SCREEN_ORIENTATION_USER,
            ActivityInfo.SCREEN_ORIENTATION_PORTRAIT, ActivityInfo.SCREEN_ORIENTATION_LANDSCAPE};
    private static final String[] LABELS = {"Как в телефоне", "Вертикально", "Горизонтально"};

    static void choose(Activity activity) {
        final int selected = index(activity.getRequestedOrientation());
        new AlertDialog.Builder(activity).setTitle("Ориентация экрана")
                .setSingleChoiceItems(LABELS, selected, (dialog, selectedIndex) -> {
                    dialog.dismiss();
                    activity.setRequestedOrientation(MODES[selectedIndex]);
                }).setNegativeButton("Отмена", null).show();
    }

    private static int index(int mode) { return mode == MODES[1] ? 1 : mode == MODES[2] ? 2 : 0; }

    static void save(Activity activity, Bundle out) {
        out.putInt(STATE_KEY, index(activity.getRequestedOrientation()));
    }

    static void restore(Activity activity, Bundle state) {
        if (state == null) return;
        int choice = state.getInt(STATE_KEY, 0);
        if (choice >= 0 && choice < MODES.length) activity.setRequestedOrientation(MODES[choice]);
    }
    private PlaybackOrientation() {}
}
