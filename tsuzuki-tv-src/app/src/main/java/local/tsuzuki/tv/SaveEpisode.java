package local.tsuzuki.tv;
import android.content.*;import android.os.*;import android.net.Uri;import android.provider.MediaStore;
import java.io.*;import java.net.*;

final class SaveEpisode {
    static final class Result { final String path;final long bytes;Result(String p,long n){path=p;bytes=n;} }
    static Result toDownloads(Context context,String link,String label,int height,EpisodeFile.Progress progress)throws IOException{
        boolean mp4=EpisodeFile.mp4(EpisodeFile.url(link,null));String ext=mp4?".mp4":".ts",mime=mp4?"video/mp4":"video/mp2t";
        String base=String.valueOf(label==null?"Серия":label).replaceAll("[\\p{Cntrl}/\\\\:*?\"<>|]+"," ").trim().replaceFirst("^\\.+","");
        if(base.isEmpty())base="Серия";if(base.length()>80)base=base.substring(0,80);
        if(Build.VERSION.SDK_INT>=29){
            ContentResolver r=context.getContentResolver();ContentValues v=new ContentValues();
            v.put(MediaStore.MediaColumns.DISPLAY_NAME,base+ext);v.put(MediaStore.MediaColumns.MIME_TYPE,mime);
            v.put(MediaStore.MediaColumns.RELATIVE_PATH,Environment.DIRECTORY_DOWNLOADS+"/Tsuzuki");
            v.put(MediaStore.MediaColumns.IS_PENDING,1);
            Uri uri=r.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI,v);if(uri==null)throw new IOException("Недоступна папка загрузок");
            boolean ok=false;
            try{
                long n;try(OutputStream out=r.openOutputStream(uri,"w")){
                  if(out==null)throw new IOException("Не удалось открыть файл");
                  n=EpisodeFile.transfer(link,height,out,progress,u->(HttpURLConnection)u.openConnection());}
                v.clear();v.put(MediaStore.MediaColumns.IS_PENDING,0);if(r.update(uri,v,null,null)<1)throw new IOException("Не удалось завершить сохранение");
                ok=true;return new Result("Загрузки/Tsuzuki",n);
            }finally{if(!ok)try{r.delete(uri,null,null);}catch(Exception ignored){}}
        }
        File parent=context.getExternalFilesDir(Environment.DIRECTORY_MOVIES);if(parent==null)throw new IOException("Недоступно хранилище");
        File dir=new File(parent,"Tsuzuki");if(!dir.isDirectory()&&!dir.mkdirs())throw new IOException("Не удалось создать папку");
        File tmp=File.createTempFile(".episode-",".part",dir);
        try{
            long n;try(OutputStream out=new FileOutputStream(tmp)){n=EpisodeFile.transfer(link,height,out,progress,u->(HttpURLConnection)u.openConnection());}
            synchronized(SaveEpisode.class){File dst=new File(dir,base+ext);int index=2;while(dst.exists())dst=new File(dir,base+" ("+(index++)+")"+ext);
                if(!tmp.renameTo(dst))throw new IOException("Не удалось завершить сохранение");return new Result(dst.getAbsolutePath(),n);}
        }finally{if(tmp.exists())tmp.delete();}
    }
}
