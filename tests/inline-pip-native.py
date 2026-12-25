"""Compile the production InlinePictureInPicture controller with synthetic host,
WebMessageListener and PiP control stubs. The separate phone-pip-controls.py tests
the actual Android helper; this tests origin, route and lifecycle decisions."""
from pathlib import Path
import tempfile, subprocess, shutil
src=Path(__file__).resolve().parents[1]/'tsuzuki-phone-src/app/src/main/java/local/tsuzuki/tv'
stubs={
 'android/net/Uri': '''public class Uri {
    java.net.URI u; Uri(String s){u=java.net.URI.create(s);}
    public static Uri parse(String s){return new Uri(s);}
    public String getScheme(){return u.getScheme();} public String getHost(){return u.getHost();}
    public String getUserInfo(){return u.getUserInfo();} public int getPort(){return u.getPort();}
    public String getPath(){return u.getPath();} public String getQuery(){return u.getQuery();}
    public String getEncodedFragment(){return u.getRawFragment();}
 }''',
 'android/os/Build':'public class Build {public static class VERSION {public static int SDK_INT;}}',
 'android/webkit/WebView': '''public class WebView {public String url; public int stops;
   public String getUrl(){return url;} public void evaluateJavascript(String script,Object result){if(script.contains("v.pause()"))stops++;}
 }''',
 'androidx/webkit/JavaScriptReplyProxy': '''public class JavaScriptReplyProxy {
    public java.util.List<String> messages=new java.util.ArrayList<>();
    public void postMessage(String s){messages.add(s);}
    public boolean last(String type){return !messages.isEmpty()&&messages.get(messages.size()-1).contains(type);}
 }''',
 'androidx/webkit/WebViewFeature':'''public class WebViewFeature{public static final String WEB_MESSAGE_LISTENER="m";
    public static boolean supported=true; public static boolean isFeatureSupported(String s){return supported;}}''',
 'androidx/webkit/WebViewCompat': '''import android.webkit.WebView; import android.net.Uri;
    public class WebViewCompat {
      public static class Message {String data;public Message(String d){data=d;}public String getData(){return data;}}
      public interface Listener {void onMessage(WebView view,Message data,Uri origin,boolean main,JavaScriptReplyProxy reply);}
      public static Listener listener;
      public static void addWebMessageListener(WebView view,String name,java.util.Set<String> origins,Listener l){
        if(!"TsuzukiInlinePip".equals(name)||!origins.equals(java.util.Collections.singleton("https://appassets.androidplatform.net"))) throw new AssertionError();
        listener=l;
      }
    }''',
 'org/json/JSONObject':r'''public class JSONObject {
   java.util.Map<String,Object> items=new java.util.HashMap<>();
   public JSONObject(){}
   public JSONObject(String s){
     var m=java.util.regex.Pattern.compile("\"([^\"]+)\"\\s*:\\s*(\"([^\"]*)\"|true|false|-?[0-9]+)").matcher(s);
     while(m.find())items.put(m.group(1),m.group(3)!=null?m.group(3):m.group(2));
   }
   public JSONObject put(String k,Object v){items.put(k,v);return this;}
   public String optString(String k){return String.valueOf(items.getOrDefault(k,""));}
   public int optInt(String k){try{return Integer.parseInt(optString(k));}catch(Exception e){return 0;}}
   public boolean optBoolean(String k){return "true".equals(optString(k));}
   public String toString(){return items.toString();}
 }''',
 'local/tsuzuki/tv/MainActivity': '''public class MainActivity {
    static final String HOST="appassets.androidplatform.net";
    boolean available=true, pip, auto, action, playing, released; int enters;
    PhoneVideoWindow.Controls.Callback callback;
 }''',
 'local/tsuzuki/tv/PhoneVideoWindow': '''import android.os.Build; final class PhoneVideoWindow {
    static boolean supported(MainActivity h){return Build.VERSION.SDK_INT>=26;}
    static boolean available(MainActivity h){return supported(h)&&h.available;}
    static boolean active(MainActivity h){return h.pip;}
    static final class Controls {
      interface Callback {void setPlaying(boolean p);}
      MainActivity h; Controls(MainActivity host,Callback cb){h=host;host.callback=cb;}
      void update(Object view,int w,int ht,float r,boolean a,boolean c,boolean p){if(supported(h)){h.auto=a;h.action=c;h.playing=p;}}
      boolean enter(Object view,int w,int ht,float r,boolean c,boolean p){h.enters++;h.pip=true;return true;}
      void release(){h.released=true;}
    }
 }''',
 'local/tsuzuki/tv/Probe': '''import android.webkit.*;import android.net.Uri;import android.os.Build;import androidx.webkit.*;
 public class Probe {
  static void ck(boolean ok){if(!ok)throw new AssertionError();}
  static final String ORIGIN="https://appassets.androidplatform.net", PAGE=ORIGIN+"/assets/www/index.html", WATCH="#/watch/20/1/1/1";
  static String state(String route,boolean playing){return "{\\\"type\\\":\\\"state\\\",\\\"route\\\":\\\""+route+"\\\",\\\"w\\\":1920,\\\"h\\\":1080,\\\"playing\\\":"+playing+"}";}
  static void post(WebView w,JavaScriptReplyProxy reply,String o, boolean main, String msg) {
    WebViewCompat.listener.onMessage(w,new WebViewCompat.Message(msg),Uri.parse(o),main,reply);
  }
  public static void main(String[] args) {
   for(int api:new int[]{23,26,30,31,35}){
    Build.VERSION.SDK_INT=api; MainActivity h=new MainActivity();WebView w=new WebView();w.url=PAGE+WATCH;
    WebViewCompat.listener=null;
    InlinePictureInPicture p=new InlinePictureInPicture(h,w);p.onStart();p.onResume();
    if(api<26){ck(WebViewCompat.listener==null);p.onUserLeaveHint();ck(h.enters==0);continue;}
    JavaScriptReplyProxy reply=new JavaScriptReplyProxy();
    post(w,reply,ORIGIN,false,state(WATCH,true));ck(!h.auto&&!h.action);
    post(w,reply,"https://external.invalid",true,state(WATCH,true));ck(!h.auto&&!h.action);
    w.url=ORIGIN+"/assets/www/other.html"+WATCH;post(w,reply,ORIGIN,true,state(WATCH,true));ck(!h.auto&&!h.action);
    w.url=PAGE+WATCH;post(w,reply,ORIGIN,true,state("#/watch/20/1/1/9",true));ck(!h.auto&&!h.action);
    post(w,reply,ORIGIN,true,state(WATCH,false));ck(!h.auto&&h.action);
    p.onUserLeaveHint();ck(h.enters==0);
    h.available=false;post(w,reply,ORIGIN,true,state(WATCH,true));p.onUserLeaveHint();ck(!h.auto&&!h.action&&h.enters==0);
    h.available=true;post(w,reply,ORIGIN,true,state(WATCH,true));ck(h.auto&&h.action&&h.playing);
    int prior=reply.messages.size();h.callback.setPlaying(false);ck(reply.messages.size()==prior);
    p.onUserLeaveHint();ck(h.enters==(api<31?1:0));
    h.pip=true;p.onPipChanged(true);ck(!h.auto&&reply.last("active=true"));
    h.callback.setPlaying(false);ck(reply.last("type=pause"));
    post(w,reply,ORIGIN,true,state(WATCH,false));ck(!h.playing&&h.action);
    h.callback.setPlaying(true);ck(reply.last("type=play"));
    h.pip=false;p.onPipChanged(false);p.onStop();ck(!h.auto&&!h.action&&reply.last("type=stop")&&w.stops==1);
    post(w,reply,ORIGIN,true,state(WATCH,true));ck(!h.auto&&!h.action);
    p.onResume();ck(reply.last("type=foreground"));
    post(w,reply,ORIGIN,true,state(WATCH,true));ck(h.action);
    p.beforeExternalPlayer();ck(!h.action&&!h.auto);post(w,reply,ORIGIN,true,state(WATCH,true));ck(!h.action);
    p.onResume();post(w,reply,ORIGIN,true,state(WATCH,true));ck(h.action);
    w.url=PAGE+"#/catalog";p.navigationChanged();ck(!h.auto&&!h.action);
    p.onDestroy();ck(h.released);
    System.out.println("PASS API "+api+" inline origin/main-frame, route, permission, Home, actions, close, external and cleanup");
   }
  }
 }'''
}
with tempfile.TemporaryDirectory() as d:
    root=Path(d)
    for name,body in stubs.items():
        p=root/(name+'.java');p.parent.mkdir(parents=True,exist_ok=True)
        p.write_text('package '+name.rsplit('/',1)[0].replace('/','.')+';\n'+body)
    shutil.copyfile(src/'InlinePictureInPicture.java',root/'local/tsuzuki/tv/InlinePictureInPicture.java')
    javac=['javac'] if shutil.which('javac') else ['java','-m','jdk.compiler/com.sun.tools.javac.Main']
    subprocess.run([*javac,'-d',d,*map(str,root.rglob('*.java'))],check=True)
    subprocess.run(['java','-cp',d,'local.tsuzuki.tv.Probe'],check=True)
