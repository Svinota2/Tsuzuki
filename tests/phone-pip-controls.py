"""Execute the production PiP helper and DirectVideoActivity's entry predicates with
synthetic Android controllers. No media or external network needed. Java 17+, Python3.
The Android launcher and OEM rendering itself still need an on-device smoke test.
"""
import pathlib
import shutil
import subprocess
import tempfile

repo = pathlib.Path(__file__).resolve().parents[1]
src = repo / 'tsuzuki-phone-src/app/src/main/java/local/tsuzuki/tv'
direct = (src / 'DirectVideoActivity.java').read_text()

def method(signature):
    start = direct.index(signature)
    end = direct.index('{', start)
    n = 1
    while n:
        end += 1
        n += (direct[end] == '{') - (direct[end] == '}')
    return direct[start:end+1]

stubs = {
    'android/R': 'public class R{public static class drawable{public static final int ic_media_play=1,ic_media_pause=2;}}',
    'android/app/AppOpsManager': '''public class AppOpsManager {
        public static final String OPSTR_PICTURE_IN_PICTURE="android:picture_in_picture";
        public static final int MODE_ALLOWED=0, MODE_DEFAULT=3;
        public int mode=MODE_ALLOWED; public int checkOpNoThrow(String key,int uid,String pkg){return mode;} }''',
    'android/app/Activity': '''import android.content.*; import android.content.pm.PackageManager;
        public class Activity extends Context {public PackageManager pm=new PackageManager();
        public AppOpsManager appops=new AppOpsManager(); public boolean pip,finishing,destroyed; public int enters;
        public PictureInPictureParams last; public PackageManager getPackageManager(){return pm;}
        public Object getSystemService(String key){return appops;} public boolean isFinishing(){return finishing;}
        public boolean isDestroyed(){return destroyed;} public boolean isInPictureInPictureMode(){return pip;}
        public void setPictureInPictureParams(PictureInPictureParams p){last=p;}
        public boolean enterPictureInPictureMode(PictureInPictureParams p){last=p;enters++;pip=true;return true;}
        protected void onUserLeaveHint(){} }''',
    'android/app/PendingIntent': '''import android.content.*;
        public class PendingIntent {public static final int FLAG_IMMUTABLE=1, FLAG_CANCEL_CURRENT=2;
        public Intent intent; Context host; boolean cancelled;
        public static PendingIntent getBroadcast(Context h,int r,Intent i,int flags) {
         if((flags&FLAG_IMMUTABLE)==0 || !h.getPackageName().equals(i.pkg)) throw new AssertionError("unsafe intent");
         PendingIntent p=new PendingIntent();p.intent=i;p.host=h;return p;}
        public void send(){if(!cancelled && host.receiver!=null)host.receiver.onReceive(host,intent);}
        public void cancel(){cancelled=true;}}''',
    'android/app/RemoteAction': '''import android.graphics.drawable.Icon; public class RemoteAction {
        public String title;public PendingIntent action; public RemoteAction(Icon icon,CharSequence title,CharSequence desc,PendingIntent p){
        this.title=title.toString();action=p;}}''',
    'android/app/PictureInPictureParams': '''import android.util.Rational; import android.graphics.Rect;import java.util.List;
        public class PictureInPictureParams {public Boolean auto;public Rational ratio;public Rect bounds;public List<RemoteAction> actions;
        public static class Builder {PictureInPictureParams p=new PictureInPictureParams();
        public Builder setAspectRatio(Rational r){p.ratio=r;return this;}public Builder setSourceRectHint(Rect r){p.bounds=r;return this;}
        public Builder setActions(List<RemoteAction> a){p.actions=a;return this;}public Builder setAutoEnterEnabled(boolean b){p.auto=b;return this;}
        public PictureInPictureParams build(){return p;}}}''',
    'android/content/Context': '''public class Context {
        public static final String APP_OPS_SERVICE="appops";public BroadcastReceiver receiver;
        public String getPackageName(){return "local.tsuzuki.phone";} public void unregisterReceiver(BroadcastReceiver r){
        if(receiver!=r)throw new IllegalStateException();receiver=null;}}''',
    'android/content/Intent': '''public class Intent {public String action,pkg; public Intent(String a){action=a;}
        public Intent setPackage(String p){pkg=p;return this;}public String getAction(){return action;}}''',
    'android/content/IntentFilter': '''public class IntentFilter {public IntentFilter(String a){}public void addAction(String a){}}''',
    'android/content/BroadcastReceiver': 'public abstract class BroadcastReceiver {public abstract void onReceive(Context c,Intent i);}',
    'android/content/pm/PackageManager': '''public class PackageManager {
        public static final String FEATURE_PICTURE_IN_PICTURE="pip"; public boolean enabled=true;
        public boolean hasSystemFeature(String name){return enabled;}}''',
    'android/graphics/Rect': 'public class Rect{public boolean empty=true; public boolean isEmpty(){return empty;}}',
    'android/graphics/drawable/Icon': '''import android.content.Context; public class Icon{
        public static Icon createWithResource(Context c,int id){return new Icon();}}''',
    'android/os/Build': 'public class Build{public static class VERSION{public static int SDK_INT=35;}}',
    'android/os/Process': 'public class Process{public static int myUid(){return 100;}}',
    'android/util/Rational': 'public class Rational{public int n,d; public Rational(int n,int d){this.n=n;this.d=d;}}',
    'android/view/View': '''import android.graphics.Rect;public class View {public boolean getGlobalVisibleRect(Rect r){r.empty=false;return true;}}''',
    'androidx/core/content/ContextCompat': '''import android.content.*; public class ContextCompat {
       public static final int RECEIVER_NOT_EXPORTED=4;
       public static Intent registerReceiver(Context c,BroadcastReceiver r,IntentFilter f,int flags){
         if(flags!=RECEIVER_NOT_EXPORTED)throw new AssertionError("exported receiver");c.receiver=r;return null;}}''',
    'local/tsuzuki/tv/Gate': '''import android.app.Activity;import android.os.Build;class Gate extends Activity {
        boolean stopped,leavingPlayer,nextRequested,playbackError,openingSettings,pipModal,enteringWindow,video=true;
        class Player{boolean playing=true;public boolean isPlaying(){return playing;}} Player player=new Player();
        boolean hasWindowVideo(){return video;} boolean windowUiHidden(){return enteringWindow||pip;}
        int autoCalls; void enterVideoWindow(boolean manual){if(manual)throw new AssertionError();autoCalls++;}
        public void leave(){onUserLeaveHint();}
        '''+method('private boolean canControlPip()')+'\n'+method('private boolean canAutoPip()')+'\n'
        +method('protected void onUserLeaveHint()')+'''
        boolean eligible(){return canAutoPip();}}''',
    'local/tsuzuki/tv/Probe': '''import android.app.*;import android.content.*;import android.os.Build;import android.view.View;
        public class Probe {static void ck(boolean ok){if(!ok)throw new AssertionError();}
        public static void main(String[] args) {
          for(int api:new int[]{23,26,30,31,35}){
            Build.VERSION.SDK_INT=api;
            Gate g=new Gate();ck(g.eligible()==(api>=26));
            g.leave();ck(g.autoCalls==(api>=26&&api<31?1:0));
            g.player.playing=false;ck(!g.eligible());g.player.playing=true;
            g.openingSettings=true;ck(!g.eligible());g.openingSettings=false;
            g.pipModal=true;ck(!g.eligible());g.pipModal=false;
            g.leavingPlayer=true;ck(!g.eligible());g.leavingPlayer=false;
            g.nextRequested=true;ck(!g.eligible());g.nextRequested=false;
            g.playbackError=true;ck(!g.eligible());g.playbackError=false;
            g.stopped=true;ck(!g.eligible());g.stopped=false;
            g.video=false;ck(!g.eligible());g.video=true;
            g.enteringWindow=true;ck(!g.eligible());g.enteringWindow=false;
            g.pip=true;ck(!g.eligible());g.pip=false;
            g.finishing=true;ck(!g.eligible());g.finishing=false;
            g.destroyed=true;ck(!g.eligible());g.destroyed=false;
            g.pm.enabled=false;ck(!g.eligible());g.pm.enabled=true;
            g.appops.mode=1;ck(!g.eligible());g.appops.mode=0;
            final boolean[] playing={true}; final int[] commands={0};
            Activity a=new Activity();
            PhoneVideoWindow.Controls c=new PhoneVideoWindow.Controls(a,p->{playing[0]=p;commands[0]++;});
            View v=new View();c.update(v,1920,1080,1f,true,true,true);
            if(api<26){ck(a.last==null && a.receiver==null && !c.enter(v,1920,1080,1f,true,true));continue;}
            ck(a.last.bounds!=null && a.last.ratio.n==1778);
            ck(api>=31?Boolean.TRUE.equals(a.last.auto):a.last.auto==null);
            PendingIntent pause=a.last.actions.get(0).action; ck("Пауза".equals(a.last.actions.get(0).title));
            pause.send();ck(commands[0]==0); // works only while visible in PiP
            a.appops.mode=1;c.update(v,1920,1080,1f,true,true,true);
            ck(a.last.actions.isEmpty() && (api<31||Boolean.FALSE.equals(a.last.auto)));
            ck(!c.enter(v,1920,1080,1f,true,true));a.appops.mode=0;
            ck(!c.enter(v,1920,1080,1f,false,true));
            ck(c.enter(v,1920,1080,1f,true,true)&&a.pip&&a.enters==1);
            pause.send();ck(commands[0]==1&&!playing[0]);
            c.update(v,1920,1080,1f,false,true,false);
            ck("Воспроизвести".equals(a.last.actions.get(0).title));
            PendingIntent play=a.last.actions.get(0).action;play.send();ck(commands[0]==2&&playing[0]);
            a.appops.mode=1;pause.send();ck(commands[0]==2);a.appops.mode=0;
            c.update(v,1920,1080,1f,true,false,false);ck(a.last.actions.isEmpty() && (api<31||Boolean.FALSE.equals(a.last.auto)));
            pause.send();ck(commands[0]==2);
            c.release();ck(a.receiver==null);play.send();ck(commands[0]==2);
            System.out.println("PASS API "+api+" permission, active-only actions, cleanup, automatic-entry gates");
          }
        }}''',
}
with tempfile.TemporaryDirectory() as d:
    root = pathlib.Path(d)
    for name, body in stubs.items():
        p = root / (name + '.java')
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text('package ' + name[:name.rindex('/')].replace('/', '.') + ';\n' + body)
    shutil.copyfile(src / 'PhoneVideoWindow.java', root/'local/tsuzuki/tv/PhoneVideoWindow.java')
    javac = ['javac'] if shutil.which('javac') else ['java', '-m', 'jdk.compiler/com.sun.tools.javac.Main']
    subprocess.run([*javac, '-d', d, *map(str,root.rglob('*.java'))],check=True)
    subprocess.run(['java','-cp',d,'local.tsuzuki.tv.Probe'],check=True)

assert 'leavingPlayer = true;' in method('public void finish()')
assert 'player.pause()' in method('public void finish()')
assert 'syncPip();' in method('public void finish()')
assert 'player.pause()' in method('protected void onStop()')
assert 'pipControls.release()' in method('protected void onDestroy()')
assert 'player.release()' in method('protected void onDestroy()')
assert 'syncPip();' in method('public void onEvents(Player source, Player.Events events)')
assert 'syncPip();' in method('public void onPictureInPictureModeChanged(boolean inWindow, android.content.res.Configuration config)')
print('PASS API 23 unsupported path and playback close/stop/release, action refresh and PiP entry/exit wiring')
