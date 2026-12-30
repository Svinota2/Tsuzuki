package local.tsuzuki.tv;
/** Pure policy checks; the Media3 entry point and real WebGL route have separate tests. */
public final class UpscaleBudgetChecks {
    static void expect(int actual, int expected) {
        if (actual != expected) throw new AssertionError(actual+" != "+expected);
    }
    public static void main(String[] args) {
        expect(UpscaleBudget.target(0,1280,720,1920,1080,true),0);
        expect(UpscaleBudget.target(1,1280,720,1920,1080,true),1920);
        expect(UpscaleBudget.target(2,1280,720,3840,2160,true),2560);
        expect(UpscaleBudget.target(1,1280,720,1920,1080,false),0);
        expect(UpscaleBudget.target(1,1920,1080,1920,1080,true),0);
        expect(UpscaleBudget.target(2,1920,1080,1280,720,true),0);
        expect(UpscaleBudget.target(2,1920,1080,0,0,true),0);
        expect(UpscaleBudget.target(1,0,720,1920,1080,true),0);
        expect(UpscaleBudget.target(1,640,480,1080,1920,true),960);
        expect(UpscaleBudget.target(2,480,640,1080,1920,true),960);
        expect(UpscaleBudget.target(2,1280,720,1360,768,true),0);
        expect(UpscaleBudget.target(2,160,90,2560,1440,true),320);
        expect(UpscaleBudget.overloaded(100,15)?1:0,1);
        expect(UpscaleBudget.overloaded(100,6)?1:0,0);
        expect(UpscaleBudget.overloaded(12,9)?1:0,0);
        expect(UpscaleBudget.overloaded(400,8)?1:0,0);
        expect(UpscaleBudget.target(3,1280,720,1920,1080,true),1920);
        expect(UpscaleBudget.target(3,1920,1080,1920,1080,true),1920);
        expect(UpscaleBudget.target(3,3840,2160,3840,2160,true),0);
        expect(UpscaleBudget.target(3,1280,720,1920,1080,false),0);
        expect(UpscaleBudget.target(3,1280,720,1920,1080,true,1),1536);
        expect(UpscaleBudget.target(3,1280,720,1920,1080,true,2),1280);
        expect(UpscaleBudget.target(3,640,360,1920,1080,true,1),1536);
        expect(UpscaleBudget.target(2,1280,720,3840,2160,true,1),2048);
        expect(UpscaleBudget.target(2,1280,720,3840,2160,true,2),1664);
        expect(UpscaleBudget.target(3,1280,720,854,480,true),1280);
        expect(UpscaleBudget.target(3,1280,720,854,480,true,2),1280);
        expect(UpscaleBudget.target(3,1280,720,2560,1440,true),2560);
        expect(UpscaleBudget.target(3,640,360,1920,1080,true),1920);
        expect(UpscaleBudget.sanitize(3),3);
        expect(UpscaleBudget.sanitize(-1),0);
        expect(UpscaleBudget.sanitize(30),0);
        System.out.println("PASS: 32 native modes, aspect, anime at 1x, adaptive tiers, viewport and dropped-frame policy cases");
    }
}
