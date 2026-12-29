package local.tsuzuki.tv;

import android.Manifest;
import android.app.KeyguardManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.PowerManager;

import java.io.File;

/** Self-update is a process replacement, not a callback into the old WebView. */
public final class UpdateReturnReceiver extends BroadcastReceiver {
    private static final String STORE = "tsuzuki_update_return";
    private static final String TARGET = "requested_version";
    private static final String WHEN = "requested_at";
    private static final String SEEN = "opened_version";
    private static final String CHANNEL = "tsuzuki_updates";
    private static final int NOTICE = 0x545355;
    private static final long RECENT_MS = 15 * 60 * 1000L;

    @SuppressWarnings("deprecation")
    private static long code(PackageInfo info) {
        return Build.VERSION.SDK_INT >= 28 ? info.getLongVersionCode() : info.versionCode;
    }

    /** Parse/validate the actual APK off the UI thread, not the release page/version string. */
    static long target(Context c, File apk) throws PackageManager.NameNotFoundException {
        PackageManager pm = c.getPackageManager();
        PackageInfo archive = pm.getPackageArchiveInfo(apk.getAbsolutePath(), 0);
        if (archive == null || !c.getPackageName().equals(archive.packageName)
                || code(archive) <= code(pm.getPackageInfo(c.getPackageName(), 0))) {
            throw new IllegalArgumentException("Проверка подлинности: APK не является обновлением этой версии Tsuzuki");
        }
        return code(archive);
    }

    private static SharedPreferences prefs(Context c) {
        return c.getSharedPreferences(STORE, Context.MODE_PRIVATE);
    }

    /** Write synchronously BEFORE the installer can kill us. Failure still permits normal installation. */
    static void arm(Context c, long target) {
        prefs(c).edit().putLong(TARGET, target).putLong(WHEN, System.currentTimeMillis()).commit();
    }

    static void disarm(Context c) {
        prefs(c).edit().remove(TARGET).remove(WHEN).apply();
    }

    static void onOpened(Context c) {
        try {
            long version = code(c.getPackageManager().getPackageInfo(c.getPackageName(), 0));
            SharedPreferences p = prefs(c);
            // Returning to the old activity also disarms a cancelled installer.
            if (p.contains(TARGET)) disarm(c);
            if (p.getLong(SEEN, -1) != version) p.edit().putLong(SEEN, version).apply();
            NotificationManager nm = c.getSystemService(NotificationManager.class);
            if (nm != null) nm.cancel(NOTICE);
        } catch (PackageManager.NameNotFoundException ignored) { }
    }

    private static Intent open(Context context) {
        return new Intent(context, MainActivity.class).setAction(Intent.ACTION_MAIN)
                .addCategory(Intent.CATEGORY_LAUNCHER)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
    }

    @Override public void onReceive(Context c, Intent intent) {
        if (intent == null || !Intent.ACTION_MY_PACKAGE_REPLACED.equals(intent.getAction())) return;
        PackageInfo installed;
        try {
            installed = c.getPackageManager().getPackageInfo(c.getPackageName(), 0);
        } catch (PackageManager.NameNotFoundException e) { return; }

        SharedPreferences p = prefs(c);
        long version = code(installed);
        long age = System.currentTimeMillis() - p.getLong(WHEN, 0);
        boolean recentRequest = p.getLong(TARGET, -1) == version && age >= 0 && age <= RECENT_MS;
        disarm(c);
        // Android or the user may have already reopened the new process before this broadcast.
        if (p.getLong(SEEN, -1) == version) return;
        if (Build.VERSION.SDK_INT < 29 && recentRequest) {
            PowerManager power = c.getSystemService(PowerManager.class);
            KeyguardManager keyguard = c.getSystemService(KeyguardManager.class);
            if (power != null && power.isInteractive() && keyguard != null && !keyguard.isKeyguardLocked()) {
                try { c.startActivity(open(c)); return; }
                catch (RuntimeException ignored) { /* OEM refused: keep the tap-to-open path. */ }
            }
        }
        // Android 10+: no background launch, no alarm or trampoline. The installer/launcher
        // remains usable even on devices where notifications are disabled, including TV.
        postOpenNotification(c, installed.versionName);
    }

    @SuppressWarnings("deprecation")
    private static void postOpenNotification(Context c, String versionName) {
        if (Build.VERSION.SDK_INT >= 33 && c.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)
                != PackageManager.PERMISSION_GRANTED) return;
        NotificationManager nm = c.getSystemService(NotificationManager.class);
        if (nm == null || (Build.VERSION.SDK_INT >= 24 && !nm.areNotificationsEnabled())) return;
        try {
            Notification.Builder builder;
            if (Build.VERSION.SDK_INT >= 26) {
                nm.createNotificationChannel(new NotificationChannel(CHANNEL, "Обновления Tsuzuki",
                        NotificationManager.IMPORTANCE_LOW));
                if (nm.getNotificationChannel(CHANNEL).getImportance() == NotificationManager.IMPORTANCE_NONE) return;
                builder = new Notification.Builder(c, CHANNEL);
            } else {
                builder = new Notification.Builder(c).setPriority(Notification.PRIORITY_LOW);
            }
            PendingIntent tap = PendingIntent.getActivity(c, NOTICE, open(c),
                    PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
            nm.notify(NOTICE, builder.setSmallIcon(android.R.drawable.stat_sys_download_done)
                    .setContentTitle("Tsuzuki обновлён" + (versionName == null ? "" : " до " + versionName))
                    .setContentText("Нажми, чтобы открыть приложение")
                    .setContentIntent(tap).setAutoCancel(true).setOnlyAlertOnce(true)
                    .setVisibility(Notification.VISIBILITY_PUBLIC).build());
        } catch (RuntimeException ignored) { /* Permission revoked/channel unavailable; installer still works. */ }
    }
}
