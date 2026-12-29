package local.tsuzuki.tv;

import static org.junit.Assert.*;
import static org.robolectric.Shadows.shadowOf;

import android.Manifest;
import android.app.Application;
import android.app.KeyguardManager;
import android.app.Notification;
import android.app.NotificationManager;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.os.PowerManager;

import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.RuntimeEnvironment;
import org.robolectric.annotation.Config;

@RunWith(RobolectricTestRunner.class)
@Config(sdk = 35)
public class UpdateReturnTest {
    private static final int NOTICE = 0x545355;
    private Application app;
    private NotificationManager nm;
    private SharedPreferences prefs;
    private long version;
    private final UpdateReturnReceiver receiver = new UpdateReturnReceiver();

    @Before public void init() throws Exception {
        app = RuntimeEnvironment.getApplication();
        nm = app.getSystemService(NotificationManager.class);
        prefs = app.getSharedPreferences("tsuzuki_update_return", Context.MODE_PRIVATE);
        PackageInfo installed = app.getPackageManager().getPackageInfo(app.getPackageName(), 0);
        version = installed.getLongVersionCode(); // all cases below run on API 28+
        shadowOf(app).grantPermissions(Manifest.permission.POST_NOTIFICATIONS);
        shadowOf(app.getSystemService(PowerManager.class)).setIsInteractive(true);
        shadowOf(app.getSystemService(KeyguardManager.class)).setKeyguardLocked(false);
    }

    private void replace() { receiver.onReceive(app, new Intent(Intent.ACTION_MY_PACKAGE_REPLACED)); }
    private void assertNoLaunch() { assertNull(shadowOf(app).getNextStartedActivity()); }
    private void assertNoNotice() { assertNull(shadowOf(nm).getNotification(NOTICE)); }
    private void assertTapToApp() {
        Notification note = shadowOf(nm).getNotification(NOTICE);
        assertNotNull(note);
        assertNotNull(note.contentIntent);
        assertEquals(MainActivity.class.getName(), shadowOf(note.contentIntent).getSavedIntent()
                .getComponent().getClassName());
        assertTrue((note.flags & Notification.FLAG_AUTO_CANCEL) != 0);
    }
    @Test public void installerAcceptsOnlyHigherVersionOfSamePackage() throws Exception {
        java.io.File apk = new java.io.File(app.getCacheDir(), "synthetic-update.apk");
        PackageInfo candidate = new PackageInfo();
        candidate.packageName = app.getPackageName();
        candidate.setLongVersionCode(version + 1);
        shadowOf(app.getPackageManager()).setPackageArchiveInfo(apk.getAbsolutePath(), candidate);
        assertEquals(version + 1, UpdateReturnReceiver.target(app, apk));
        candidate.setLongVersionCode(version);
        assertThrows(IllegalArgumentException.class, () -> UpdateReturnReceiver.target(app, apk));
        candidate.setLongVersionCode(version + 1);
        candidate.packageName = "example.wrong.app";
        assertThrows(IllegalArgumentException.class, () -> UpdateReturnReceiver.target(app, apk));
    }
    @Test @Config(sdk = 28) public void oldAndroidNeverWakesSleepingScreen() {
        UpdateReturnReceiver.arm(app, version);
        shadowOf(app.getSystemService(PowerManager.class)).setIsInteractive(false);
        replace(); assertNoLaunch(); assertTapToApp();
    }
    @Test public void modernDeviceLeavesControlWithUser() {
        UpdateReturnReceiver.arm(app, version);
        replace(); assertNoLaunch(); assertTapToApp(); assertFalse(prefs.contains("requested_version"));
    }
    @Test public void upgradeFromOldVersionNeedsNoPreviouslyStoredMarkerForOpenAction() {
        replace(); assertNoLaunch(); assertTapToApp();
    }
    @Test public void notificationsDeniedDoesNotForceBackgroundLaunch() {
        shadowOf(app).denyPermissions(Manifest.permission.POST_NOTIFICATIONS);
        UpdateReturnReceiver.arm(app, version);
        replace(); assertNoLaunch(); assertNoNotice();
    }
    @Test public void userOpenedFirstNoDuplicateAndManualOpenDismissesNotice() {
        replace(); assertTapToApp(); UpdateReturnReceiver.onOpened(app); assertNoNotice();
        replace(); assertNoLaunch(); assertNoNotice();
    }
    @Test public void unrelatedOrMissingBroadcastIgnored() {
        receiver.onReceive(app, new Intent(Intent.ACTION_BOOT_COMPLETED));
        receiver.onReceive(app, null); assertNoLaunch(); assertNoNotice();
    }
    @Test @Config(sdk = 28) public void oldAndroidReturnsAfterOwnFreshUpdate() {
        UpdateReturnReceiver.arm(app, version);
        replace();
        Intent opened = shadowOf(app).getNextStartedActivity();
        assertNotNull(opened); assertEquals(MainActivity.class.getName(), opened.getComponent().getClassName());
        assertNoNotice();
    }
    @Test @Config(sdk = 28) public void neverBringAppForwardOnLockedScreen() {
        UpdateReturnReceiver.arm(app, version);
        shadowOf(app.getSystemService(KeyguardManager.class)).setKeyguardLocked(true);
        replace(); assertNoLaunch(); assertTapToApp();
    }
    @Test @Config(sdk = 28) public void unrelatedOrStaleAttemptDoesNotLaunch() {
        UpdateReturnReceiver.arm(app, version + 1);
        replace(); assertNoLaunch(); assertTapToApp();
        UpdateReturnReceiver.arm(app, version);
        prefs.edit().putLong("requested_at", System.currentTimeMillis() - 3_600_000).commit();
        replace(); assertNoLaunch();
    }
    @Test @Config(sdk = 28) public void returningToOriginalVersionDisarmsCancelledInstaller() {
        UpdateReturnReceiver.arm(app, version+1);
        UpdateReturnReceiver.onOpened(app);
        assertFalse(prefs.contains("requested_version")); assertNoNotice();
    }
}
