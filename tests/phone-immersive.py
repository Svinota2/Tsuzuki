"""Run the actual PhoneSystemUi Java helper against synthetic window/inset controllers.
No media, Android SDK, emulator or permissions needed. Requires JDK 17+ and Python 3.
"""
import pathlib
import shutil
import subprocess
import tempfile

repo = pathlib.Path(__file__).resolve().parents[1]
src = repo / 'tsuzuki-phone-src/app/src/main/java/local/tsuzuki/tv'
stubs = {
    'android/app/Activity': '''public class Activity {
        public android.view.Window w=new android.view.Window(); public boolean pip;
        public android.view.Window getWindow(){return w;} public boolean isInPictureInPictureMode(){return pip;}}''',
    'android/graphics/Color': 'public class Color {public static final int BLACK=0;}',
    'android/os/Build': 'public class Build {public static class VERSION {public static int SDK_INT=35;}}',
    'android/view/Window': '''public class Window {public androidx.core.view.WindowInsetsControllerCompat c=new androidx.core.view.WindowInsetsControllerCompat();
        public View getDecorView(){return new View();} public void setStatusBarColor(int v){} public void setNavigationBarColor(int v){} }''',
    'android/view/View': '''public class View {public int pad; public void setPadding(int l,int t,int r,int b){pad=b;}}''',
    'androidx/core/graphics/Insets': '''public class Insets {public static final Insets NONE=new Insets(0);
        public int left,top,right,bottom; public Insets(int v){bottom=v;}}''',
    'androidx/core/view/WindowCompat': '''import android.view.*; public class WindowCompat {
        public static void setDecorFitsSystemWindows(Window w,boolean v){} public static WindowInsetsControllerCompat getInsetsController(Window w,View v){return w.c;}}''',
    'androidx/core/view/WindowInsetsControllerCompat': '''public class WindowInsetsControllerCompat {
        public static final int BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE=2, BEHAVIOR_DEFAULT=1;
        public int visible,behavior,writes; public void hide(int mask){visible &= ~mask;writes++;}
        public void show(int mask){visible |= mask;writes++;} public void setSystemBarsBehavior(int n){behavior=n;writes++;}
        public void setAppearanceLightNavigationBars(boolean value){} public void setAppearanceLightStatusBars(boolean value){} }''',
    'androidx/core/view/WindowInsetsCompat': '''import androidx.core.graphics.Insets; public class WindowInsetsCompat {
        public static class Type {public static int systemBars(){return 3;} public static int displayCutout(){return 4;} public static int ime(){return 8;}}
        public static final WindowInsetsCompat CONSUMED=new WindowInsetsCompat(); public Insets getInsets(int mask){return new Insets(24);} }''',
    'androidx/core/view/ViewCompat': '''import android.view.View; public class ViewCompat {
        public interface Listener {WindowInsetsCompat apply(View v, WindowInsetsCompat i);} public static Listener current;
        public static void setOnApplyWindowInsetsListener(View v, Listener l){current=l;}
        public static void requestApplyInsets(View v){current.apply(v, new WindowInsetsCompat());} }''',
    'local/tsuzuki/tv/Probe': '''import android.app.Activity; import android.view.View; import androidx.core.view.*;
    public class Probe { static void ck(boolean ok){if(!ok)throw new AssertionError();}
        public static void main(String[] args) {
            for(int api:new int[]{23,26,35}) {
                android.os.Build.VERSION.SDK_INT=api;
                Activity a=new Activity(); View view=new View(); WindowInsetsControllerCompat c=a.w.c;
                PhoneSystemUi.attach(a,view,false); ck(c.visible==3 && c.behavior==1 && view.pad==24);
                PhoneSystemUi.reveal(a,true); ck(c.visible==0 && c.behavior==2);
                // Simulate ordinary focus restoration, not Android's swipe timeout.
                c.visible=3; PhoneSystemUi.reveal(a,true); ck(c.visible==0);
                if(api>=26){
                    a.pip=true; int old=c.writes; PhoneSystemUi.reveal(a,true); PhoneSystemUi.reveal(a,false);
                    ck(c.writes==old); ViewCompat.requestApplyInsets(view); ck(view.pad==0);
                    a.pip=false; c.visible=3; PhoneSystemUi.reveal(a,true); ck(c.visible==0);
                }
                PhoneSystemUi.reveal(a,false); ck(c.visible==3 && c.behavior==1);
                System.out.println("PASS window policy API "+api);
            }
        }
    }''',
}
with tempfile.TemporaryDirectory() as d:
    root = pathlib.Path(d)
    for name, body in stubs.items():
        p = root / (name + '.java')
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text('package ' + name[:name.rindex('/')].replace('/', '.') + ';\n' + body)
    shutil.copyfile(src / 'PhoneSystemUi.java', root / 'local/tsuzuki/tv/PhoneSystemUi.java')
    javac = ['javac'] if shutil.which('javac') else ['java', '-m', 'jdk.compiler/com.sun.tools.javac.Main']
    subprocess.run([*javac, '-d', d, *map(str,root.rglob('*.java'))],check=True)
    subprocess.run(['java','-cp',d,'local.tsuzuki.tv.Probe'],check=True)

for file, root, theatre in [('MainActivity','surface','false'),('PlayerActivity','surface','true'),
                            ('DirectVideoActivity','root','true')]:
    source = (src / (file+'.java')).read_text()
    assert f'PhoneSystemUi.attach(this, {root}, {theatre});' in source, file
    focus_mode = 'theatreView != null' if file == 'MainActivity' else theatre
    assert f'PhoneSystemUi.reveal(this, {focus_mode});' in source.split('void onWindowFocusChanged',1)[1], file
    if file == 'MainActivity':
        assert 'onShowCustomView(View view, CustomViewCallback callback)' in source
        assert 'onHideCustomView() { leaveTheatre(); }' in source
        assert 'PhoneSystemUi.reveal(MainActivity.this,true);' in source
        assert 'PhoneSystemUi.reveal(this, false);' in source.split('void leaveTheatre()',1)[1].split('private NativeBridge',1)[0]
        assert 'if (!inPip) PhoneSystemUi.reveal(this, theatreView != null);' in source
direct = (src/'DirectVideoActivity.java').read_text()
assert 'if (!inWindow && !isFinishing() && hasWindowFocus()) PhoneSystemUi.reveal(this, true);' in direct
print('PASS inline, direct fullscreen, provider fullscreen and PiP lifecycle wiring')
