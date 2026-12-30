package local.tsuzuki.tv;

import android.content.Context;
import android.content.SharedPreferences;
import android.webkit.WebView;

/** Return an explicitly changed native picture preference to our local web shell.
 * No new JS interface or external frame capability. Do not copy URLs or user data. */
final class PictureChoiceSync {
    private PictureChoiceSync() {}
    private static final String[] MODES={"off","auto","clear","anime"};
    static void changed(Context ctx,int n){
        if(n<0 || n>=MODES.length)return;
        SharedPreferences p=ctx.getSharedPreferences("video-display",Context.MODE_PRIVATE);
        p.edit().putInt("upscale-mode",n).putInt("picture-to-web",n).apply();
    }
    static void returnToWeb(Context ctx,WebView web,String home){
        if(web==null || web.getUrl()==null || !web.getUrl().split("#",2)[0].equals(home))return;
        SharedPreferences p=ctx.getSharedPreferences("video-display",Context.MODE_PRIVATE);
        int n=p.getInt("picture-to-web",-1);if(n<0 || n>=MODES.length)return;
        String code="(()=>{if(location.href.split('#')[0]!=="+org.json.JSONObject.quote(home)+")return false;"
                +"try{localStorage.setItem('tsuzuki:upscale:v1','"+MODES[n]+"');window.dispatchEvent(new Event('tsuzuki:picturechange'));return true}catch(e){return false}})()";
        web.evaluateJavascript(code,ok->{if("true".equals(ok)&&p.getInt("picture-to-web",-1)==n)p.edit().remove("picture-to-web").apply();});
    }
}
