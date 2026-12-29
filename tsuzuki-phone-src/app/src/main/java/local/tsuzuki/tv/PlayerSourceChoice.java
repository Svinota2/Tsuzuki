package local.tsuzuki.tv;
final class PlayerSourceChoice {
    // Caller validated input URL and built parallel, de-duplicated lists.
    static int initial(String chosen,java.util.List<String> urls,java.util.List<String> labels,int saved){
        int i=urls.indexOf(chosen);
        if(i<0){i=urls.size();urls.add(chosen);labels.add("Источник");}
        return saved>=0&&saved<urls.size()?saved:i;
    }
    static boolean isHttps(String value){
        if(value==null)return false;
        try{
            java.net.URI u=new java.net.URI(value);
            return "https".equalsIgnoreCase(u.getScheme())&&u.getHost()!=null&&u.getUserInfo()==null;
        }catch(Exception e){return false;}
    }
}
