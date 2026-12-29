package local.tsuzuki.tv;

import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.util.*;
import java.util.regex.*;

// Transfers only ordinary HTTPS MP4 or complete, unencrypted MPEG-TS VOD.
// No provider-page extraction, alternate URL, credential forwarding or DRM handling.
final class EpisodeFile {
    interface Progress { void step(int done,int total); }
    interface Connector { HttpURLConnection connect(URL url) throws IOException; }
    static final long LIMIT=4L*1024*1024*1024;
    static final int LIST_LIMIT=512*1024;
    static IOException error(String m){return new IOException(m);}
    static URL url(String s,URL base) throws IOException {
        URL u=base==null?new URL(s):new URL(base,s);
        if(!"https".equalsIgnoreCase(u.getProtocol()) || u.getUserInfo()!=null || u.getHost().isEmpty() ||
           (base!=null && (!base.getHost().equalsIgnoreCase(u.getHost()) || (base.getPort()<0?443:base.getPort())!=(u.getPort()<0?443:u.getPort()))))
            throw error("Нужна прямая HTTPS-ссылка с того же сервера");
        return u;
    }
    static boolean mp4(URL u){return u.getPath().toLowerCase(Locale.ROOT).endsWith(".mp4");}
    // Structural verification across arbitrary socket chunk boundaries.
    private static final class MediaGate {
        final int kind; final byte[] header=new byte[16]; int have=0,need=8,boxes=0;
        long offset,left,tail; boolean moov,mdat,toEnd;
        MediaGate(int kind){this.kind=kind;}
        long u32(int p){return ((long)(header[p]&255)<<24)|((long)(header[p+1]&255)<<16)|((long)(header[p+2]&255)<<8)|(header[p+3]&255);}
        void add(byte[] buf,int count)throws IOException{
            if(kind==0)return;
            if(kind==2){for(int j=0;j<count;){
                int i=(int)(offset%188);
                if(i>=4){int k=Math.min(count-j,188-i);j+=k;offset+=k;continue;}
                int b=buf[j++]&255;offset++;
                if((i==0&&b!=0x47)||(i==1&&(b&0x80)!=0)||(i==3&&((b&0xc0)!=0||(b&0x30)==0)))throw error("Повреждённый или защищённый MPEG-TS пакет");
            }return;}
            int i=0;
            while(i<count){
                if(toEnd){tail+=count-i;return;}
                if(left>0){int k=(int)Math.min(left,count-i);left-=k;i+=k;continue;}
                int k=Math.min(need-have,count-i);System.arraycopy(buf,i,header,have,k);have+=k;i+=k;
                if(have<need)continue;
                long size=u32(0);String type=new String(header,4,4,StandardCharsets.US_ASCII);
                if(size==1&&need==8){need=16;continue;}
                if(need==16){long hi=u32(8),lo=u32(12);
                    if(hi>1||hi*(1L<<32)+lo>LIMIT)throw error("Недопустимый размер MP4");
                    size=hi*(1L<<32)+lo;
                }
                if(boxes++==0&&!type.equals("ftyp"))throw error("Источник не вернул MP4");
                if(size==0){
                    if(!type.equals("mdat")||need==16)throw error("Неполный MP4 блок");
                    toEnd=mdat=true;continue;
                }
                if(size<need||size>LIMIT||(type.equals("ftyp")&&size<need+8)||((type.equals("moov")||type.equals("mdat"))&&size==need))throw error("Недопустимый MP4 блок");
                if(type.equals("moov"))moov=true;if(type.equals("mdat"))mdat=true;
                left=size-need;have=0;need=8;
            }
        }
        void finish()throws IOException{
            if(kind==2&&(offset<188||offset%188!=0))throw error("Неполный MPEG-TS сегмент");
            if(kind==1&&(!moov||!mdat||left!=0||(!toEnd&&have!=0)||(toEnd&&tail==0)))throw error("Неполный MP4 файл");
        }
    }
    static long read(Connector connector,URL url, OutputStream out,long limit,int kind) throws IOException {
        HttpURLConnection c=connector.connect(url);
        try {
            c.setInstanceFollowRedirects(false);c.setConnectTimeout(15000);c.setReadTimeout(30000);
            c.setRequestProperty("Accept-Encoding","identity");
            int status=c.getResponseCode();if(status!=200)throw error("Источник не отдал файл (HTTP "+status+")");
            long len=-1;try{len=Long.parseLong(c.getHeaderField("Content-Length"));}catch(Exception ignored){}
            if(len>limit)throw error("Файл слишком большой");
            byte[] buf=new byte[32768];long n=0;MediaGate gate=new MediaGate(kind);
            try(InputStream input=c.getInputStream()){
              for(int count;(count=input.read(buf))!=-1;){
                if(count==0)continue;
                if(n+count>limit)throw error("Превышен размер файла");
                gate.add(buf,count);
                out.write(buf,0,count);n+=count;
              }
            }
            if(n<=0||(len>=0&&n!=len))throw error("Загрузка оборвалась");
            gate.finish();
            return n;
        }finally{c.disconnect();}
    }
    static List<URL> playlist(URL u,int height,int depth,Connector connector)throws IOException{
        ByteArrayOutputStream text=new ByteArrayOutputStream();
        read(connector,u,text,LIST_LIMIT,0);
        List<String> lines=new ArrayList<>();
        for(String l:new String(text.toByteArray(),StandardCharsets.UTF_8).split("\\r?\\n"))if(!l.trim().isEmpty())lines.add(l.trim());
        if(lines.isEmpty()||!"#EXTM3U".equals(lines.get(0)))throw error("Источник не вернул HLS-плейлист");
        List<URL> pieces=new ArrayList<>();int count=0;boolean ended=false;
        URL best=null,smallest=null;int bestH=-1,minH=Integer.MAX_VALUE;
        for(int i=1;i<lines.size();i++){
            String l=lines.get(i);
            if((l.startsWith("#EXT-X-KEY:")||l.startsWith("#EXT-X-SESSION-KEY:"))&&!l.equals("#EXT-X-KEY:METHOD=NONE"))throw error("Защищённый поток: сохранение недоступно");
            if(l.matches("^#EXT-X-(?:MAP:|BYTERANGE:|I-FRAME|MEDIA:|DISCONTINUITY|GAP|PART:|SKIP:).*"))throw error("Этот формат HLS не поддерживает сохранение; выбери прямой MP4");
            if(l.startsWith("#EXT-X-STREAM-INF:")){
                if(i+1>=lines.size()||lines.get(i+1).startsWith("#"))throw error("Неполная ссылка на качество");
                URL variant=url(lines.get(++i),u);Matcher m=Pattern.compile("RESOLUTION=\\d+x(\\d{1,5})(?:,|$)",Pattern.CASE_INSENSITIVE).matcher(l);
                int h=m.find()?Integer.parseInt(m.group(1)):0;if(h<minH){minH=h;smallest=variant;}if(h<=height&&h>bestH){bestH=h;best=variant;}
            }else if(l.equals("#EXT-X-ENDLIST"))ended=true;
            else if(l.startsWith("#EXTINF:"))count++;
            else if(!l.startsWith("#")){if(pieces.size()>=4000)throw error("Слишком много сегментов");pieces.add(url(l,u));}
        }
        if(smallest!=null){if(depth>0)throw error("Вложенный плейлист не поддерживается");return playlist(best==null?smallest:best,height,1,connector);}
        if(!ended)throw error("Прямой эфир нельзя сохранить как серию");
        if(pieces.isEmpty()||pieces.size()!=count)throw error("Неполный плейлист серии");return pieces;
    }
    static long transfer(String link,int height,OutputStream output,Progress progress,Connector connector)throws IOException{
        URL u=url(link,null);boolean direct=mp4(u);
        List<URL> urls=direct?Collections.singletonList(u):playlist(u,height,0,connector);
        long total=0;int i=0;
        for(URL part:urls){total+=read(connector,part,output,LIMIT-total,direct?1:2);progress.step(++i,urls.size());}
        return total;
    }
}
