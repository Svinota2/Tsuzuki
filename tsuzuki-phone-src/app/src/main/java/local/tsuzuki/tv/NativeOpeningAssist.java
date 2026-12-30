package local.tsuzuki.tv;

import android.os.Handler;
import android.os.Looper;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.Locale;

/** Metadata only. Neither player URLs nor titles are sent to the timing API. */
final class NativeOpeningAssist {
    interface Result { void accept(JSONArray rows); }
    private final JSONArray original;
    private final int mal,episode;
    private long asked=-1,serial;
    private int count;
    NativeOpeningAssist(JSONArray rows){
        original=rows!=null?rows:new JSONArray();
        JSONObject first=original.optJSONObject(0), q=first==null?null:first.optJSONObject("cueLookup");
        boolean valid=q!=null && Boolean.TRUE.equals(q.opt("verifiedMapping"));
        mal=valid?positive(q,"malId"):0;episode=valid?positive(q,"episode"):0;
    }
    private static int positive(JSONObject j,String key){
        Object o=j.opt(key);if(!(o instanceof Number))return 0;
        double n=((Number)o).doubleValue();return n>0&&n<=Integer.MAX_VALUE&&n==Math.floor(n)?(int)n:0;
    }
    private static long ms(JSONObject j,String key){
        Object o=j.opt(key);if(!(o instanceof Number))return -1;
        double n=((Number)o).doubleValue();return n>=0&&n<=86400000&&n==Math.floor(n)?(long)n:-1;
    }
    private static double sec(JSONObject j,String key){
        Object o=j.opt(key);if(!(o instanceof Number))return -1;
        double n=((Number)o).doubleValue();return n>=0&&n<=86400?n:-1;
    }
    // A provisional duration can be refined during HLS startup. Bound the total
    // request count and invalidate old replies rather than applying a stale cut.
    void request(long d,Result result){
        if(d<=0||d>=86400000||mal<=0||episode<=0||Math.abs(asked-d)<500||count>=4)return;
        asked=d;count++;final long generation=++serial;
        new Thread(()->{
            HttpURLConnection conn=null;
            try{
                URL u=new URL(String.format(Locale.US,"https://api.aniskip.com/v2/skip-times/%d/%d?types=op&episodeLength=%.3f",mal,episode,d/1000.0));
                conn=(HttpURLConnection)u.openConnection();
                conn.setConnectTimeout(2000);conn.setReadTimeout(2000);conn.setInstanceFollowRedirects(false);
                if(conn.getResponseCode()!=200)return;
                ByteArrayOutputStream out=new ByteArrayOutputStream();
                try(InputStream in=conn.getInputStream()){
                    byte[] buf=new byte[2048];int n;while((n=in.read(buf))!=-1){if(out.size()+n>65536)return;out.write(buf,0,n);}
                }
                JSONObject payload=new JSONObject(out.toString("UTF-8"));JSONArray list=payload.optJSONArray("results");
                if(!Boolean.TRUE.equals(payload.opt("found"))||list==null||list.length()>64)return;
                JSONArray merged=new JSONArray();
                for(int i=0;i<original.length()&&i<65;i++){JSONObject r=original.optJSONObject(i);if(r!=null&&!r.has("cueLookup"))merged.put(r);}
                if(merged.length()+list.length()>65)return; // never discard conflicting evidence
                for(int i=0;i<list.length();i++){
                    JSONObject r=list.optJSONObject(i);if(r==null||!"op".equals(r.optString("skipType")))continue;
                    JSONObject iv=r.optJSONObject("interval");if(iv==null)return;
                    double a=sec(iv,"startTime"),b=sec(iv,"endTime"),rt=sec(r,"episodeLength");
                    if(a<0||b<=a||rt<b||Math.round(a*1000)>=Math.round(b*1000))return;
                    long runtime=Math.round(rt*1000);
                    // Explicit personal marks take precedence for their own cut.
                    boolean personal=false;for(int j=0;j<merged.length();j++){JSONObject m=merged.optJSONObject(j);if(m!=null&&m.optBoolean("personal")&&Math.abs(runtime-ms(m,"durationMs"))<=1000)personal=true;}
                    if(!personal&&merged.length()<65)merged.put(new JSONObject().put("durationMs",runtime).put("openStartMs",Math.round(a*1000)).put("openEndMs",Math.round(b*1000)));
                }
                new Handler(Looper.getMainLooper()).post(()->{if(generation==serial)result.accept(merged);});
            }catch(Exception ignored){/* optional lookup; manual choices remain available */}
            finally{if(conn!=null)conn.disconnect();}
        },"tsuzuki-op-timing").start();
    }
    static long near(JSONArray rows,long d,long p){
        if(rows==null||d<=0)return -1;
        long sa=-1,sb=-1;boolean hasExact=false;
        for(int i=0;i<Math.min(65,rows.length());i++){
            JSONObject r=rows.optJSONObject(i);if(r==null)continue;long rt=ms(r,"durationMs");
            if(rt<=0||Math.abs(d-rt)>3000)continue;
            if(r.optBoolean("ambiguousOpen"))return -1;
            long a=ms(r,"openStartMs"),b=ms(r,"openEndMs");if(a<0||b<=a||b>d)continue;
            if(sa>=0 && (a!=sa||b!=sb))return -1;
            hasExact|=Math.abs(d-rt)<=1000;sa=a;sb=b;
        }
        return !hasExact&&sa>=0&&p>=sa&&p<sb?sb:-1;
    }
    void stop(){serial++;}
}
