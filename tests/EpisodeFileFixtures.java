package local.tsuzuki.tv;
import java.io.*;import java.net.*;import java.nio.file.*;import java.util.*;
public class EpisodeFileFixtures{
 public static void main(String[] args)throws Exception{
  for(String value:new String[]{"https://fixture.invalid/path","https://fixture.invalid:443/path"})if(!PlayerSourceChoice.isHttps(value))throw new AssertionError(value);
  for(String value:new String[]{"file:///private", "http://fixture.invalid/path","https://user:pass@fixture.invalid/path","//fixture.invalid/s"})if(PlayerSourceChoice.isHttps(value))throw new AssertionError(value);
  List<String> urls=new ArrayList<>(Arrays.asList("https://fixture.invalid/1080","https://fixture.invalid/720","https://fixture.invalid/480"));
  List<String> labels=new ArrayList<>(Arrays.asList("1080p","720p","480p"));
  if(PlayerSourceChoice.initial(urls.get(2),urls,labels,-1)!=2||PlayerSourceChoice.initial(urls.get(2),urls,labels,0)!=0)throw new AssertionError("selected/restored quality");
  if(PlayerSourceChoice.initial("https://fixture.invalid/chosen",urls,labels,99)!=3||urls.size()!=labels.size())throw new AssertionError("chosen source");
  System.out.println("PASS shared native source selection: chosen 480p, restored 1080p, explicitly supplied unmatched source, rejects insecure URLs.");
  String base="https://fixture.invalid/";EpisodeFile.Connector c=u->{if(!u.getHost().equals("fixture.invalid"))throw new AssertionError("Off fixture");return (HttpURLConnection)new URL("http://127.0.0.1:"+args[0]+u.getFile()).openConnection();};
  for(String name:new String[]{"sample.mp4","vod.m3u8","master.m3u8"}){
   ByteArrayOutputStream o=new ByteArrayOutputStream();
   byte[] expected=Files.readAllBytes(Paths.get(args[name.endsWith(".mp4")?1:2]));
   long n=EpisodeFile.transfer(base+name,720,o,(d,t)->{},c);
   if(n!=expected.length||!Arrays.equals(expected,o.toByteArray()))throw new AssertionError(name);
  }
  for(String name:new String[]{"key.m3u8","other.m3u8","live.m3u8","bad.m3u8","denied.m3u8","map.m3u8","nope.mp4","cut.mp4","header.mp4","empty.m3u8"}){
   try{EpisodeFile.transfer(base+name,720,new ByteArrayOutputStream(),(d,t)->{},c);throw new AssertionError(name);}catch(IOException ok){}
  }
  System.out.println("PASS Android Java downloader: same three actual silent streams & ten failure paths, mock transport to loopback only.");
 }
}
