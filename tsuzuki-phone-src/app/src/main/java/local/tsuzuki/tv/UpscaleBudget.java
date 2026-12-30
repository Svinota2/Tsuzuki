package local.tsuzuki.tv;

/** Pixel/complexity budget for the local GPU scaler. No network or AI. */
final class UpscaleBudget {
    private UpscaleBudget() {}
    static String label(int mode) { return mode == 3 ? "Anime Boost" : mode == 2 ? "Чётче" : mode == 1 ? "Авто" : "Выкл."; }
    static int sanitize(int value) { return value>=0 && value<=3 ? value : 0; }
    // Return the output width (height follows the source aspect ratio).
    static int target(int mode, int srcW, int srcH, int panelW, int panelH, boolean safe) {
        return target(mode,srcW,srcH,panelW,panelH,safe,0);
    }
    static int target(int mode, int srcW, int srcH, int panelW, int panelH, boolean safe,int tier) {
        if (!safe || mode<1 || mode>3 || tier<0 || tier>2 || srcW < 1 || srcH < 1
                || panelW < 1 || panelH < 1 || srcW > 8192 || srcH > 8192) return 0;
        // Anime is detail-preserving denoise even at 1×. It has a lower initial budget
        // limited intermediate buffer, then drops complexity on decoder pressure.
        double pixels = mode >= 2 ? 2560.0*1440 : 1920.0*1080;
        int longSide = mode >= 2 ? 2560 : 1920;
        double scale = Math.min(Math.min((double) panelW / srcW, (double) panelH / srcH),
                Math.min(mode == 3 ? 3.0 : mode == 2 ? 2.0 : 1.5, (double) longSide/Math.max(srcW,srcH)));
        scale = Math.min(scale, Math.sqrt(pixels / ((double)srcW*srcH)));
        scale *= tier==0?1.0:tier==1?.8:.65;
        if (mode == 3) {
            // No fake HD: for a small preview do the cleanup at native resolution.
            if ((double)srcW*srcH>pixels || Math.max(srcW,srcH)>longSide) return 0;
            return Math.max(srcW,(int)Math.floor(srcW*scale));
        }
        return scale < 1.10 ? 0 : (int)Math.floor(srcW * scale);
    }
    static boolean overloaded(int rendered, int dropped) {
        return rendered >= 0 && dropped >= 8 && (long)rendered + dropped >= 60
                && dropped > 0.10 * ((long)rendered + dropped);
    }
}
